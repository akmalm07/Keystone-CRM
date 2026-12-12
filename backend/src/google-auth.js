import { Router } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { oauthAccounts } from '../db/schema.js';
import { connectMailbox, finishOAuth, frontendRedirect, signInWithIdentity, startOAuth } from './oauth-flow.js';

const router = Router();
const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret, GOOGLE_REDIRECT_URI: redirect } = process.env;
const identityScopes = ['openid', 'email', 'profile'];
const readScope = 'https://www.googleapis.com/auth/gmail.readonly';
const sendScope = 'https://www.googleapis.com/auth/gmail.send';
const modifyScope = 'https://www.googleapis.com/auth/gmail.modify';

export const googleAvailable = Boolean(id && secret && redirect);

export function buildReconsentUrl() {
  return frontendRedirect('/settings');
}

async function start(req, res, connect = false) {
  if (!googleAvailable) return res.status(503).send('Google sign-in is unavailable.');
  const flow = await startOAuth(req, res, 'google', connect);
  if (!flow) return;
  const client = new OAuth2Client(id, secret, redirect);
  res.redirect(client.generateAuthUrl({
    state: flow.state,
    code_challenge: flow.challenge,
    code_challenge_method: 'S256',
    scope: connect ? [...identityScopes, readScope, sendScope] : identityScopes,
    ...(connect && { access_type: 'offline', prompt: 'consent select_account' }),
  }));
}

router.get(['/login', '/signup'], (req, res) => start(req, res));
router.get('/connect', (req, res) => start(req, res, true));
router.get(['/', '/callback'], async (req, res) => {
  if (!googleAvailable) return res.sendStatus(503);
  const flow = await finishOAuth(req, res, 'google');
  if (!flow) return;
  try {
    const client = new OAuth2Client(id, secret, redirect);
    const { tokens } = await client.getToken({ code: flow.code, codeVerifier: flow.verifier });
    if (!tokens.id_token) return res.sendStatus(400);
    const identity = (await client.verifyIdToken({ idToken: tokens.id_token, audience: id })).getPayload();
    const email = identity?.email?.trim().toLowerCase();
    if (!identity?.sub || !email || identity.email_verified !== true) return res.sendStatus(400);
    const profile = {
      id: identity.sub, email, name: identity.name, verified: true,
      canRegister: email.endsWith('@gmail.com') || Boolean(identity.hd),
    };
    if (!flow.userId) return await signInWithIdentity(res, 'google', profile);

    const scopes = new Set(tokens.scope?.split(/\s+/));
    if (!tokens.refresh_token || !(scopes.has(modifyScope) || (scopes.has(readScope) && scopes.has(sendScope)))) {
      return res.redirect(frontendRedirect(flow.target + '?mailbox=permissions'));
    }
    // Confirm this Google account actually has a Gmail mailbox.
    client.setCredentials(tokens);
    const accessToken = (await client.getAccessToken()).token;
    const profileResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10000),
    });
    if (!profileResponse.ok) return res.redirect(frontendRedirect(flow.target + '?mailbox=unavailable'));
    const mailboxEmail = (await profileResponse.json()).emailAddress?.trim().toLowerCase();
    if (!mailboxEmail) return res.redirect(frontendRedirect(flow.target + '?mailbox=unavailable'));
    const account = await connectMailbox(flow, 'google', { ...profile, email: mailboxEmail }, tokens.refresh_token);
    if (!account) return res.redirect(frontendRedirect(flow.target + '?mailbox=conflict'));
    if (process.env.GMAIL_TOPIC) {
      try {
        const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/watch', {
          method: 'POST', headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ topicName: process.env.GMAIL_TOPIC, labelIds: ['INBOX'] }),
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error(String(response.status));
        const watch = await response.json();
        await db.update(oauthAccounts).set({
          gmailWatchExpiration: new Date(Number(watch.expiration)),
          lastHistoryId: sql`coalesce(${oauthAccounts.lastHistoryId}, ${watch.historyId})`,
        }).where(eq(oauthAccounts.id, account.id));
      } catch {
        return res.redirect(frontendRedirect(flow.target + '?mailbox=pending'));
      }
    }
    return res.redirect(frontendRedirect(flow.target + '?mailbox=connected'));
  } catch (error) {
    console.error('Google OAuth failed:', error.code ?? error.name);
    return res.redirect(frontendRedirect(flow.target + '?mailbox=failed'));
  }
});
export default router;
