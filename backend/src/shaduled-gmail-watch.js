import { Router } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { eq, and, lt, or, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { oauthAccounts } from '../db/schema.js';
import { isExpiredTokenError } from './gmail.js';
import { buildReconsentUrl } from './google-auth.js';

import { requireScheduler } from './middleware/requireScheduler.js';

const schaduledGmailWatchRouter = Router();

async function refreshGmailWatch(_req, res) {
  if (!process.env.GMAIL_TOPIC) return res.sendStatus(503);
  // Logic layer
  const oneDayMS = 24 * 60 * 60 * 1000;

  const accounts = await db
    .select()
    .from(oauthAccounts)
    .where(
      and(
        eq(oauthAccounts.provider, 'google'),
        or(isNull(oauthAccounts.gmailWatchExpiration),
          lt(oauthAccounts.gmailWatchExpiration, new Date(Date.now() + oneDayMS)))
      )
    );

  let success = 0;
  let failed = 0;

  for (const account of accounts) {
    try {
      const oauth2Client = new OAuth2Client(
        process.env.GOOGLE_CLIENT_ID,
        process.env.GOOGLE_CLIENT_SECRET,
        process.env.GOOGLE_REDIRECT_URI
      );

      oauth2Client.setCredentials({
        refresh_token: account.refreshToken,
      });

      const accessToken = await oauth2Client.getAccessToken();

      if (!accessToken.token) {
        throw new Error('Failed to obtain access token');
      }

      const response = await fetch(
        'https://gmail.googleapis.com/gmail/v1/users/me/watch',
        {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: `Bearer ${accessToken.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            topicName: process.env.GMAIL_TOPIC,
            labelIds: ['INBOX'],
          }),
        }
      );

      if (!response.ok) {
        throw new Error(
          `Watch failed: ${await response.text()}`
        );
      }

      const watch = await response.json();

      await db.update(oauthAccounts).set({
        gmailWatchExpiration: new Date(Number(watch.expiration)),
        lastHistoryId: sql`coalesce(${oauthAccounts.lastHistoryId}, ${watch.historyId})`,
      }).where(eq(oauthAccounts.id, account.id));

      success++;
    } catch (err) {
      if (isExpiredTokenError(err)) {
        // The stored refresh token is expired or revoked for this account.
        // Log a clear message with the re-consent URL so the user knows
        // they need to re-authorize, then continue processing other accounts.
        console.error(
          `Refresh token expired for oauth account ${account.id}. ` +
          `User must re-authorize at: ${buildReconsentUrl()}`
        );
      } else {
        console.error(
          `Failed to refresh Gmail watch for account ${account.id}:`,
          err
        );
      }

      failed++;
    }
  }

  return res.json({
    success,
    failed,
  });
}

schaduledGmailWatchRouter.get('/gmail-watch-reset/daily', requireScheduler, refreshGmailWatch);

export default schaduledGmailWatchRouter;
