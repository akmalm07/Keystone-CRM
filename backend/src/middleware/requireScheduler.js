import { OAuth2Client } from 'google-auth-library';

const client = new OAuth2Client();

export async function requireScheduler(req, res, next) {
  const audience = process.env.SCHEDULER_URL;
  const email = process.env.SCHEDULER_AUTH_SERVICE_ACCOUNT;
  if (!audience || !email) return res.sendStatus(503);
  const authorization = req.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return res.sendStatus(401);
  try {
    const ticket = await client.verifyIdToken({ idToken: authorization.slice(7), audience });
    const identity = ticket.getPayload();
    if (identity?.email !== email || identity.email_verified !== true) return res.sendStatus(401);
  } catch {
    return res.sendStatus(401);
  }
  next();
}
