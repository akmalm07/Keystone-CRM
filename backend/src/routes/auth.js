import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHmac } from 'node:crypto';
import { db } from '../../db/index.js';
import { users } from '../../db/schema.js';
import { and, eq } from 'drizzle-orm';
import { createToken } from '../jwt.js';
import { cookieJson } from '../consts.js';
import { requireAuth, sessionUser } from '../middleware/requireAuth.js';
import { passwordEmailConfigured, sendEmail } from '../phone.js';

const router = Router();

const PASSWORD_RESET_SECRET = process.env.PASSWORD_RESET_SECRET || process.env.JWT_SECRET;
const APP_BASE_URL = process.env.APP_BASE_URL || 'http://localhost:5173';
const resetExpiry = process.env.TEMP_TOKEN_EXPIRATION || '15m';
const invalidReset = { error: 'This reset link is invalid or has expired. Please request a new one.' };
const invalidLogin = { error: 'Email or password is incorrect.' };
const dummyPasswordHash = bcrypt.hashSync('placeholder for invalid login', 12);

function validEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function validPassword(password) {
  return typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password) <= 72;
}

function resetVersion(passwordHash) {
  return createHmac('sha256', PASSWORD_RESET_SECRET).update(passwordHash).digest('base64url');
}

function safeUser(user) {
  const { passwordHash, sessionVersion, ...rest } = user;
  return rest;
}

async function sendVerification(user) {
  const token = jwt.sign({ userId: user.id, email: user.email, version: user.sessionVersion, purpose: 'email_confirmation' },
    PASSWORD_RESET_SECRET, { expiresIn: '1h' });
  const link = APP_BASE_URL + '/confirm-email?token=' + token;
  await sendEmail(user.email, 'Verify your Keystone email', `<p><a href="${link}">Verify your email</a></p><p>This link expires in one hour.</p>`,
    'Verify your Keystone email within one hour: ' + link);
}

// POST /api/auth/signup
router.post('/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || name.length > 160 || !validEmail(email) || !validPassword(password)) {
      return res.status(400).json({ error: 'Provide a name, a valid email, and a password of at least 8 characters and at most 72 bytes.' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = await bcrypt.hash(password, 12);
    const [newUser] = await db.insert(users).values({
      name: name.trim(),
      email: normalizedEmail,
      passwordHash,
      source: 'manual',
    }).onConflictDoNothing({ target: users.email }).returning();
    if (!newUser) return res.status(409).json({ error: 'An account with that email already exists.' });

    const token = createToken(newUser.id, newUser.sessionVersion);
    res.cookie('token', token, cookieJson);
    if (passwordEmailConfigured) {
      await sendVerification(newUser).catch(error => console.error('Signup verification email failed:', error.name));
    }
    return res.status(201).json({ user: safeUser(newUser) });
  } catch (err) {
    console.error('POST /api/auth/signup error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body ?? {};
    if (!validEmail(email) || typeof password !== 'string' || !password || Buffer.byteLength(password) > 1024) {
      return res.status(400).json({ error: 'email and password are required' });
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email.toLowerCase().trim()))
      .limit(1);

    const passwordHash = user?.source === 'manual' && user.passwordHash;
    const valid = await bcrypt.compare(password, passwordHash || dummyPasswordHash);
    if (!passwordHash || !valid) return res.status(401).json(invalidLogin);

    const token = createToken(user.id, user.sessionVersion);
    res.cookie('token', token, cookieJson);
    return res.json({ user: safeUser(user) });
  } catch (err) {
    console.error('POST /api/auth/login error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/auth/logout
router.post('/logout', requireAuth, async (req, res) => {
  res.clearCookie('token', cookieJson);
  return res.json({ message: 'Logged out successfully' });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => res.json({ user: safeUser(req.user) }));

router.get('/session', async (req, res) => {
  const user = await sessionUser(req.cookies.token);
  return res.json({ user: user ? safeUser(user) : null });
});

router.post('/email/verification', requireAuth, async (req, res) => {
  if (req.user.emailConfirmed) return res.json({ verified: true });
  if (!passwordEmailConfigured) return res.status(503).json({ error: 'Verification email is unavailable.' });
  try {
    await sendVerification(req.user);
    return res.json({ sent: true });
  } catch {
    return res.status(502).json({ error: 'Could not send the verification email.' });
  }
});

router.post('/email/confirm', async (req, res) => {
  let token;
  try {
    token = jwt.verify(req.body?.token, PASSWORD_RESET_SECRET, { algorithms: ['HS256'] });
    if (token.purpose !== 'email_confirmation') throw new Error('Wrong token purpose');
  } catch {
    return res.status(400).json({ error: 'Invalid or expired verification link.' });
  }
  const [confirmed] = await db.update(users).set({ emailConfirmed: true }).where(and(
    eq(users.id, token.userId), eq(users.email, token.email), eq(users.sessionVersion, token.version),
    eq(users.emailConfirmed, false),
  )).returning({ id: users.id });
  if (!confirmed) return res.status(400).json({ error: 'Verification link is expired or already used.' });
  return res.json({ verified: true });
});

// POST /api/auth/change-password  (request reset link)
router.post('/change-password', async (req, res) => {
  try {
    const { email } = req.body ?? {};
    if (!validEmail(email)) return res.status(400).json({ error: 'A valid email is required.' });
    if (!passwordEmailConfigured) return res.status(503).json({ error: 'Password reset email is currently unavailable.' });

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email.toLowerCase().trim()))
      .limit(1);

    const genericOk = { message: 'If an account with that email exists, a password reset link has been sent.' };
    if (!user || !user.passwordHash || user.source !== 'manual') {
      return res.status(200).json(genericOk);
    }

    const resetToken = jwt.sign(
      { userId: user.id, version: resetVersion(user.passwordHash), purpose: 'password_reset' },
      PASSWORD_RESET_SECRET,
      { expiresIn: resetExpiry }
    );
    const resetLink = `${APP_BASE_URL}/change-password?token=${resetToken}&changePassword=true`;

    await sendEmail(
      user.email,
      'Reset your Keystone CRM password',
      '<h1>Password Reset Request</h1>' +
      '<p>Click the link below to set a new password.</p>' +
      `<p><a href="${resetLink}" style="background:#4f46e5;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;display:inline-block;">Reset My Password</a></p>` +
      '<p>If you did not request this, you can safely ignore this email.</p>',
      `Reset your Keystone CRM password: ${resetLink}\n\nIf you did not request this, you can ignore this email.`
    ).catch((err) => console.error('Password reset email failed:', err));

    return res.status(200).json(genericOk);
  } catch (err) {
    console.error('POST /api/auth/change-password error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/auth/change-password/confirm
router.post('/change-password/confirm', async (req, res) => {
  try {
    const { token, newPassword } = req.body ?? {};
    if (typeof token !== 'string' || !validPassword(newPassword)) {
      return res.status(400).json({ error: 'Provide a reset token and a password of at least 8 characters and at most 72 bytes.' });
    }

    let payload;
    try {
      payload = jwt.verify(token, PASSWORD_RESET_SECRET, { algorithms: ['HS256'] });
    } catch {
      return res.status(400).json(invalidReset);
    }

    if (payload.purpose !== 'password_reset' || !payload.exp || !Number.isSafeInteger(payload.userId)) {
      return res.status(400).json(invalidReset);
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, payload.userId))
      .limit(1);

    if (!user?.passwordHash || user.source !== 'manual' || payload.version !== resetVersion(user.passwordHash)) {
      return res.status(400).json(invalidReset);
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 12);
    const [changed] = await db.update(users)
      .set({ passwordHash: newPasswordHash, emailConfirmed: true, sessionVersion: user.sessionVersion + 1 })
      .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash))).returning({ id: users.id });
    if (!changed) return res.status(400).json(invalidReset);

    if (passwordEmailConfigured) await sendEmail(
      user.email,
      'Your Keystone CRM password has changed',
      '<h1>Password Changed</h1>' +
      '<p>Your Keystone CRM account password was just changed.</p>' +
      '<p>If you did not make this change, please contact support immediately.</p>',
      'Your Keystone CRM password was changed. If you did not make this change, contact support immediately.'
    ).catch((err) => console.error('Password change notification email failed:', err));

    return res.status(200).json({ message: 'Password changed successfully.' });
  } catch (err) {
    console.error('POST /api/auth/change-password/confirm error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
