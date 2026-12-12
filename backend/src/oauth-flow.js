import { randomBytes, createHash, createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { oauthAccounts, oauthIdentities, users } from '../db/schema.js';
import { cookieJson } from './consts.js';
import { createToken } from './jwt.js';
import { sessionUser } from './middleware/requireAuth.js';

export const frontendRedirect = path => new URL(path, process.env.FRONTEND_URL || 'http://localhost:5173').href;
const stateKey = () => createHmac('sha256', process.env.JWT_SECRET).update('keystone-oauth-state').digest();

export async function startOAuth(req, res, provider, connect) {
  res.set('Cache-Control', 'no-store');
  const user = connect ? await sessionUser(req.cookies.token) : null;
  if (connect && !user) {
    res.sendStatus(401);
    return null;
  }
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const target = user ? (user.onboardComplete ? '/settings' : '/onboard') : '/login';
  const flow = { state, verifier, target, userId: user?.id, sessionVersion: user?.sessionVersion };
  res.cookie(provider + '_oauth_state', jwt.sign(flow, stateKey(), { audience: provider, expiresIn: '10m' }),
    { ...cookieJson, path: '/auth/' + provider, maxAge: 600_000 });
  return { state, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export async function finishOAuth(req, res, provider) {
  res.set('Cache-Control', 'no-store');
  const name = provider + '_oauth_state';
  res.clearCookie(name, { ...cookieJson, path: '/auth/' + provider });
  let flow;
  try {
    flow = jwt.verify(req.cookies[name], stateKey(), { algorithms: ['HS256'], audience: provider });
  } catch {
    res.status(400).send('The sign-in request expired. Start again.');
    return null;
  }
  if (typeof req.query.state !== 'string' || req.query.state !== flow.state) {
    res.status(400).send('The sign-in request expired. Start again.');
    return null;
  }
  if (flow.userId) {
    const user = await sessionUser(req.cookies.token);
    if (!user || user.id !== flow.userId || user.sessionVersion !== flow.sessionVersion) {
      res.sendStatus(401);
      return null;
    }
  }
  if (req.query.error === 'access_denied') {
    res.redirect(frontendRedirect(flow.target + '?mailbox=cancelled'));
    return null;
  }
  if (typeof req.query.code !== 'string' || !req.query.code) {
    res.status(400).send('Missing authorization code.');
    return null;
  }
  return { ...flow, code: req.query.code };
}

export async function signInWithIdentity(res, provider, profile) {
  const key = and(eq(oauthIdentities.provider, provider), eq(oauthIdentities.providerUserId, profile.id));
  const user = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${provider + ':identity:' + profile.id}, 0))`);
    const [identity] = await tx.select({ user: users }).from(oauthIdentities)
      .innerJoin(users, eq(users.id, oauthIdentities.userId)).where(key).limit(1);
    if (identity) return identity.user;
    if (!profile.email || !profile.canRegister) return null;
    const [created] = await tx.insert(users).values({
      name: profile.name || profile.email, email: profile.email, source: provider, emailConfirmed: profile.verified,
    }).onConflictDoNothing({ target: users.email }).returning();
    if (!created) return null;
    await tx.insert(oauthIdentities).values({ userId: created.id, provider, providerUserId: profile.id });
    return created;
  });
  if (!user) return res.status(409).send('Use the original sign-in method for this Keystone account.');
  res.cookie('token', createToken(user.id, user.sessionVersion), cookieJson);
  return res.redirect(frontendRedirect('/google/callback?firstTime=' + !user.onboardComplete));
}

export async function connectMailbox(flow, provider, profile, refreshToken) {
  return db.transaction(async tx => {
    const [user] = await tx.select({ id: users.id, email: users.email }).from(users)
      .where(and(eq(users.id, flow.userId), eq(users.sessionVersion, flow.sessionVersion))).for('update');
    if (!user) return null;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${provider + ':mailbox-id:' + profile.id}, 0))`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${provider + ':mailbox-email:' + profile.email}, 0))`);
    const matching = await tx.select().from(oauthAccounts).where(and(eq(oauthAccounts.provider, provider),
      or(eq(oauthAccounts.providerUserId, profile.id), eq(oauthAccounts.mailboxEmail, profile.email))));
    if (matching.some(account => account.userId !== user.id || account.providerUserId !== profile.id)) return null;
    const [previous] = matching;
    const [own] = await tx.select().from(oauthAccounts).where(and(eq(oauthAccounts.provider, provider),
      eq(oauthAccounts.userId, user.id))).orderBy(desc(oauthAccounts.connectedAt)).limit(1);
    if (own && own.id !== previous?.id) return null;
    const values = { refreshToken, mailboxEmail: profile.email, connectedAt: new Date() };
    const [account] = previous
      ? await tx.update(oauthAccounts).set(values).where(eq(oauthAccounts.id, previous.id)).returning()
      : await tx.insert(oauthAccounts).values({ ...values, userId: user.id, provider, providerUserId: profile.id }).returning();
    if (profile.verified && profile.canRegister && profile.email === user.email) {
      await tx.update(users).set({ emailConfirmed: true }).where(eq(users.id, user.id));
    }
    return account;
  });
}
