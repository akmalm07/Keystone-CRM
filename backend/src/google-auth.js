import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { eq, and, sql } from 'drizzle-orm';
import { db } from '../db/index.js'
import { users, oauthAccounts } from '../db/schema.js'
import { createToken } from './jwt.js'
import { sessionUser } from './middleware/requireAuth.js'
import { cookieJson } from './consts.js';

const googleAuthRouter = Router();

const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
const redirectUri = process.env.GOOGLE_REDIRECT_URI;

const SCOPES = (process.env.GOOGLE_SCOPES || '').split(',').map(scope => scope.trim()).filter(Boolean);
const googleConfigured = Boolean(clientId && clientSecret && redirectUri && SCOPES.length);
const stateCookie = { ...cookieJson, path: '/auth/google' };

// The frontend origin — used for post-OAuth redirects back into the SPA.
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

/*
|--------------------------------------------------------------------------
| Helpers
|--------------------------------------------------------------------------
*/

function startGoogleAuth(_req, res) {
  if (!googleConfigured) return res.status(503).send('Google sign-in is unavailable.');
  const state = randomBytes(32).toString('base64url');
  res.cookie('google_oauth_state', state, { ...stateCookie, maxAge: 10 * 60 * 1000 });
  const oauth2Client = new OAuth2Client(clientId, clientSecret, redirectUri);
  return res.redirect(oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    state,
    prompt: 'consent',
  }));
}

/* Returns a Google OAuth URL that forces the consent screen, causing Google
 * to issue a fresh refresh token. Use this when a stored refresh token has
 * expired or been revoked and the user must re-authorize.
 *
 * Returns:
 *   string — the full Google OAuth consent URL
 */
export function buildReconsentUrl() {
  return new URL('/auth/google/signup', FRONTEND_URL).href;
}

async function setupGmailWatch({ oauth2Client, oauthDbId }) {
  const accessToken = await oauth2Client.getAccessToken();

  const response = await fetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/watch',
    {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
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
    throw new Error('Gmail watch returned status ' + response.status);
  }

  const json = await response.json();

  await db.update(oauthAccounts).set({
    gmailWatchExpiration: new Date(Number(json.expiration)),
    lastHistoryId: sql`coalesce(${oauthAccounts.lastHistoryId}, ${json.historyId})`,
  }).where(eq(oauthAccounts.id, oauthDbId));
}

/*
|--------------------------------------------------------------------------
| Routes
|--------------------------------------------------------------------------
*/

/* Called by the frontend to initiate Google OAuth signup.
 * Redirects the browser to the Google consent screen.
 *
 * Query: None
 * Headers: None
 * Request Body: None
 *
 * Response:
 *   302 redirect to Google OAuth consent URL
 */
googleAuthRouter.get('/signup', startGoogleAuth);

/* Called by the frontend to initiate Google OAuth login.
 * If the user already has a valid session cookie, returns authenticated: true
 * so the frontend can skip the OAuth flow entirely.
 *
 * Query: None
 * Headers: None
 * Request Body: None
 *
 * Response:
 *   { authenticated: true } — if a valid session cookie exists
 *   302 redirect to Google OAuth consent URL — otherwise
 */
googleAuthRouter.get('/login', startGoogleAuth);

// Accept the configured Google redirect and the legacy root callback.
googleAuthRouter.get(['/', '/callback'], async (req, res) => {
  if (!googleConfigured) return res.status(503).send('Google sign-in is unavailable.');
  const { code, state, error } = req.query;
  const expectedState = req.cookies.google_oauth_state;
  res.clearCookie('google_oauth_state', stateCookie);
  if (typeof state !== 'string' || !expectedState || state !== expectedState) {
    return res.status(400).send('The Google sign-in request expired. Start sign-in again.');
  }
  if (error === 'access_denied') return res.redirect(`${FRONTEND_URL}/login`);
  if (typeof code !== 'string' || !code) return res.status(400).send('Missing authorization code.');

  try {
    let userFirstTime = false;

    const oauth2Client = new OAuth2Client(
      clientId,
      clientSecret,
      redirectUri
    );

    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    const refreshToken = tokens.refresh_token;

    const response = await fetch(
      'https://www.googleapis.com/oauth2/v2/userinfo',
      {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
        signal: AbortSignal.timeout(10000),
      }
    );

    if (!response.ok) {
      console.error('Google profile request failed:', response.status);
      return res.status(400).send('Failed to get user info');
    }

    const userInfo = await response.json();

    if (!userInfo?.id || !userInfo?.email || userInfo.verified_email !== true) {
      return res.status(400).json({
        error: 'Failed to fetch Google user info',
      });
    }

    const currentUser = await sessionUser(req.cookies.token);
    const normalizedEmail = userInfo.email.trim().toLowerCase();
    if (currentUser && currentUser.email !== normalizedEmail) {
      return res.status(400).send('Choose the Google account with your Keystone email address.');
    }
    let userId;
    let sessionVersion;

    const [existingAccount] = await db
      .select({
        accountId: oauthAccounts.id,
        userId: users.id,
        email: users.email,
        sessionVersion: users.sessionVersion,
        onboardComplete: users.onboardComplete,
      })
      .from(oauthAccounts)
      .innerJoin(users, eq(oauthAccounts.userId, users.id))
      .where(
        and(
          eq(oauthAccounts.providerUserId, userInfo.id),
          eq(oauthAccounts.provider, 'google')
        )
      )
      .limit(1);

    let oauthDbId;

    if (existingAccount) {
      // Returning user — update the refresh token if Google issued a new one,
      // but never touch onboardComplete or any other user fields. We must not
      // overwrite progress the user has already made.
      oauthDbId = existingAccount.accountId;

      if (userInfo.email.trim().toLowerCase() !== existingAccount.email.trim().toLowerCase()) {
        return res.status(400).json({
          error: 'Failed to verify email',
        });
      }

      userId = existingAccount.userId;
      sessionVersion = existingAccount.sessionVersion;
      userFirstTime = !existingAccount.onboardComplete;

      if (refreshToken) {
        await db
          .update(oauthAccounts)
          .set({ refreshToken })
          .where(eq(oauthAccounts.id, existingAccount.accountId));
      }
    } else {
      const ticket = tokens.id_token && await oauth2Client.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
      const identity = ticket?.getPayload();
      const googleManagesEmail = identity?.sub === userInfo.id && identity.email_verified &&
        identity.email?.toLowerCase() === normalizedEmail &&
        (normalizedEmail.endsWith('@gmail.com') || identity.hd);
      if (!googleManagesEmail) {
        return res.status(400).send('Use a Gmail or Google Workspace address, or sign up with email and a password.');
      }
      if (!refreshToken) {
        return res.status(400).send('Google did not grant offline access. Remove the existing grant and reconnect.');
      }

      const linked = await db.transaction(async tx => {
        let user;
        if (currentUser) {
          [user] = await tx.select().from(users)
            .where(and(eq(users.id, currentUser.id), eq(users.sessionVersion, currentUser.sessionVersion)))
            .for('update');
          if (!user) return null;
        } else {
          [user] = await tx.insert(users).values({
            name: userInfo.name || normalizedEmail,
            email: normalizedEmail,
            emailConfirmed: true,
            source: 'google',
          }).onConflictDoNothing({ target: users.email }).returning();
          if (!user) return null;
        }

        const [previous] = await tx.select().from(oauthAccounts)
          .where(and(eq(oauthAccounts.userId, user.id), eq(oauthAccounts.provider, 'google'))).limit(1);
        if (previous && previous.providerUserId !== userInfo.id) return null;
        const [account] = previous
          ? await tx.update(oauthAccounts).set({ refreshToken }).where(eq(oauthAccounts.id, previous.id)).returning({ id: oauthAccounts.id })
          : await tx.insert(oauthAccounts).values({
              userId: user.id, provider: 'google', providerUserId: userInfo.id, refreshToken,
            }).returning({ id: oauthAccounts.id });
        if (!user.emailConfirmed) {
          await tx.update(users).set({ emailConfirmed: true }).where(eq(users.id, user.id));
        }
        return { user, account };
      });
      if (!linked) return res.status(409).send('Sign in to your existing Keystone account before connecting Google.');
      oauthDbId = linked.account.id;
      userId = linked.user.id;
      sessionVersion = linked.user.sessionVersion;
      userFirstTime = !linked.user.onboardComplete;
    }

    try {
      if (process.env.GMAIL_TOPIC) {
        await setupGmailWatch({ oauth2Client, oauthDbId });
      }
    } catch (err) {
      console.error('Error setting up Gmail watch:', err.code ?? err.name);
      // Non-fatal — continue with redirect
    }

    res.cookie('token', createToken(userId, sessionVersion), cookieJson);
    return res.redirect(`${FRONTEND_URL}/google/callback?firstTime=${userFirstTime}`);

  } catch (err) {
    console.error('OAuth callback error:', err.code ?? err.name);
    return res.status(500).json({ error: 'Authentication failed' });
  }
});

/* Called by the frontend to check whether the current session cookie is valid.
 *
 * Query: None
 * Headers: None
 * Request Body: None
 *
 * Response:
 *   { authenticated: true }  — valid session cookie present
 *   { authenticated: false } — no cookie or invalid/expired token
 */
googleAuthRouter.get('/status', async (req, res) => res.json({
  authenticated: Boolean(await sessionUser(req.cookies.token)),
}));

/* Called by the frontend to log the user out.
 * Clears the session cookie.
 *
 * Query: None
 * Headers: None
 * Request Body: None
 *
 * Response:
 *   200 'Logged out successfully.'
 */
googleAuthRouter.get('/logout', (req, res) => {
  try {
    res.clearCookie('token', cookieJson);
    res.send('Logged out successfully.');
  } catch (err) {
    res.status(500).send('Logout failed.');
  }
});

export default googleAuthRouter;
