import { Router } from 'express';
import { createHmac, randomInt } from 'node:crypto';
import { db } from '../../db/index.js';
import { notificationPhoneChallenges, users } from '../../db/schema.js';
import { and, eq, lt } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendSMS, smsConfigured } from '../phone.js';
import { smsNumber } from '../validation.js';

const router = Router();
const phoneDigest = (userId, phone, code) => createHmac('sha256', process.env.JWT_SECRET)
  .update(JSON.stringify(['notification-phone', userId, phone, code])).digest('hex');

router.post('/notification-phone', requireAuth, async (req, res) => {
  if (!req.user.emailConfirmed) return res.status(403).json({ error: 'Verify your email first.' });
  if (!smsConfigured) return res.status(503).json({ error: 'SMS is unavailable.' });
  const phone = smsNumber(req.body?.phone);
  if (!phone) return res.status(400).json({ error: 'Enter a valid phone number.' });
  const code = String(randomInt(100000, 1000000));
  const values = { phone, codeDigest: phoneDigest(req.user.id, phone, code), sentAt: new Date(), attempts: 0 };
  const [challenge] = await db.insert(notificationPhoneChallenges).values({ ...values, userId: req.user.id })
    .onConflictDoUpdate({
      target: notificationPhoneChallenges.userId, set: values,
      setWhere: lt(notificationPhoneChallenges.sentAt, new Date(Date.now() - 60_000)),
    }).returning({ id: notificationPhoneChallenges.userId });
  if (!challenge) return res.status(429).json({ error: 'Wait a minute before requesting another code.' });
  const result = await sendSMS(phone, 'Your Keystone notification verification code is ' + code + '. It expires in 10 minutes.');
  if (!result.success) return res.status(502).json({ error: 'Could not send the verification code.' });
  return res.json({ sent: true });
});

router.post('/notification-phone/confirm', requireAuth, async (req, res) => {
  const code = req.body?.code;
  if (!req.user.emailConfirmed || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter the six-digit code.' });
  }
  const confirmed = await db.transaction(async tx => {
    const match = eq(notificationPhoneChallenges.userId, req.user.id);
    const [challenge] = await tx.select().from(notificationPhoneChallenges).where(match).for('update');
    if (!challenge || challenge.attempts >= 5 || Date.now() - challenge.sentAt.getTime() > 600_000) return false;
    if (challenge.codeDigest !== phoneDigest(req.user.id, challenge.phone, code)) {
      await tx.update(notificationPhoneChallenges).set({ attempts: challenge.attempts + 1 }).where(match);
      return false;
    }
    await tx.update(users).set({ phone: challenge.phone, notificationPhoneVerifiedAt: new Date() })
      .where(and(eq(users.id, req.user.id), eq(users.emailConfirmed, true)));
    await tx.delete(notificationPhoneChallenges).where(match);
    return true;
  });
  return confirmed ? res.json({ verified: true }) : res.status(400).json({ error: 'Invalid or expired code.' });
});

// POST /api/settings/preferences
router.post('/preferences', requireAuth, async (req, res) => {
  const { newLeadNotify, newMessageReplyNotify, weeklySummeryNotify } = req.body ?? {};
  const values = [newLeadNotify, newMessageReplyNotify, weeklySummeryNotify].filter(value => value !== undefined);
  if (!values.length || values.some(value => !['sms', 'email', 'both', 'off'].includes(value))) {
    return res.status(400).json({ error: 'Invalid data' });
  }
  try {
    await db
      .update(users)
      .set({ newLeadNotify, newMessageReplyNotify, weeklySummeryNotify })
      .where(eq(users.id, req.user.id));
    return res.json({ success: true });
  } catch (err) {
    console.error('POST /api/settings/preferences error:', err);
    return res.status(500).json({ error: 'Failed to update preferences' });
  }
});

export default router;
