import { db } from '../db/index.js';
import {
  leads,
  conversations,
  sms,
  unassignedSms,
} from '../db/schema.js';
import { eq, and, asc, desc, or, sql } from 'drizzle-orm';
import { generateAiReply } from './ai-helpers.js';
import { sendSMS, telnyxNumber } from './phone.js';
import { isOptOut } from './ai/sms-reply.js';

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

function smsRoute(number, contact) {
  return and(eq(conversations.type, 'sms'), eq(conversations.smsTelnyxNumber, number),
    eq(conversations.smsContactNumber, contact));
}

function lockSmsRoute(tx, number, contact) {
  return tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${number + ':' + contact}, 0))`);
}

async function findSmsConversation(tx, number, contact, userId) {
  const [conversation] = await tx.select().from(conversations)
    .where(and(smsRoute(number, contact), userId === undefined ? undefined : eq(conversations.smsUserId, userId)))
    .orderBy(asc(conversations.id)).limit(1);
  return conversation;
}

async function createSmsConversation(tx, lead, number, contact) {
  const [conversation] = await tx.insert(conversations).values({
    leadId: lead.id, type: 'sms', smsUserId: lead.userId, smsTelnyxNumber: number, smsContactNumber: contact,
    initialSender: { phone: number }, initialRecipient: [{ phone: contact }],
  }).returning();
  return conversation;
}

export async function findOrCreateSmsConversation(lead, contact) {
  return db.transaction(async tx => {
    await lockSmsRoute(tx, telnyxNumber, contact);
    return await findSmsConversation(tx, telnyxNumber, contact, lead.userId)
      ?? await createSmsConversation(tx, lead, telnyxNumber, contact);
  });
}

export async function receiveSms(number, contact, body, messageId) {
  return db.transaction(async tx => {
    await lockSmsRoute(tx, number, contact);
    // A retry must stay unassigned even if a contact was created in the meantime.
    const [unassigned] = await tx.select({ id: unassignedSms.externalMessageId }).from(unassignedSms)
      .where(eq(unassignedSms.externalMessageId, messageId)).limit(1);
    if (unassigned) return null;
    const optedOut = isOptOut(body);
    let conversation = await findSmsConversation(tx, number, contact);
    if (!conversation) {
      const [lead] = await tx.select().from(leads).where(eq(sql`keystone_sms_number(${leads.phone})`, contact))
        .orderBy(desc(leads.updatedAt), desc(leads.id)).limit(1);
      if (!lead) {
        await tx.insert(unassignedSms).values({
          externalMessageId: messageId, telnyxNumber: number, contactNumber: contact, body, optedOut,
        }).onConflictDoNothing();
        return null;
      }
      conversation = await createSmsConversation(tx, lead, number, contact);
    }
    const saved = await recordSms(tx, conversation.id, 'inbound', body, messageId, optedOut);
    return saved ? { conversation, optedOut } : null;
  });
}

export async function sendConversationSms(conversation, userId, body) {
  const { smsTelnyxNumber: number, smsContactNumber: contact } = conversation;
  if (!contact || number !== telnyxNumber || conversation.smsUserId !== userId) return { status: 409 };
  return db.transaction(async tx => {
    await lockSmsRoute(tx, number, contact);
    const [current] = await tx.select({ id: conversations.id }).from(conversations).where(and(
      eq(conversations.id, conversation.id), eq(conversations.smsUserId, userId), smsRoute(number, contact),
    )).for('update');
    if (!current) return { status: 404 };
    const [stopped] = await tx.select({ id: conversations.id }).from(conversations)
      .where(and(smsRoute(number, contact), or(eq(conversations.optedOut, true), eq(conversations.status, 'opted_out')))).limit(1);
    const [unassignedStop] = await tx.select({ id: unassignedSms.externalMessageId }).from(unassignedSms)
      .where(and(eq(unassignedSms.telnyxNumber, number), eq(unassignedSms.contactNumber, contact),
        eq(unassignedSms.optedOut, true))).limit(1);
    if (stopped || unassignedStop) return { status: 409 };
    const result = await sendSMS(contact, body);
    if (!result.success) return { status: 502 };
    const message = await recordSms(tx, current.id, 'outbound', body, result.messageId, false);
    return { status: 201, message };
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
async function recordSms(tx, conversationId, direction, body, externalMessageId, optOut) {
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
