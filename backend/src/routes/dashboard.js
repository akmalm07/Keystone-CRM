import { Router } from 'express';
import { db } from '../../db/index.js';
import { leads, properties, conversations, email as emailTable, sms as smsTable } from '../../db/schema.js';
import { and, eq, inArray, ne, desc } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth.js';

const router = Router();

function resolveSinceCutoff(sinceParam) {
  const now = Date.now();
  if (!sinceParam || sinceParam === '1m') return new Date(now - 30 * 24 * 60 * 60 * 1000);
  if (sinceParam === '1d')  return new Date(now - 1  * 24 * 60 * 60 * 1000);
  if (sinceParam === '7d')  return new Date(now - 7  * 24 * 60 * 60 * 1000);
  if (sinceParam === '3m')  return new Date(now - 90 * 24 * 60 * 60 * 1000);
  if (sinceParam === 'all') return null;
  const parsed = new Date(sinceParam);
  if (!isNaN(parsed.getTime())) return parsed;
  return new Date(now - 30 * 24 * 60 * 60 * 1000);
}

// GET /api/dashboard?since=<value>
router.get('/', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const now = new Date();
    const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const sinceCutoff = resolveSinceCutoff(req.query.since);

    // ── Leads ────────────────────────────────────────────────────────────────
    const visibleLeads = await db.select().from(leads)
      .where(and(eq(leads.userId, userId), ne(leads.status, 'pending_deletion')));
    const visibleLeadIds = visibleLeads.map((l) => l.id);

    const STATUS_LIST = ['unverified', 'active', 'ready', 'archived'];
    const leadsByStatus = STATUS_LIST.map((status) => ({
      status,
      count: visibleLeads.filter((l) => l.status === status).length,
    }));

    const aiManagedLeads = visibleLeads.filter((l) => l.aiEnabled === true).length;

    // ── Properties ───────────────────────────────────────────────────────────
    const allProperties = await db
      .select({ id: properties.id })
      .from(properties)
      .where(and(eq(properties.userId, userId), ne(properties.status, 'pending_deletion')));

    // ── Conversations & messages ──────────────────────────────────────────────
    let userConversations = [];
    if (visibleLeadIds.length > 0) {
      userConversations = await db.select({ id: conversations.id, leadId: conversations.leadId }).from(conversations)
        .where(inArray(conversations.leadId, visibleLeadIds));
    }

    const userConvIds    = userConversations.map((c) => c.id);
    const leadNames = new Map(visibleLeads.map(lead => [lead.id, lead.name]));
    const convToLeadId   = {};
    const convToLeadName = {};
    userConversations.forEach((c) => {
      convToLeadId[c.id]   = c.leadId;
      convToLeadName[c.id] = leadNames.get(c.leadId) ?? null;
    });

    let allSms = [], allEmails = [];
    if (userConvIds.length > 0) {
      const rawSms = await db
        .select({ id: smsTable.id, conversationId: smsTable.conversationId, direction: smsTable.direction, body: smsTable.body, sentAt: smsTable.sentAt })
        .from(smsTable)
        .where(inArray(smsTable.conversationId, userConvIds))
        .orderBy(desc(smsTable.sentAt));
      allSms = rawSms.map(message => ({ ...message, channel: 'sms' }));

      const rawEmails = await db
        .select({ id: emailTable.id, conversationId: emailTable.conversationId, direction: emailTable.direction, body: emailTable.body, sentAt: emailTable.sentAt })
        .from(emailTable)
        .where(inArray(emailTable.conversationId, userConvIds))
        .orderBy(desc(emailTable.sentAt));
      allEmails = rawEmails.map(message => ({ ...message, channel: 'email' }));
    }

    // ── Needs-attention calculation ───────────────────────────────────────────
    const attentionMap   = {};
    const allInbound     = [...allSms, ...allEmails].filter((m) => m.direction === 'inbound');
    const recentOutbound = [...allSms, ...allEmails].filter((m) => m.direction === 'outbound' && new Date(m.sentAt) >= twentyFourHoursAgo);

    allInbound.forEach((m) => {
      const leadId = convToLeadId[m.conversationId];
      if (leadId == null) return;
      if (!attentionMap[leadId]) attentionMap[leadId] = { hasInbound: false, hasRecentOutbound: false };
      attentionMap[leadId].hasInbound = true;
    });
    recentOutbound.forEach((m) => {
      const leadId = convToLeadId[m.conversationId];
      if (leadId == null) return;
      if (!attentionMap[leadId]) attentionMap[leadId] = { hasInbound: false, hasRecentOutbound: false };
      attentionMap[leadId].hasRecentOutbound = true;
    });

    const needsAttention = Object.values(attentionMap).filter((v) => v.hasInbound && !v.hasRecentOutbound).length;

    // ── Time-windowed data ────────────────────────────────────────────────────
    const leadsInWindow   = sinceCutoff ? visibleLeads.filter((l) => new Date(l.createdAt) >= sinceCutoff) : visibleLeads;
    const inboundInWindow = sinceCutoff ? allInbound.filter((m) => new Date(m.sentAt) >= sinceCutoff) : allInbound;

    const inboundMessages = inboundInWindow.map((m) => ({
      id:        `${m.channel}-${m.id}`,
      direction: m.direction,
      sentAt:    m.sentAt instanceof Date ? m.sentAt.toISOString() : m.sentAt,
      leadId:    convToLeadId[m.conversationId] ?? null,
      channel:   m.channel,
    }));

    const leadsForFrontend = visibleLeads.map((l) => ({
      id:        l.id,
      status:    l.status,
      aiEnabled: l.aiEnabled,
      createdAt: l.createdAt instanceof Date ? l.createdAt.toISOString() : l.createdAt,
      name:      l.name  || null,
      source:    l.source || null,
      sourceId:  l.sourceId,
      email:     l.email || null,
      phone:     l.phone || null,
      propertyId: l.propertyId,
      updatedAt: l.updatedAt,
    }));

    // ── Activity feed ─────────────────────────────────────────────────────────
    const leadActivity = leadsInWindow.map((l) => ({
      id:          `lead_${l.id}`,
      type:        'lead_created',
      description: `New lead from ${l.source || 'unknown source'}`,
      timestamp:   l.createdAt instanceof Date ? l.createdAt.toISOString() : l.createdAt,
      leadName:    l.name || null,
    }));

    const allMessagesInWindow = sinceCutoff
      ? [...allSms, ...allEmails].filter((m) => new Date(m.sentAt) >= sinceCutoff)
      : [...allSms, ...allEmails];

    const messageActivity = allMessagesInWindow.map((m) => {
      const isSms = m.channel === 'sms';
      return {
        id:          `${isSms ? 'sms' : 'email'}_${m.id}`,
        type:        m.direction === 'inbound' ? 'message_received' : 'message_sent',
        description: m.direction === 'inbound'
          ? `${isSms ? 'SMS' : 'Email'} received`
          : `${isSms ? 'SMS' : 'Email'} sent`,
        timestamp:   m.sentAt instanceof Date ? m.sentAt.toISOString() : m.sentAt,
        leadName:    convToLeadName[m.conversationId] || null,
      };
    });

    const recentActivity = [...leadActivity, ...messageActivity]
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .slice(0, 100);

    return res.json({
      totalLeads:      visibleLeads.length,
      leadsByStatus,
      needsAttention,
      aiManagedLeads,
      totalProperties: allProperties.length,
      leads:           leadsForFrontend,
      inboundMessages,
      recentActivity,
      fetchedAt:       now.toISOString(),
    });
  } catch (err) {
    console.error('GET /api/dashboard error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
