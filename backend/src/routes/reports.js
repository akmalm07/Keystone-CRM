import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { notificationDeliveries } from '../../db/schema.js';
import { requireScheduler } from '../middleware/requireScheduler.js';
import { passwordEmailConfigured, sendEmail, sendSMS, smsConfigured, telnyxNumber } from '../phone.js';

const router = Router();
const day = 86400000;
const channels = preference => preference === 'both' ? ['email', 'sms']
  : preference === 'off' ? [] : [preference];

async function deliver(user, report, start, channel, subject, body) {
  return db.transaction(async tx => {
    const [reservation] = await tx.insert(notificationDeliveries).values({
      userId: user.id, report, windowStart: start, channel,
    }).onConflictDoNothing().returning({ id: notificationDeliveries.userId });
    if (!reservation) return false;
    if (channel === 'email') {
      if (!passwordEmailConfigured) throw new Error('Email provider unavailable');
      await sendEmail(user.email, subject, '<p>' + body + '</p>', body);
    } else {
      if (!smsConfigured) throw new Error('SMS provider unavailable');
      const { rows: [consent] } = await tx.execute(sql`SELECT EXISTS (
        SELECT 1 FROM unassigned_sms WHERE opted_out AND telnyx_number = ${telnyxNumber} AND contact_number = ${user.phone}
        UNION ALL
        SELECT 1 FROM conversations WHERE (opted_out OR status = 'opted_out')
          AND sms_telnyx_number = ${telnyxNumber} AND sms_contact_number = ${user.phone}
      ) AS stopped`);
      if (consent.stopped) return false;
      const sent = await sendSMS(user.phone, subject + ': ' + body);
      if (!sent.success) throw new Error('Report SMS failed');
    }
    return true;
  });
}

router.post('/reports/daily', requireScheduler, async (_req, res) => {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const week = end.getUTCDay() === 1;
  const { rows: accounts } = await db.execute(sql`
    SELECT id, email, phone, notification_phone_verified_at, notify_new_lead, notify_new_message, notify_weekly_summery
    FROM users WHERE email_confirmed AND (notify_new_lead <> 'off' OR notify_new_message <> 'off'
      OR (${week} AND notify_weekly_summery <> 'off'))
  `);
  let sent = 0;
  let failed = 0;
  for (const user of accounts) {
    const plans = [
      ['new-leads', 1, user.notify_new_lead, 'Keystone daily lead report'],
      ['replies', 1, user.notify_new_message, 'Keystone daily reply report'],
      ...(week ? [['weekly', 7, user.notify_weekly_summery, 'Keystone weekly summary']] : []),
    ];
    for (const [report, days, preference, subject] of plans) {
      const enabled = channels(preference).filter(channel => channel !== 'sms' || user.phone && user.notification_phone_verified_at);
      if (!enabled.length) continue;
      const start = new Date(end.getTime() - days * day);
      const { rows: [counts] } = await db.execute(sql`
        SELECT (SELECT count(*) FROM leads WHERE user_id = ${user.id} AND created_at >= ${start} AND created_at < ${end})::integer AS leads,
          (SELECT count(*) FROM sms m JOIN conversations c ON c.id = m.conversation_id
            WHERE c.sms_user_id = ${user.id} AND m.direction = 'inbound' AND m.sent_at >= ${start} AND m.sent_at < ${end})::integer +
          (SELECT count(*) FROM email m JOIN conversations c ON c.id = m.conversation_id JOIN leads l ON l.id = c.lead_id
            WHERE l.user_id = ${user.id} AND m.direction = 'inbound' AND m.sent_at >= ${start} AND m.sent_at < ${end})::integer AS replies
      `);
      if ((report === 'new-leads' && !counts.leads) || (report === 'replies' && !counts.replies)) continue;
      const body = report === 'new-leads' ? `New leads: ${counts.leads}.`
        : report === 'replies' ? `Inbound replies: ${counts.replies}.`
          : `New leads: ${counts.leads}. Inbound replies: ${counts.replies}.`;
      for (const channel of enabled) {
        try {
          if (await deliver(user, report, start, channel, subject, body)) sent++;
        } catch (error) {
          failed++;
          console.error('Notification delivery failed:', report, channel, error.name);
        }
      }
    }
  }
  return res.status(failed ? 502 : 200).json({ sent, failed });
});

export default router;
