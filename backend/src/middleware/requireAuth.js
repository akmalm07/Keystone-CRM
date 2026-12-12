import { verifyToken } from '../jwt.js';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { users } from '../../db/schema.js';

export async function sessionUser(token) {
  if (!token) return null;
  let payload;
  try {
    payload = verifyToken(token);
  } catch {
    return null;
  }
  const [user] = await db.select().from(users).where(eq(users.id, payload.id)).limit(1);
  if (!user || user.sessionVersion !== (payload.sessionVersion ?? 0)) return null;
  return user;
}

export async function requireAuth(req, res, next) {
  const user = await sessionUser(req.cookies.token);
  if (!user) return res.status(401).json({ error: 'Sign in to continue.', reauthenticate: true });
  req.user = user;
  next();
}
