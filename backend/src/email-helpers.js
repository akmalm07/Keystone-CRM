import { db } from '../db/index.js';
import {
  leads,
  conversations,
  email,
  email as emailTable,
  leadNotes,
  leadTasks,
  properties,
  users,
  userOnboarding,
} from '../db/schema.js';
import { eq, and, isNull, or } from 'drizzle-orm';
import { createGmailAuthClient, getGmailMessageId, sendEmail as gmailSend, sendReply as gmailSendReply } from './gmail.js';
import { sendOutlook } from './outlook.js';
import { generateEmailAiReply } from './ai/email-reply.js';
import { loadLeadNotes, loadPropertyDescription } from './load-lead-helpers.js';
import { extractPlainText } from './pubsub-webhook-helpers.js';

/*
|--------------------------------------------------------------------------
| Email Database Helpers
|--------------------------------------------------------------------------
*/

/* Loads the full email conversation history for a given conversation ID.
 * Returns messages ordered oldest to newest so GPT sees them in order.
 *
 * Parameters:
 *   conversationId: number — the conversation's database ID
 *
 * Returns:
 *   Array of { direction: 'inbound' | 'outbound', subject: string | null, body: string | null }
 */
export async function loadEmailHistory(conversationId) {
  const messages = await db
    .select()
    .from(email)
    .where(eq(email.conversationId, conversationId));

  messages.sort((a, b) => {
    const aTime = a.sentAt ? new Date(a.sentAt).getTime() : 0;
    const bTime = b.sentAt ? new Date(b.sentAt).getTime() : 0;
    return aTime - bTime;
  });

  return messages.map((m) => ({
    direction:         m.direction,
    subject:           m.subject || null,
    body:              m.body || '',
    externalMessageId: m.externalMessageId || null,
    providerMessageId: m.providerMessageId || null,
  }));
}

/* Finds an existing email conversation for a lead by matching the
 * inbound email's In-Reply-To header against stored externalMessageIds.
 * Falls back to matching by externalThreadId if provided.
 *
 * Parameters:
 *   leadId:    number        — the lead's database ID
 *   inReplyTo: string | null — the In-Reply-To header value from the inbound email
 *   threadId:  string | null — the Gmail/Outlook thread ID if available
 *
 * Returns:
 *   conversation record | null
 */
export async function findExistingEmailConversation(leadId, inReplyTo, threadId, mailboxId) {
  const scope = and(eq(conversations.leadId, leadId), eq(conversations.type, 'email'),
    mailboxId ? or(eq(conversations.mailboxId, mailboxId), isNull(conversations.mailboxId)) : undefined);
  // Strategy 1: match by In-Reply-To against a previously sent message's externalMessageId
  if (inReplyTo) {
    const matchByMessageId = await db
      .select({ conversation: conversations })
      .from(email)
      .innerJoin(conversations, eq(email.conversationId, conversations.id))
      .where(and(scope, eq(email.externalMessageId, inReplyTo)))
      .limit(1);

    if (matchByMessageId.length > 0) {
      return matchByMessageId[0].conversation;
    }
  }

  // Strategy 2: match by Gmail/Outlook thread ID stored on the conversation
  if (threadId) {
    const matchByThread = await db
      .select()
      .from(conversations)
      .where(
        and(
          scope,
          eq(conversations.externalThreadId, threadId)
        )
      )
      .limit(1);

    if (matchByThread.length > 0) return matchByThread[0];
  }

  return null;
}

/* Finds or creates an email conversation for a lead.
 * Tries to match an existing conversation via In-Reply-To or threadId first.
 * If none is found, creates a new conversation record.
 *
 * Parameters:
 *   leadId:      number        — the lead's database ID
 *   fromAddress: string        — the sender's email address
 *   toAddresses: string[]      — array of recipient email addresses
 *   inReplyTo:   string | null — In-Reply-To header value
 *   threadId:    string | null — Gmail/Outlook thread ID
 *   subject:     string | null — email subject (used for new conversations)
 *
 * Returns:
 *   conversation record — either the existing or newly created conversation
 */
export async function findOrCreateEmailConversation(
  leadId,
  fromAddress,
  toAddresses,
  inReplyTo,
  threadId,
  subject,
  mailboxId,
) {
  const existing = await findExistingEmailConversation(leadId, inReplyTo, threadId, mailboxId);
  if (existing) return existing;

  const inserted = await db
    .insert(conversations)
    .values({
      leadId,
      type:             'email',
      mailboxId,
      initialSender:    { email: fromAddress },
      initialRecipient: toAddresses.map((addr) => ({ email: addr })),
      externalThreadId: threadId || null,
    })
    .returning();

  return inserted[0];
}

/* Saves an email message (inbound or outbound) to the email table.
 *
 * Parameters:
 *   conversationId:    number        — the conversation this message belongs to
 *   direction:         'inbound' | 'outbound'
 *   fromAddress:       string        — sender email address
 *   toAddresses:       string[]      — recipient email addresses
 *   ccAddresses:       string[]      — CC email addresses (can be empty)
 *   inReplyTo:         string | null
 *   subject:           string | null
 *   body:              string | null
 *   externalMessageId: string | null — the RFC 2822 Message-ID or provider message ID
 *   sentAt:            Date | null
 */
export async function saveEmailMessage(
  conversationId,
  direction,
  fromAddress,
  toAddresses,
  ccAddresses,
  inReplyTo,
  subject,
  body,
  externalMessageId = null,
  sentAt = null,
  providerMessageId = null,
) {
  await db.insert(email).values({
    conversationId,
    direction,
    sender:            { email: fromAddress },
    recipient:         toAddresses.map((addr) => ({ email: addr })),
    cc:                ccAddresses.map((addr) => ({ email: addr })),
    subject,
    body,
    inReplyTo,
    externalMessageId,
    providerMessageId,
    sentAt: sentAt || new Date(),
  });
}

/*
|--------------------------------------------------------------------------
| Email AI Helper
|--------------------------------------------------------------------------
*/

/* Generates an AI email reply using GPT-4o-mini.
 * Delegates directly to generateEmailAiReply in ai/email-reply.js.
 *
 * Parameters:
 *   lead:                object | null — the lead record from the database
 *   conversation:        object | null — the conversation record from the database
 *   inboundSubject:      string | null — subject of the inbound email
 *   inboundBody:         string        — the email body sent by the lead
 *   propertyDescription: string | null
 *   history:             Array         — prior email messages from loadEmailHistory()
 *   notes:               string[]      — lead note strings from loadLeadNotes()
 *   agentInfo:           object | null — agent details { name, email, phone, brokerage }
 *
 * Returns:
 *   { subject, body, addNote, addTask, updateConversationState, readyToBook }
 */
export async function generateEmailReply(
  lead,
  conversation,
  inboundSubject,
  inboundBody,
  propertyDescription,
  history,
  notes,
  agentInfo = null,
) {
  return generateEmailAiReply(
    lead,
    conversation,
    inboundSubject,
    inboundBody,
    propertyDescription,
    history,
    notes,
    agentInfo,
  );
}

/*
|--------------------------------------------------------------------------
| Send Helper
|--------------------------------------------------------------------------
*/

/* Sends an outbound email reply on behalf of the agent using their stored
 * Gmail OAuth refresh token, then saves the sent message to the database
 * and updates lastAgentMessageAt on the conversation.
 *
 * When inReplyToMessageId and threadId are provided the message is sent as
 * a proper threaded reply (using In-Reply-To + References headers and the
 * Gmail threadId). Otherwise a fresh email is sent.
 *
 * Parameters:
 *   oauthRefreshToken:   string        — the agent's Gmail refresh token
 *   agentEmail:          string        — the agent's email address (sender)
 *   toAddress:           string        — the lead's email address
 *   subject:             string        — the email subject
 *   body:                string        — the email body
 *   conversationId:      number        — the conversation to attach this message to
 *   inReplyToMessageId:  string | null — RFC 2822 Message-ID of the message being replied to
 *   threadId:            string | null — Gmail thread ID to place the reply into
 *
 * Returns:
 *   void
 */
export async function sendAndSaveEmail(
  oauthRefreshToken,
  agentEmail,
  toAddress,
  subject,
  body,
  conversationId,
  inReplyToMessageId = null,
  threadId = null,
  mailbox = null,
  providerReplyId = null,
) {
  // Guard: never attempt to send a null/empty body. This protects against
  // AI failure paths that return body=null.
  if (!body) {
    console.warn(`[sendAndSaveEmail] Refusing to send empty body to ${toAddress} (conversation ${conversationId}).`);
    return;
  }

  let sentMessage;
  if (mailbox?.provider === 'microsoft') {
    sentMessage = await sendOutlook(mailbox, toAddress, subject, body, providerReplyId);
  } else {
    const gmailAuthClient = await createGmailAuthClient(oauthRefreshToken);
    let replyHeader = inReplyToMessageId;
    if (threadId && !/^<[^<>\r\n]+>$/.test(replyHeader ?? '') && (providerReplyId || replyHeader)) {
      replyHeader = await getGmailMessageId(gmailAuthClient, providerReplyId || replyHeader);
    }
    sentMessage = threadId && replyHeader
      ? await gmailSendReply(gmailAuthClient, toAddress, subject, body, replyHeader, threadId)
      : await gmailSend(gmailAuthClient, toAddress, subject, body);
    if (sentMessage?.id) {
      try {
        sentMessage.internetMessageId = await getGmailMessageId(gmailAuthClient, sentMessage.id);
      } catch {
        console.warn('Gmail accepted a send before its message metadata was available.');
      }
    }
  }

  // The Gmail API returns the Gmail message ID (not the RFC 2822 Message-ID).
  // We store this so future In-Reply-To lookups can match it.
  const messageId = sentMessage?.internetMessageId ?? sentMessage?.id ?? null;

  const now = new Date();

  await saveEmailMessage(
    conversationId,
    'outbound',
    agentEmail,
    [toAddress],
    [],
    inReplyToMessageId,
    subject,
    body,
    messageId,
    now,
    sentMessage?.id ?? null,
  );

  await db
    .update(conversations)
    .set({ lastAgentMessageAt: now, ...(sentMessage?.threadId && { externalThreadId: sentMessage.threadId }),
      ...(mailbox && { mailboxId: mailbox.id }) })
    .where(eq(conversations.id, conversationId));
}

/*
|--------------------------------------------------------------------------
| Inbound reply handler
|--------------------------------------------------------------------------
*/

/* Checks a batch of raw Gmail message objects to see if any are replies
 * from a known lead to one of our outbound emails.
 *
 * For each email in the batch:
 *   1. Extracts the From address and In-Reply-To / References headers.
 *   2. Looks up a lead in the database whose email matches the From address.
 *   3. Tries to find an existing email conversation via In-Reply-To or threadId.
 *   4. Skips if lead.aiEnabled is false (agent is handling manually).
 *   5. If a matching active conversation is found, saves the inbound message,
 *      generates an AI reply, and sends it back as a proper threaded reply.
 *   6. Skips silently if no matching lead/conversation is found or conversation
 *      is not active.
 *
 * Parameters:
 *   rawEmails:         object[] — raw Gmail message objects (format=full)
 *   agentUserId:       number   — the agent's user ID
 *   agentEmail:        string   — the agent's email address
 *   oauthRefreshToken: string   — the agent's Gmail OAuth refresh token
 */
export async function checkForLeadAndReply(rawEmails, agentUserId, agentEmail, oauthRefreshToken, mailbox = null) {
  for (const rawEmail of rawEmails) {
    try {
      const headers = rawEmail.payload?.headers ?? [];

      const getHeader = (name) =>
        headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;

      const fromHeader      = getHeader('From');
      const inReplyTo       = getHeader('In-Reply-To');
      const subject         = getHeader('Subject');
      const messageIdHeader = getHeader('Message-ID');
      const gmailThreadId   = rawEmail.threadId ?? null;
      const gmailMessageId  = rawEmail.id ?? null;

      if (!fromHeader) continue;

      // Extract the bare email address from the From header
      const fromAddressMatch =
        fromHeader.match(/<([^>]+)>/) ?? fromHeader.match(/([^\s]+@[^\s]+)/);
      const fromAddress = fromAddressMatch?.[1]?.toLowerCase() ?? null;

      if (!fromAddress) continue;

      // Skip emails sent by the agent themselves
      if (fromAddress === agentEmail.toLowerCase()) continue;

      // Look up a lead for this agent whose email matches the sender
      const leadResults = await db
        .select()
        .from(leads)
        .where(
          and(
            eq(leads.userId, agentUserId),
            eq(leads.email, fromAddress),
          )
        )
        .limit(1);

      const lead = leadResults[0] ?? null;
      if (!lead) continue;

      // Try to find the conversation this email is replying to.
      // Use In-Reply-To first, then fall back to the Gmail thread ID.
      let conversation = await findExistingEmailConversation(
        lead.id,
        inReplyTo,
        gmailThreadId,
        mailbox?.id,
      );

      if (!conversation && gmailThreadId) {
        conversation = await findOrCreateEmailConversation(lead.id, fromAddress, [agentEmail],
          inReplyTo, gmailThreadId, subject, mailbox?.id);
      }
      if (!conversation) continue;

      // Idempotency guard — skip if we already saved this Gmail message
      const alreadySaved = await db
        .select({ id: emailTable.id })
        .from(emailTable)
        .where(and(eq(emailTable.conversationId, conversation.id),
          or(messageIdHeader ? eq(emailTable.externalMessageId, messageIdHeader) : undefined,
            gmailMessageId ? eq(emailTable.providerMessageId, gmailMessageId) : undefined)))
        .limit(1);

      if (alreadySaved.length > 0) {
        console.log(`Gmail message ${gmailMessageId} already saved, skipping.`);
        continue;
      }

      const body = rawEmail.payload?.bodyText ?? extractPlainText(rawEmail.payload) ?? '';

      // Save the inbound reply from the lead
      await saveEmailMessage(
        conversation.id,
        'inbound',
        fromAddress,
        [agentEmail],
        [],
        inReplyTo,
        subject,
        body,
        // Store the RFC 2822 Message-ID so we can match future In-Reply-To headers
        messageIdHeader ?? gmailMessageId,
        new Date(),
        gmailMessageId,
      );
      if (process.env.AUTOMATIC_OUTREACH !== 'true' || !lead.aiEnabled || !['active', 'ready'].includes(lead.status) ||
          conversation.optedOut || conversation.status !== 'active' || conversation.doNotContactUntil > new Date()) continue;

      // Load context for AI reply generation
      const [history, notes, propertyDescription, agent, onboarding] = await Promise.all([
        loadEmailHistory(conversation.id),
        loadLeadNotes(lead.id),
        loadPropertyDescription(lead.id),
        db.select().from(users).where(eq(users.id, agentUserId)).limit(1),
        db.select().from(userOnboarding).where(eq(userOnboarding.userId, agentUserId)).limit(1),
      ]);

      // Build agent info object for the AI
      const agentInfo = agent && agent.length > 0
        ? {
            name: agent[0].name,
            email: agent[0].email,
            phone: agent[0].phone || null,
            brokerage: (onboarding && onboarding.length > 0) ? onboarding[0].brokerage : null,
          }
        : null;

      // Generate the AI reply
      const {
        subject: replySubject,
        body:    replyBody,
        addNote,
        addTask,
        readyToBook,
        updateConversationState,
      } = await generateEmailReply(
        lead,
        conversation,
        subject,
        body,
        propertyDescription,
        history,
        notes,
        agentInfo,
      );

      // Guard: AI may return body=null on failure. Don't send empty replies.
      if (!replyBody) {
        console.warn(`[checkForLeadAndReply] AI returned null body for lead ${lead.id} — skipping send.`);
        continue;
      }

      // Find the most recent outbound message's externalMessageId
      // so we can send the reply into the correct Gmail thread.
      const lastOutbound = [...history]
        .reverse()
        .find((m) => m.direction === 'outbound' && m.externalMessageId);

      const replyToMessageId =
        messageIdHeader ?? inReplyTo ?? lastOutbound?.externalMessageId ?? null;

      await sendAndSaveEmail(
        oauthRefreshToken,
        agentEmail,
        fromAddress,
        replySubject,
        replyBody,
        conversation.id,
        replyToMessageId,
        gmailThreadId,
        mailbox,
        gmailMessageId,
      );

      // Persist addNote if the AI returned one
      if (addNote) {
        await db.insert(leadNotes).values({
          leadId: lead.id,
          note:   addNote,
        });
      }

      // Persist addTask if the AI returned one
      if (addTask) {
        await db.insert(leadTasks).values({
          leadId:  lead.id,
          title:   addTask.title,
          dueDate: addTask.dueDate ? new Date(addTask.dueDate) : null,
        });
      }

      // Persist conversation state update if the AI returned one
      if (updateConversationState !== undefined) {
        await db
          .update(conversations)
          .set({ conversationState: updateConversationState })
          .where(eq(conversations.id, conversation.id));
      }

      // If the lead is ready to book, update their status and create an agent task
      if (readyToBook && lead.status !== 'ready') {
        await db
          .update(leads)
          .set({ status: 'ready' })
          .where(eq(leads.id, lead.id));

        await db.insert(leadTasks).values({
          leadId:  lead.id,
          title:   `📅 ${lead.name || 'Lead'} is ready to book an appointment — follow up now!`,
          dueDate: null,
        });

        console.log(`Lead ${lead.id} marked as ready to book.`);
      }

      console.log(`Replied to lead ${lead.id} (${fromAddress}) on conversation ${conversation.id}.`);
    } catch (err) {
      if (mailbox?.provider === 'microsoft') throw err;
      console.error('Error handling potential lead reply:', err);
    }
  }
}
