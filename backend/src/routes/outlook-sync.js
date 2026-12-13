import { Router } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { leads, leadNotes, oauthAccounts, users } from '../../db/schema.js';
import { checkForLeadAndReply } from '../email-helpers.js';
import { requireScheduler } from '../middleware/requireScheduler.js';
import { graphRequest, microsoftAvailable, refreshOutlook } from '../outlook.js';
import { checkDuplicates, checkEmails, sendInitialMessages } from '../pubsub-webhook-helpers.js';
import { rejectedEmailPatterns } from '../lead-detection/review-feedback.js';

const router = Router();

function normalizeMessage(message) {
  const headers = [
    { name: 'From', value: message.from?.emailAddress?.address ?? '' },
    { name: 'Subject', value: message.subject ?? '' },
    { name: 'Message-ID', value: message.internetMessageId || null },
    { name: 'In-Reply-To', value: message.internetMessageHeaders?.find(
      header => header.name.toLowerCase() === 'in-reply-to',
    )?.value || null },
    ...(message.internetMessageHeaders ?? []).filter(header =>
      ['list-id', 'list-unsubscribe', 'precedence', 'auto-submitted'].includes(header.name?.toLowerCase())),
  ];
  const content = message.body?.content ?? '';
  const bodyText = message.body?.contentType?.toLowerCase() === 'html' ? content.replace(/<[^>]+>/g, ' ') : content;
  return { id: message.id, threadId: message.conversationId, payload: { headers, bodyText } };
}

function startDelta(since) {
  return '/me/mailFolders/inbox/messages/delta?' + new URLSearchParams({
    $filter: 'receivedDateTime ge ' + since.toISOString(),
    $select: 'id,conversationId,subject,from,body,internetMessageId,internetMessageHeaders,receivedDateTime',
    $top: '50',
    changeType: 'created',
  });
}

async function syncAccount(id) {
  return db.transaction(async tx => {
    const { rows: [lock] } = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(302041, ${id}) AS acquired`);
    if (!lock.acquired) return;
    const [row] = await tx.select({ account: oauthAccounts, user: users }).from(oauthAccounts)
      .innerJoin(users, eq(users.id, oauthAccounts.userId))
      .where(and(eq(oauthAccounts.id, id), eq(oauthAccounts.provider, 'microsoft'))).limit(1);
    if (!row) return;
    const { account, user } = row;
    const token = await refreshOutlook(account);
    const initial = startDelta(account.createdAt);
    let page;
    try {
      page = await graphRequest(token, account.lastDeltaLink ?? initial);
    } catch (error) {
      if (error.status !== 410 || !account.lastDeltaLink) throw error;
      const since = new Date(Math.max(account.createdAt.getTime(), Date.now() - 7 * 86400000));
      page = await graphRequest(token, startDelta(since));
    }
    const cursor = page['@odata.nextLink'] ?? page['@odata.deltaLink'];
    if (!cursor || !Array.isArray(page.value)) throw new Error('Graph delta response was incomplete');
    const incoming = page.value.filter(message => message.id && !message['@removed'] &&
      Date.parse(message.receivedDateTime) >= account.createdAt.getTime()).map(normalizeMessage);
    const mailboxEmail = account.mailboxEmail ?? user.email;
    const parsed = await checkEmails(incoming, {
      agentEmails: [mailboxEmail, user.email], rejectedPatterns: await rejectedEmailPatterns(user.id),
    });
    const candidates = await checkDuplicates(parsed, user);
    const imported = [];
    for (const { parsedLead, propertyId } of candidates) {
      const [lead] = await tx.insert(leads).values({
        userId: user.id, propertyId, name: parsedLead.name, email: parsedLead.email, phone: parsedLead.phone,
        source: parsedLead.source, status: parsedLead.askClient ? 'unverified' : 'active',
        aiEnabled: !parsedLead.askClient, sourceId: parsedLead.source === 'referral' ? parsedLead.referredBy : parsedLead.sourceId,
        detection: parsedLead.detection ?? null,
      }).returning();
      if (parsedLead.referredBy) {
        await tx.insert(leadNotes).values({ leadId: lead.id, note: 'Referred by: ' + parsedLead.referredBy });
      }
      if (lead.status === 'active') imported.push(lead);
    }
    await checkForLeadAndReply(incoming, user.id, mailboxEmail, account.refreshToken, account);
    await tx.update(oauthAccounts).set({ lastDeltaLink: cursor }).where(eq(oauthAccounts.id, account.id));
    return { imported, mailboxEmail, account, user };
  });
}

router.get('/outlook/sync', requireScheduler, async (_req, res) => {
  if (!microsoftAvailable) return res.json({ synced: 0, failed: 0 });
  const accounts = await db.select({ id: oauthAccounts.id }).from(oauthAccounts)
    .where(eq(oauthAccounts.provider, 'microsoft'));
  let synced = 0;
  let failed = 0;
  for (let index = 0; index < accounts.length; index += 4) {
    const results = await Promise.allSettled(accounts.slice(index, index + 4).map(async ({ id }) => {
      const result = await syncAccount(id);
      if (!result) return false;
      const { account, imported, mailboxEmail, user } = result;
      await sendInitialMessages(imported, mailboxEmail, account.refreshToken, null, null, user, account);
      return true;
    }));
    for (const result of results) {
      if (result.status === 'fulfilled') synced += Number(result.value);
      else {
        failed++;
        console.error('Outlook sync failed:', result.reason?.status ?? result.reason?.name);
      }
    }
  }
  return res.status(failed ? 502 : 200).json({ synced, failed });
});

export default router;
