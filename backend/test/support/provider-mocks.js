import assert from 'node:assert/strict';
import { OAuth2Client } from 'google-auth-library';

const profiles = JSON.parse(process.env.KEYSTONE_TEST_GOOGLE_PROFILES);
const profileFor = code => {
  if (!Object.hasOwn(profiles, code)) throw new Error('Unknown Google test profile');
  return { code, email: profiles[code] };
};

OAuth2Client.prototype.getToken = async ({ code, codeVerifier }) => {
  assert.ok(codeVerifier?.length >= 43);
  profileFor(code);
  return { tokens: { access_token: code, id_token: code, ...(code.startsWith('mail-') && {
    refresh_token: 'test-refresh-token',
    scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
  }) } };
};

OAuth2Client.prototype.verifyIdToken = async ({ idToken, audience }) => {
  if (idToken === 'pubsub-fixture' || idToken === 'scheduler-fixture') {
    assert.equal(audience, process.env.PUB_SUB_AUDIENCE);
    const email = idToken === 'pubsub-fixture' ? process.env.GOOGLE_PUB_SUB_AUTH_SERVICE_ACCOUNT : process.env.SCHEDULER_AUTH_SERVICE_ACCOUNT;
    return { getPayload: () => ({ email, email_verified: true }) };
  }
  const { code, email } = profileFor(idToken);
  return { getPayload: () => ({ sub: code, email, email_verified: true, hd: 'example.test' }) };
};

OAuth2Client.prototype.getAccessToken = async function () {
  assert.equal(this.credentials.refresh_token, 'test-refresh-token');
  return { token: 'gmail-access-fixture' };
};

const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  if (url === 'https://api.telnyx.com/v2/email_messages') {
    return realFetch(process.env.KEYSTONE_TEST_PROVIDER_ORIGIN + '/v2/email_messages', options);
  }
  if (url.startsWith('https://gmail.googleapis.com/') || url.startsWith('https://graph.microsoft.com/') ||
      url.startsWith('https://login.microsoftonline.com/')) {
    const { pathname, search } = new URL(url);
    return realFetch(process.env.KEYSTONE_TEST_PROVIDER_ORIGIN + pathname + search, options);
  }
  if (url !== 'https://www.googleapis.com/oauth2/v2/userinfo') return realFetch(url, options);
  const { code, email } = profileFor(options.headers.Authorization.replace('Bearer ', ''));
  return Promise.resolve(Response.json({ id: code, email, verified_email: true, name: 'Google Fixture' }));
};
