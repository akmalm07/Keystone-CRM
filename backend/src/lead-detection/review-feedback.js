import { eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { emailLeadReviewFeedback as feedback } from '../../db/schema.js';

export async function rejectedEmailPatterns(userId) {
  const rows = await db.select({ pattern: feedback.pattern }).from(feedback)
    .where(eq(feedback.userId, userId)).groupBy(feedback.pattern)
    .having(sql`count(*) FILTER (WHERE NOT ${feedback.accepted}) >= 3 AND NOT bool_or(${feedback.accepted})`);
  return new Set(rows.map(row => row.pattern));
}

export async function recordEmailReview(tx, lead, accepted) {
  const fingerprint = lead.detection?.reviewFingerprint;
  if (!fingerprint) return;
  const { pattern, messageKey } = fingerprint;
  await tx.insert(feedback).values({ userId: lead.userId, pattern, messageKey, accepted })
    .onConflictDoUpdate({
      target: [feedback.userId, feedback.pattern, feedback.messageKey],
      set: { accepted: sql`${feedback.accepted} OR ${accepted}` },
    });
}
