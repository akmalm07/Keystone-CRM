import { OAuth2Client } from 'google-auth-library';

const profiles = JSON.parse(process.env.KEYSTONE_TEST_GOOGLE_PROFILES);
const profileFor = code => {
  if (!Object.hasOwn(profiles, code)) throw new Error('Unknown Google test profile');
  return { code, email: profiles[code] };
};

OAuth2Client.prototype.getToken = async code => {
  profileFor(code);
  return { tokens: { access_token: code, id_token: code, refresh_token: 'test-refresh-token' } };
};

OAuth2Client.prototype.verifyIdToken = async ({ idToken }) => {
  const { code, email } = profileFor(idToken);
  return { getPayload: () => ({ sub: code, email, email_verified: true, hd: 'example.test' }) };
};

const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  if (url === 'https://api.telnyx.com/v2/email_messages') {
    return realFetch(process.env.KEYSTONE_TEST_PROVIDER_ORIGIN + '/v2/email_messages', options);
  }
  if (url !== 'https://www.googleapis.com/oauth2/v2/userinfo') return realFetch(url, options);
  const { code, email } = profileFor(options.headers.Authorization.replace('Bearer ', ''));
  return Promise.resolve(Response.json({ id: code, email, verified_email: true, name: 'Google Fixture' }));
};
