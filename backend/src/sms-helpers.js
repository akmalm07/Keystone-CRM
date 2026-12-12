import { db } from '../db/index.js';
import {
  leads,
  conversations,
  sms,
  leadNotes,
  leadTasks,
  properties,
} from '../db/schema.js';
import { eq, and, asc } from 'drizzle-orm';
import { generateAiReply } from './ai-helpers.js';
import { telnyxNumber } from './phone.js';

/*
|--------------------------------------------------------------------------
| SMS Database Helpers
|--------------------------------------------------------------------------
*/

/* Loads the SMS conversation history for a given lead from the database.
 * Finds all SMS-type conversations for the lead, then loads all SMS messages
 * within those conversations ordered by sentAt.
 *
 * Parameters:
 *   leadId: number — the lead's database ID
 *
 * Returns:
 *   Array of { direction: 'inbound' | 'outbound', body: string } objects
 *   ordered oldest to newest.
 */
export async function loadSmsHistory(leadId) {
  const smsConversations = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.leadId, leadId),
        eq(conversations.type, 'sms')
      )
    );

  if (smsConversations.length === 0) {
    return [];
  }

  const allMessages = [];

  for (const conversation of smsConversations) {
    const messages = await db
      .select()
      .from(sms)
      .where(eq(sms.conversationId, conversation.id));

    allMessages.push(...messages);
  }

  // Sort oldest to newest so GPT sees the conversation in order
  allMessages.sort((a, b) => {
    const aTime = a.sentAt ? new Date(a.sentAt).getTime() : 0;
    const bTime = b.sentAt ? new Date(b.sentAt).getTime() : 0;
    return aTime - bTime;
  });

  return allMessages.map((m) => ({
    direction: m.direction,
    body: m.body || '',
  }));
}

/* Finds an existing SMS conversation for a lead, or creates a new one.
 * We use one conversation per lead for SMS threads.
 *
 * Parameters:
 *   leadId:     number — the lead's database ID
 *   toNumber: string — the lead's phone number (E.164)
 *
 * Returns:
 *   conversation record — either the existing or newly created conversation
 */

export async function findOrCreateSmsConversation(leadId, toNumber) {
  return db.transaction(async tx => {
    await tx.select({ id: leads.id }).from(leads).where(eq(leads.id, leadId)).for('update');
    const [existing] = await tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.leadId, leadId),
        eq(conversations.type, 'sms')
      )
    )
    .orderBy(asc(conversations.id)).limit(1);
    if (existing) return existing;

  // Create a new SMS conversation for this lead.
    const [inserted] = await tx
    .insert(conversations)
    .values({
      leadId,
      type: 'sms',
      initialSender: { phone: telnyxNumber },
      initialRecipient: [{ phone: toNumber }],
    })
    .returning();

    return inserted;
  });
}

/* Saves an SMS message (inbound or outbound) to the sms table and updates
 * the relevant timestamp on the conversation record.
 *
 * - Inbound messages update lastLeadMessageAt and reset unansweredFollowups to 0.
 * - Outbound messages update lastAgentMessageAt.
 *
 * Parameters:
 *   conversationId:    number           — the conversation this message belongs to
 *   direction:         'inbound' | 'outbound'
 *   body:              string           — the message text
 *   externalMessageId: string | null    — provider message ID if available
 */
export async function saveSmsMessage(conversationId, direction, body, externalMessageId = null, { optOut = false } = {}) {
  return db.transaction(async tx => {
    await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId)).for('update');
    if (externalMessageId) {
      const [duplicate] = await tx.select({ id: sms.id }).from(sms).where(and(
        eq(sms.conversationId, conversationId), eq(sms.externalMessageId, externalMessageId),
      )).limit(1);
      if (duplicate) return null;
    }
    const now = new Date();
    const [message] = await tx.insert(sms).values({ conversationId, direction, body, externalMessageId, sentAt: now }).returning();
    const updates = direction === 'inbound'
      ? { lastLeadMessageAt: now, unansweredFollowups: 0, ...(optOut && { status: 'opted_out', optedOut: true }) }
      : { lastAgentMessageAt: now };
    await tx.update(conversations).set(updates).where(eq(conversations.id, conversationId));
    return message;
  });
}

/* Generates an AI SMS reply using GPT-4o-mini.
 * Delegates to generateAiReply() in ai-helpers.js with mode set to 'sms'.
 *
 * Parameters:
 *   lead:                object | null — the lead record from the database
 *   conversation:        object | null — the conversation record from the database
 *   inboundBody:         string        — the SMS body sent by the lead
 *   propertyDescription: string | null
 *   history:             Array         — prior SMS messages from loadSmsHistory()
 *   notes:               Array         — lead note strings from loadLeadNotes()
 *   agentInfo:           object | null — agent details { name, email, phone, brokerage }
 *
 * Returns:
 *   { reply: string, addNote: string | null, addTask: { title: string, dueDate: string | null } | null, updateConversationState: object | null, readyToBook: boolean }
 */
export async function generateSmsReply(lead, conversation, inboundBody, propertyDescription, history, notes, agentInfo = null) {
  return generateAiReply('sms', lead, conversation, inboundBody, null, propertyDescription, history, notes, agentInfo);
}
