import { Router } from 'express';
import { connectMailbox, finishOAuth, frontendRedirect, signInWithIdentity, startOAuth } from './oauth-flow.js';
import { graphRequest, microsoftAvailable, microsoftToken, microsoftMailScopes } from './outlook.js';

const router = Router();
const identityScopes = ['openid', 'profile', 'email', 'https://graph.microsoft.com/User.Read'];

async function start(req, res, connect = false) {
  if (!microsoftAvailable) return res.status(503).send('Microsoft sign-in is unavailable.');
  const flow = await startOAuth(req, res, 'microsoft', connect);
  if (!flow) return;
  const query = new URLSearchParams({
    client_id: process.env.MICROSOFT_CLIENT_ID,
    redirect_uri: process.env.MICROSOFT_REDIRECT_URI,
    response_type: 'code',
    scope: [...identityScopes, ...(connect ? ['offline_access', ...microsoftMailScopes] : [])].join(' '),
    state: flow.state,
    code_challenge: flow.challenge,
    code_challenge_method: 'S256',
    ...(connect && { prompt: 'select_account' }),
  });
  return res.redirect('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?' + query);
}

router.get(['/login', '/signup'], (req, res) => start(req, res));
router.get('/connect', (req, res) => start(req, res, true));
router.get(['/callback', '/auth'], async (req, res) => {
  if (!microsoftAvailable) return res.sendStatus(503);
  const flow = await finishOAuth(req, res, 'microsoft');
  if (!flow) return;
  try {
    const tokens = await microsoftToken({
      grant_type: 'authorization_code', code: flow.code, code_verifier: flow.verifier,
      redirect_uri: process.env.MICROSOFT_REDIRECT_URI,
    });
    const me = await graphRequest(tokens.access_token, '/me?$select=id,displayName,mail,userPrincipalName');
    const email = (me.mail || me.userPrincipalName)?.trim().toLowerCase();
    if (!me.id || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.sendStatus(400);
    const profile = { id: me.id, email, name: me.displayName, verified: false, canRegister: true };
    if (!flow.userId) return await signInWithIdentity(res, 'microsoft', profile);

    const granted = new Set(tokens.scope?.toLowerCase().split(/\s+/).map(scope => scope.split('/').at(-1)));
    if (!tokens.refresh_token || !['mail.readwrite', 'mail.send'].every(scope => granted.has(scope))) {
      return res.redirect(frontendRedirect(flow.target + '?mailbox=permissions'));
    }
    await graphRequest(tokens.access_token, '/me/mailFolders/inbox?$select=id');
    const account = await connectMailbox(flow, 'microsoft', profile, tokens.refresh_token);
    return res.redirect(frontendRedirect(flow.target + (account ? '?mailbox=connected' : '?mailbox=conflict')));
  } catch (error) {
    console.error('Microsoft OAuth failed:', error.status ?? error.name);
    return res.redirect(frontendRedirect(flow.target + '?mailbox=failed'));
  }
});
export default router;
