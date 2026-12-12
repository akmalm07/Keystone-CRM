import twilio from 'twilio';
import express from 'express';
import { db } from '../db/index.js';
import { leads, conversations, leadTasks, users, userOnboarding } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { smsConfigured, telnyx, telnyxNumber } from './phone.js';
import { smsNumber } from './validation.js';
import {
  loadSmsHistory,
  receiveSms,
  sendConversationSms,
  generateSmsReply,
} from './sms-helpers.js';
import {
  loadLeadNotes,
  saveLeadNote,
  saveLeadTask,
  loadPropertyDescription,
} from './load-lead-helpers.js';

const router = express.Router();

// Used to validate that incoming requests are genuinely from Twilio.
// Requires TWILIO_AUTH_TOKEN (not the API Key Secret) in your .env file.
const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
const inboundNumber = process.env.TWILIO_INBOUND_NUMBER;
const telnyxPublicKey = process.env.TELNYX_PUBLIC_KEY?.trim();
const webhookUrl = process.env.BASE_URL && new URL('/webhook/sms', process.env.BASE_URL).href;

/* Returns an empty TwiML response. Twilio requires a 200 with a TwiML body
 * (or no body) — we always reply via REST API instead of TwiML, so this is
 * just the acknowledgement.
 */
function respondEmpty(res) {
  res.set('Content-Type', 'text/xml');
  return res.status(200).send('<Response></Response>');
}

router.post('/sms', express.urlencoded({ extended: false }), async (req, res) => {
  // Validate that this request is genuinely from Twilio.
  const twilioSignature = req.headers['x-twilio-signature'];
  if (!twilioAuthToken || !smsNumber(inboundNumber) || !webhookUrl) return res.sendStatus(503);
  if (typeof twilioSignature !== 'string' || !req.is('application/x-www-form-urlencoded')) return res.sendStatus(403);

  const isValid = twilio.validateRequest(
    twilioAuthToken,
    twilioSignature,
    webhookUrl,
    req.body,
  );

  if (!isValid) {
    console.warn('Invalid Twilio signature — request rejected.');
    return res.status(403).send('Forbidden');
  }

  const fromNumber = req.body.From;
  const inboundText = req.body.Body;
  const inboundMessageSid = req.body.MessageSid;

  if (typeof fromNumber !== 'string' || typeof inboundText !== 'string' || typeof inboundMessageSid !== 'string' ||
      !inboundMessageSid || !inboundText || req.body.To !== inboundNumber) {
    return res.status(400).send('Bad Request');
  }

  try {
    const sender = smsNumber(fromNumber);
    if (!sender) return res.sendStatus(400);
    await handleInboundSms(smsNumber(inboundNumber), sender, inboundText, inboundMessageSid);
    return respondEmpty(res);
  } catch (error) {
    console.error('SMS webhook processing failed:', error.code ?? error.name);
    return res.sendStatus(500);
  }
});

export async function telnyxSmsWebhook(req, res) {
  if (!smsConfigured || !telnyxPublicKey) return res.sendStatus(503);
  if (!Buffer.isBuffer(req.body) || !/^\d{10}$/.test(req.get('telnyx-timestamp') ?? '')) {
    return res.sendStatus(403);
  }

  let event;
  try {
    event = await telnyx.webhooks.unwrap(req.body.toString('utf8'), {
      headers: req.headers,
      key: telnyxPublicKey,
    });
  } catch {
    return res.sendStatus(403);
  }

  if (event?.data?.event_type !== 'message.received') return res.sendStatus(204);
  const message = event.data.payload;
  const sender = smsNumber(message?.from?.phone_number);
  if (!sender || typeof message?.text !== 'string' || typeof message.id !== 'string' || !message.id ||
      !Array.isArray(message.to)) return res.sendStatus(400);
  if (!message.text.trim() || !message.to.some(recipient => smsNumber(recipient?.phone_number) === telnyxNumber)) {
    return res.sendStatus(204);
  }

  try {
    await handleInboundSms(telnyxNumber, sender, message.text, message.id);
    return res.sendStatus(204);
  } catch (error) {
    console.error('SMS webhook processing failed:', error.code ?? error.name);
    return res.sendStatus(500);
  }
}

async function handleInboundSms(number, fromNumber, inboundText, messageId) {
  const received = await receiveSms(number, fromNumber, inboundText, messageId);
  if (!received || received.optedOut || process.env.AUTOMATIC_OUTREACH !== 'true' || number !== telnyxNumber) return;
  const { conversation } = received;
  const [lead] = await db.select().from(leads).where(eq(leads.id, conversation.leadId)).limit(1);
  if (!lead?.aiEnabled || !['active', 'ready'].includes(lead.status) || conversation.optedOut ||
      conversation.status !== 'active' || conversation.doNotContactUntil > new Date()) return;

  // Load conversation history, notes, property description, and agent info.
  const [history, notes, propertyDescription, agent, onboarding] = await Promise.all([
    loadSmsHistory(lead.id),
    loadLeadNotes(lead.id),
    loadPropertyDescription(lead.id),
    db.select().from(users).where(eq(users.id, lead.userId)).limit(1),
    db.select().from(userOnboarding).where(eq(userOnboarding.userId, lead.userId)).limit(1),
  ]);

  const agentInfo = (agent && agent.length > 0)
    ? {
        name:      agent[0].name,
        email:     agent[0].email,
        phone:     agent[0].phone || null,
        brokerage: (onboarding && onboarding.length > 0) ? onboarding[0].brokerage : null,
      }
    : null;

  // Generate the AI reply — pass the full conversation record for context.
  const { reply, addNote, addTask, updateConversationState, readyToBook, optedOut } = await generateSmsReply(
    lead,
    conversation,
    inboundText,
    propertyDescription,
    history,
    notes,
    agentInfo,
  );

  // If the lead opted out, update the conversation status and stop — do not send a reply.
  if (optedOut) {
    await db
      .update(conversations)
      .set({ status: 'opted_out', optedOut: true })
      .where(eq(conversations.id, conversation.id));

    if (addNote) {
      await saveLeadNote(lead.id, addNote);
    }

    return;
  }

  // Gate 4: AI failure produced no reply — do not send a null/empty message.
  if (!reply) {
    console.warn(`AI returned null reply for lead ${lead.id} — skipping send.`);
    return;
  }

  // Send and record the reply through Telnyx.
  const outbound = await sendConversationSms(conversation, lead.userId, reply);
  if (outbound.status !== 201) return;

  // Persist AI conversation state update if provided.
  if (updateConversationState !== null && updateConversationState !== undefined) {
    await db
      .update(conversations)
      .set({ conversationState: updateConversationState })
      .where(eq(conversations.id, conversation.id));
  }

  // If the lead is ready to book, update their status and create an urgent agent task.
  if (readyToBook && lead.status !== 'ready') {
    await db
      .update(leads)
      .set({ status: 'ready' })
      .where(eq(leads.id, lead.id));

    await db.insert(leadTasks).values({
      leadId: lead.id,
      title: `${lead.name || 'Lead'} is ready to book an appointment — follow up now!`,
      dueDate: null,
    });

    console.log(`Lead ${lead.id} marked as ready to book.`);
  }

  // Persist note if GPT flagged one.
  if (addNote) {
    await saveLeadNote(lead.id, addNote);
  }

  // Persist task if GPT flagged one.
  if (addTask?.title) {
    await saveLeadTask(lead.id, addTask.title, addTask.dueDate || null);
  }
}

export default router;
