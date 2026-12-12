import { Router } from 'express';
import { db } from '../../db/index.js';
import {
  leads, properties, conversations,
  email as emailTable, sms as smsTable,
  leadNotes, leadTasks, users, userOnboarding, oauthAccounts,
} from '../../db/schema.js';
import { eq, desc, and } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendInitialEmail, sendInitialSms } from '../pubsub-webhook-helpers.js';
import { smsConfigured, smsOwnerEmail } from '../phone.js';
import { invalidText, recordId, smsNumber } from '../validation.js';
import { generateSmsAiReply } from '../ai/sms-reply.js';
import { generateEmailAiReply } from '../ai/email-reply.js';

const router = Router();

const VALID_SOURCES = ['zillow', 'realtor', 'referral', 'email', 'unknown', 'streeteasy'];
const contactLimits = { name: 160, email: 254, phone: 40, sourceId: 250, notes: 10000 };
const emailFormat = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 'unverified' excluded — only set by the ingestion pipeline
const VALID_STATUSES = ['active', 'ready', 'archived', 'pending_deletion'];

/**
 * Resolves which outreach channel to use based on the agent's contactMethod
 * preference and what contact info the lead actually has.
 */
function resolveOutreachChannel(contactMethod, lead) {
  const hasPhone = (lead.phone ?? '').trim().length > 0;
  const hasEmail = (lead.email ?? '').trim().length > 0;

  const fallback = () => {
    if (hasPhone) return 'sms';
    if (hasEmail) return 'email';
    return null;
  };

  switch (contactMethod) {
    case 'sms':   return hasPhone ? 'sms'   : fallback();
    case 'email': return hasEmail ? 'email' : fallback();
    case 'phone': return hasPhone ? 'phone' : fallback();
    case 'mix':
      if (hasPhone) return 'sms';
      if (hasEmail) return 'email';
      return null;
    default:
      return fallback();
  }
}

// GET /api/leads
router.get('/', requireAuth, async (req, res) => {
  try {
    const rows = await db
      .select()
      .from(leads)
      .where(eq(leads.userId, req.user.id))
      .orderBy(desc(leads.updatedAt));
    return res.json(rows);
  } catch (err) {
    console.error('GET /api/leads error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/leads/:id
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const leadId = recordId(req.params.id);
    if (!leadId) return res.status(400).json({ error: 'Invalid lead ID.' });
    const [lead] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.userId, req.user.id)))
      .limit(1);

    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const notes = await db
      .select()
      .from(leadNotes)
      .where(eq(leadNotes.leadId, leadId))
      .orderBy(desc(leadNotes.createdAt));

    const leadConversations = await db
      .select()
      .from(conversations)
      .where(eq(conversations.leadId, leadId));

    let allMessages = [];
    for (const conv of leadConversations) {
      if (conv.type === 'sms') {
        const msgs = await db
          .select()
          .from(smsTable)
          .where(eq(smsTable.conversationId, conv.id))
          .orderBy(smsTable.sentAt);
        allMessages = allMessages.concat(msgs.map((m) => ({ ...m, channel: 'sms' })));
      } else if (conv.type === 'email') {
        const msgs = await db
          .select()
          .from(emailTable)
          .where(eq(emailTable.conversationId, conv.id))
          .orderBy(emailTable.sentAt);
        allMessages = allMessages.concat(msgs.map((m) => ({ ...m, channel: 'email' })));
      }
    }
    allMessages.sort((a, b) => new Date(a.sentAt) - new Date(b.sentAt));

    return res.json({ ...lead, notes, messages: allMessages });
  } catch (err) {
    console.error('GET /api/leads/:id error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/* Generates a reviewable AI reply draft for the authenticated agent.
 * Called by the lead-detail workspace; this endpoint never sends a message.
 *
 * Route parameters:
 *   id: lead id
 *
 * Response:
 *   { channel, body, subject?, readyToBook }
 */
router.post('/:id/generate-draft', requireAuth, async (req, res) => {
  try {
    const leadId = recordId(req.params.id);
    if (!leadId) return res.status(400).json({ error: 'Invalid lead ID.' });
    const [lead] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.userId, req.user.id)))
      .limit(1);

    if (!lead) return res.status(404).json({ error: 'Lead not found.' });
    if (!lead.aiEnabled) return res.status(409).json({ error: 'AI is paused for this lead.' });

    const leadConversations = await db
      .select()
      .from(conversations)
      .where(eq(conversations.leadId, leadId));

    const history = [];
    for (const conversation of leadConversations) {
      const table = conversation.type === 'sms' ? smsTable : emailTable;
      const messages = await db
        .select()
        .from(table)
        .where(eq(table.conversationId, conversation.id))
        .orderBy(table.sentAt);
      history.push(...messages.map((message) => ({ ...message, channel: conversation.type, conversation })));
    }

    const latestInbound = history
      .filter((message) => message.direction === 'inbound')
      .sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt))[0];
    if (!latestInbound) return res.status(400).json({ error: 'An inbound message is required before a reply can be drafted.' });

    if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: 'AI drafting is unavailable.' });
    const [property] = lead.propertyId
      ? await db.select().from(properties).where(and(eq(properties.id, lead.propertyId), eq(properties.userId, req.user.id))).limit(1)
      : [];
    const notes = await db
      .select({ note: leadNotes.note })
      .from(leadNotes)
      .where(eq(leadNotes.leadId, leadId))
      .orderBy(desc(leadNotes.createdAt));
    const [agent] = await db.select().from(users).where(eq(users.id, req.user.id)).limit(1);
    const agentInfo = agent ? { name: agent.name, email: agent.email, phone: agent.phone, brokerage: null } : null;
    const propertyDescription = property?.description ?? property?.addressLine1 ?? null;
    const messageHistory = history.map(({ conversation, channel, ...message }) => ({ ...message, channel }));

    if (latestInbound.channel === 'email') {
      const generated = await generateEmailAiReply(
        lead,
        latestInbound.conversation,
        latestInbound.subject ?? null,
        latestInbound.body,
        propertyDescription,
        messageHistory,
        notes.map(({ note }) => note),
        agentInfo,
      );
      if (!generated.body) return res.status(502).json({ error: 'A draft could not be generated. Check the AI connection and try again.' });
      return res.json({ channel: 'email', body: generated.body, subject: generated.subject, readyToBook: generated.readyToBook });
    }

    const generated = await generateSmsAiReply(
      lead,
      latestInbound.conversation,
      latestInbound.body,
      propertyDescription,
      messageHistory,
      notes.map(({ note }) => note),
      agentInfo,
    );
    if (!generated.reply) return res.status(502).json({ error: 'A draft could not be generated. Check the AI connection and try again.' });
    return res.json({ channel: 'sms', body: generated.reply, readyToBook: generated.readyToBook });
  } catch (err) {
    console.error('POST /api/leads/:id/generate-draft error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/leads  (Refer a Lead)
router.post('/', requireAuth, async (req, res) => {
  try {
    const body = req.body ?? {};
    const { name, email, phone, source, sourceId, propertyId, notes: initialNote } = body;
    const invalid = invalidText(body, contactLimits);
    if (invalid) return res.status(400).json({ error: `${invalid} value is invalid.` });
    if (phone?.trim() && !smsNumber(phone)) return res.status(400).json({ error: 'Invalid phone number.' });

    if (!name?.trim()) {
      return res.status(400).json({ error: 'name is required.' });
    }
    if (!email?.trim() && !phone?.trim()) {
      return res.status(400).json({ error: 'At least one contact method (email or phone) is required.' });
    }
    if (email?.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email.trim())) {
        return res.status(400).json({ error: 'Invalid email address format.' });
      }
    }

    const resolvedSource = VALID_SOURCES.includes(source) ? source : 'referral';

    let resolvedPropertyId = null;
    if (propertyId != null && propertyId !== '') {
      if (!recordId(propertyId)) return res.status(400).json({ error: 'Invalid property ID.' });
      const [prop] = await db
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.id, Number(propertyId)), eq(properties.userId, req.user.id)))
        .limit(1);
      if (!prop) return res.status(400).json({ error: 'Property not found or does not belong to you.' });
      resolvedPropertyId = prop.id;
    }

    const newLead = await db.transaction(async tx => {
      const [lead] = await tx.insert(leads).values({
        userId:     req.user.id,
        name:       name.trim(),
        email:      email?.trim().toLowerCase() || null,
        phone:      smsNumber(phone),
        source:     resolvedSource,
        sourceId:   sourceId?.trim() || null,
        propertyId: resolvedPropertyId,
        status:     'active',
        aiEnabled:  true,
      }).returning();

      if (initialNote?.trim()) {
        await tx.insert(leadNotes).values({ leadId: lead.id, note: initialNote.trim() });
      }
      return lead;
    });

    return res.status(201).json(newLead);
  } catch (err) {
    console.error('POST /api/leads error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/leads/verify/:id
router.post('/verify/:id', requireAuth, async (req, res) => {
  try {
    const leadId = recordId(req.params.id);
    if (!leadId) return res.status(400).json({ error: 'Invalid lead ID.' });
    const { verify } = req.body ?? {};

    if (typeof verify !== 'boolean') {
      return res.status(400).json({ error: '`verify` must be a boolean.' });
    }

    const [lead] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.userId, req.user.id)))
      .limit(1);

    if (!lead) return res.status(404).json({ error: 'Lead not found.' });
    if (lead.status !== 'unverified') {
      return res.status(400).json({ error: 'Only unverified leads can be acted on via this endpoint.' });
    }

    const pending = and(eq(leads.id, leadId), eq(leads.userId, req.user.id), eq(leads.status, 'unverified'));
    if (!verify) {
      const [deleted] = await db.delete(leads).where(pending).returning({ id: leads.id });
      if (!deleted) return res.status(409).json({ error: 'The lead was already reviewed.' });
      return res.json({ deleted: true, leadId });
    }

    const [updated] = await db.update(leads).set({ status: 'active', updatedAt: new Date() }).where(pending).returning();
    if (!updated) return res.status(409).json({ error: 'The lead was already reviewed.' });
    return res.json({ verified: true, lead: updated });
  } catch (err) {
    console.error('POST /api/leads/verify/:id error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/leads/:id/send-initial
router.post('/:id/send-initial', requireAuth, async (req, res) => {
  try {
    const leadId = recordId(req.params.id);
    if (!leadId) return res.status(400).json({ error: 'Invalid lead ID.' });
    const { mode = 'ai', customMessage, customSubject } = req.body ?? {};

    const [lead] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.userId, req.user.id)))
      .limit(1);
    if (!lead) return res.status(404).json({ error: 'Lead not found.' });

    const [agentUser] = await db
      .select()
      .from(users)
      .where(eq(users.id, req.user.id))
      .limit(1);

    const [onboarding] = await db
      .select()
      .from(userOnboarding)
      .where(eq(userOnboarding.userId, req.user.id))
      .limit(1);

    const [oauthRow] = await db
      .select()
      .from(oauthAccounts)
      .where(and(eq(oauthAccounts.userId, req.user.id), eq(oauthAccounts.provider, 'google')))
      .limit(1);

    const contactMethod = onboarding?.contactMethod ?? 'mix';
    const channel = resolveOutreachChannel(contactMethod, lead);

    if (!['ai', 'custom'].includes(mode)) return res.status(400).json({ error: 'Invalid outreach mode.' });
    if (!['active', 'ready'].includes(lead.status)) return res.status(409).json({ error: 'Activate the lead before sending.' });
    if (!channel) return res.status(400).json({ error: 'No contact method is available for this lead.' });
    if (channel === 'phone') {
      await db.insert(leadTasks).values({ leadId: lead.id, title: `Call ${lead.name ?? 'lead'}` });
      return res.json({ channel, mode: 'task_created', message: 'A follow-up call task has been created.' });
    }
    const message = mode === 'custom' && typeof customMessage === 'string' ? customMessage.trim() : null;
    const subject = mode === 'custom' && typeof customSubject === 'string' ? customSubject.trim() : null;
    if (mode === 'custom' && (!message || message.length > (channel === 'sms' ? 1600 : 20000) ||
        (channel === 'email' && (!subject || subject.length > 250 || /[\r\n]/.test(subject))))) {
      return res.status(400).json({ error: 'Enter a valid message and, for email, a subject.' });
    }
    if (mode === 'ai' && !process.env.OPENAI_API_KEY) return res.status(503).json({ error: 'AI drafting is unavailable.' });
    if (channel === 'sms' && (!smsConfigured || !agentUser?.emailConfirmed || agentUser.email !== smsOwnerEmail)) {
      return res.status(503).json({ error: 'SMS requires a configured number and a verified account email.' });
    }
    if (channel === 'email' && !oauthRow?.refreshToken) return res.status(400).json({ error: 'Connect Gmail before sending email.' });
    const agentInfo = { name: agentUser.name, email: agentUser.email, phone: agentUser.phone, brokerage: onboarding?.brokerage };
    try {
      if (channel === 'email') await sendInitialEmail(lead, agentUser.email, oauthRow.refreshToken, message, subject, agentInfo);
      else await sendInitialSms(lead, message, agentInfo);
    } catch (error) {
      console.error('Initial delivery failed:', error.code ?? error.name);
      return res.status(502).json({ error: 'The initial message could not be sent.' });
    }
    return res.json({ channel, mode, message: 'Message sent.' });
  } catch (err) {
    console.error('POST /api/leads/:id/send-initial error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /api/leads/:id
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const leadId = recordId(req.params.id);
    if (!leadId) return res.status(400).json({ error: 'Invalid lead ID.' });

    const [existing] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.userId, req.user.id)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Lead not found.' });

    const body = req.body ?? {};
    const { name, email, phone, source, sourceId, propertyId, status, aiEnabled } = body;
    const invalid = invalidText(body, contactLimits);
    if (invalid) return res.status(400).json({ error: `${invalid} value is invalid.` });
    if (email?.trim() && !emailFormat.test(email.trim())) return res.status(400).json({ error: 'Invalid email address.' });
    if (phone?.trim() && !smsNumber(phone)) return res.status(400).json({ error: 'Invalid phone number.' });
    const updates = {};

    if (name !== undefined) updates.name = name?.trim() || null;
    if (email !== undefined) updates.email = email?.trim().toLowerCase() || null;
    if (phone !== undefined) updates.phone = smsNumber(phone);
    if (sourceId !== undefined) updates.sourceId = sourceId?.trim() || null;

    if (aiEnabled !== undefined) {
      if (typeof aiEnabled !== 'boolean') return res.status(400).json({ error: 'aiEnabled must be a boolean.' });
      updates.aiEnabled = aiEnabled;
    }

    if (source !== undefined) {
      if (!VALID_SOURCES.includes(source)) {
        return res.status(400).json({ error: `source must be one of: ${VALID_SOURCES.join(', ')}` });
      }
      updates.source = source;
    }

    if (status !== undefined) {
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
      }
      updates.status = status;
      if (status === 'pending_deletion' && !existing.deletionDate) {
        const deletionDate = new Date();
        deletionDate.setDate(deletionDate.getDate() + 30);
        updates.deletionDate = deletionDate;
      } else if (status !== 'pending_deletion') updates.deletionDate = null;
    }

    if (propertyId !== undefined) {
      if (propertyId === null || propertyId === '') {
        updates.propertyId = null;
      } else {
        if (!recordId(propertyId)) return res.status(400).json({ error: 'Invalid property ID.' });
        const [prop] = await db
          .select({ id: properties.id })
          .from(properties)
          .where(and(eq(properties.id, Number(propertyId)), eq(properties.userId, req.user.id)))
          .limit(1);
        if (!prop) return res.status(400).json({ error: 'Property not found or does not belong to you.' });
        updates.propertyId = prop.id;
      }
    }

    updates.updatedAt = new Date();

    const [updated] = await db
      .update(leads)
      .set(updates)
      .where(and(eq(leads.id, leadId), eq(leads.userId, req.user.id)))
      .returning();

    return res.json(updated);
  } catch (err) {
    console.error('PATCH /api/leads/:id error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
