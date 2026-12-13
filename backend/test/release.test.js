import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { before, after, test } from 'node:test';
import pg from 'pg';
import twilio from 'twilio';

const run = promisify(execFile);
const databaseUrl = process.env.KEYSTONE_TEST_DATABASE_URL;
const dbUrl = databaseUrl && new URL(databaseUrl);
if (!dbUrl || !['postgres:', 'postgresql:'].includes(dbUrl.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(dbUrl.hostname) ||
    dbUrl.pathname !== '/keystone_release_test') {
  throw new Error('Set KEYSTONE_TEST_DATABASE_URL to a local PostgreSQL database named keystone_release_test.');
}

const batch = randomUUID();
const ownerEmail = 'agent-' + batch + '@example.test';
const otherEmail = 'other-' + batch + '@example.test';
const reportEmail = 'report-' + batch + '@example.test';
const googleEmail = 'google-' + batch + '@example.test';
const microsoftEmail = 'microsoft-' + batch + '@example.test';
const outlookEmail = 'outlook-mailbox-' + batch + '@example.test';
const outlookContact = 'outlook-contact-' + batch + '@example.test';
const gmailLeadEmail = 'gmail-buyer-' + batch + '@example.test';
const gmailTopic = 'projects/keystone-fixture/topics/gmail';
const password = 'Fictional-Release-Password-01!';
const contacts = { name: 'Morgan Example', email: 'morgan@example.test', phone: '+12125550105' };
const listing = { addressLine1: '47 Test Maple Avenue', description: 'Fictional townhome with a fenced backyard.',
  price: '845000.50', bedrooms: 3, bathrooms: '2.5', sqft: 1760, status: 'open', source: 'listing' };
const jwtSecret = randomBytes(32).toString('hex');
const resetSecret = randomBytes(32).toString('hex');
const zapierKey = randomBytes(32).toString('hex');
const twilioToken = randomBytes(32).toString('hex');
const publicOrigin = 'https://keystone.example.test';
const inboundNumber = '+12125550199';
const unassignedNumber = '+12125550191';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const telnyxPublicKey = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
const smsSent = [];
const telnyxQuestion = 'Can we tour the property tomorrow?';
const db = new pg.Pool({ connectionString: databaseUrl });
const smsBody = 'Is the backyard fully fenced?';
const googleProfiles = { ['new-' + batch]: googleEmail, ['mail-' + batch]: googleEmail,
  ['existing-' + batch]: otherEmail };
let base;
let app;
let provider;
let providerCalls = 0;
const emailsSent = [];
let serverErrors = '';
let owner;
let other;
let property;
let lead;
let conversationId;
let gmailWatchCalls = 0;
let googleUserId;
let googleCookie;
let graphDeltaRuns = 0;
const graphSends = [];
const microsoftChallenges = new Map();

function gmailFixture(req, request) {
  const url = new URL(req.url, 'http://localhost');
  assert.equal(req.headers.authorization, 'Bearer gmail-access-fixture');
  const path = url.pathname.replace('/gmail/v1/users/me/', '');
  if (path === 'profile') return { emailAddress: googleEmail };
  if (path === 'watch') {
    assert.equal(req.method, 'POST');
    assert.deepEqual(request, { topicName: gmailTopic, labelIds: ['INBOX'] });
    gmailWatchCalls++;
    return { historyId: gmailWatchCalls === 1 ? '101' : '110', expiration: String(Date.now() + 7 * 86400000) };
  }
  if (path === 'history') {
    assert.equal(url.searchParams.get('labelId'), 'INBOX');
    assert.equal(url.searchParams.get('historyTypes'), 'messageAdded');
    const cursor = url.searchParams.get('startHistoryId');
    if (cursor === '105') return { historyId: '105' };
    assert.equal(cursor, '101');
    if (!url.searchParams.has('pageToken')) {
      return { history: [{ messagesAdded: [{ message: { id: 'zillow' } }] }], nextPageToken: 'page-two' };
    }
    assert.equal(url.searchParams.get('pageToken'), 'page-two');
    return {
      history: [{ messagesAdded: ['zillow', 'sent', 'deleted', 'gmail-reply'].map(id => ({ message: { id } })) }],
      historyId: '105',
    };
  }
  if (path === 'messages/send') {
    assert.equal(req.method, 'POST');
    const message = Buffer.from(request.raw, 'base64url').toString();
    assert.ok(message.startsWith('To: gmail-send-' + batch + '@example.test\r\nSubject: Synthetic showing\r\n'));
    assert.ok(message.endsWith('\r\n\r\nThe fictional townhouse is available Saturday.'));
    return { id: 'gmail-outbound-fixture', threadId: 'gmail-outbound-thread-fixture' };
  }
  if (path === 'messages/gmail-outbound-fixture' && url.searchParams.get('format') === 'metadata') {
    return { payload: { headers: [{ name: 'Message-ID', value: '<gmail-sent@example.test>' }] } };
  }
  assert.equal(url.searchParams.get('format'), 'full');
  const id = path.replace('messages/', '');
  assert.ok(['zillow', 'sent', 'deleted', 'gmail-reply'].includes(id), 'Unexpected Gmail API fixture path');
  if (id === 'deleted') return null;
  if (id === 'gmail-reply') return {
    id, threadId: 'gmail-outbound-thread-fixture', labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/plain',
      headers: [{ name: 'From', value: 'gmail-send-' + batch + '@example.test' },
        { name: 'Message-ID', value: '<gmail-reply@example.test>' },
        { name: 'In-Reply-To', value: '<gmail-sent@example.test>' }],
      body: { data: Buffer.from('Saturday works for me.').toString('base64url') },
    },
  };
  const address = id === 'zillow' ? gmailLeadEmail : 'sent-' + gmailLeadEmail;
  const body = 'Name: Casey Fixture\nEmail: ' + address + '\nPhone: (212) 555-0102\nProperty: 314 Test Avenue, Brooklyn, NY 11201';
  return {
    id, threadId: 'thread-' + id, labelIds: [id === 'sent' ? 'SENT' : 'INBOX'],
    payload: {
      mimeType: 'text/plain',
      headers: [{ name: 'From', value: 'leads@zillow.com' }, { name: 'Subject', value: 'New Zillow lead' }],
      body: { data: Buffer.from(body).toString('base64url') },
    },
  };
}

function localEnv(overrides) {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    DOTENV_CONFIG_PATH: 'test/explicit-isolation.env',
    DATABASE_URL: databaseUrl,
    ...overrides,
  };
}

function microsoftFixture(req, body) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.endsWith('/token')) {
    assert.equal(body.get('client_id'), 'test-microsoft-id');
    if (body.get('grant_type') === 'refresh_token') {
      assert.match(body.get('refresh_token'), /^outlook-refresh/);
      return { access_token: 'outlook-mailbox', refresh_token: 'outlook-refresh-rotated' };
    }
    const code = body.get('code');
    assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), microsoftChallenges.get(code));
    if (code === 'outlook-link') return { access_token: 'outlook-mailbox', refresh_token: 'outlook-refresh',
      scope: 'Mail.ReadWrite Mail.Send User.Read' };
    assert.ok(['outlook-identity', 'outlook-return', 'outlook-limited'].includes(code));
    return { access_token: 'outlook-identity', scope: 'User.Read' };
  }
  const mailbox = req.headers.authorization === 'Bearer outlook-mailbox';
  if (url.pathname === '/v1.0/me') {
    return mailbox ? { id: 'outlook-box-' + batch, mail: outlookEmail, displayName: 'Mailbox Fixture' }
      : { id: 'microsoft-id-' + batch, mail: microsoftEmail, displayName: 'Microsoft Fixture' };
  }
  assert.ok(mailbox);
  if (url.pathname === '/v1.0/me/mailFolders/inbox') return { id: 'inbox-fixture' };
  if (url.pathname.endsWith('/delta')) {
    graphDeltaRuns++;
    if (graphDeltaRuns === 1) assert.match(url.searchParams.get('$filter'), /^receivedDateTime ge /);
    else assert.equal(url.searchParams.get('$deltatoken'), 'fixture');
    return {
      '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=fixture',
      value: [{
        id: 'outlook-inbound', conversationId: 'outlook-thread', internetMessageId: '<outlook-inbound@example.test>',
        subject: 'Re: Listing', from: { emailAddress: { address: outlookContact } },
        body: { contentType: 'text', content: 'I can tour tomorrow.' },
        receivedDateTime: new Date().toISOString(),
      }, { id: 'removed-fixture', '@removed': { reason: 'deleted' } }],
    };
  }
  if (url.pathname.endsWith('/send')) {
    graphSends.push(url.pathname);
    return null;
  }
  if (url.pathname.endsWith('/createReply')) {
    assert.equal(url.pathname, '/v1.0/me/messages/outlook-inbound/createReply');
    assert.equal(body.message.body.content, 'Tomorrow works.');
    assert.equal(body.message.toRecipients[0].emailAddress.address, outlookContact);
    return { id: 'reply-draft', conversationId: 'outlook-thread' };
  }
  assert.equal(url.pathname, '/v1.0/me/messages');
  assert.equal(body.toRecipients[0].emailAddress.address, outlookContact);
  return { id: 'first-draft', conversationId: 'outlook-thread', internetMessageId: '<outlook-sent@example.test>' };
}

before(async () => {
  await run(process.execPath, ['db/migrate.js'], { env: localEnv() });
  await run(process.execPath, ['db/migrate.js'], { env: localEnv() });
  provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const request = !raw ? null : req.url.endsWith('/token') ? new URLSearchParams(raw) : JSON.parse(raw);
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/gmail/')) {
      const data = gmailFixture(req, request);
      res.writeHead(data ? 200 : 404);
      res.end(JSON.stringify(data));
      return;
    }
    if (req.url.startsWith('/v1.0/me') || req.url.endsWith('/token')) {
      const data = microsoftFixture(req, request);
      res.writeHead(data ? 200 : 202);
      res.end(data ? JSON.stringify(data) : undefined);
      return;
    }
    if (req.url === '/v2/email_messages') {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers.authorization, 'Bearer telnyx-test-fixture');
      assert.equal(request.from.email, 'keystone@example.test');
      assert.deepEqual(request.tracking_settings, { open_tracking: false, click_tracking: false });
      emailsSent.push(request);
      res.writeHead(202);
      res.end(JSON.stringify({ data: { id: 'email-fixture', status: 'queued' } }));
      return;
    }
    if (req.url === '/v2/messages') {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers.authorization, 'Bearer telnyx-test-fixture');
      smsSent.push(request);
      res.end(JSON.stringify({ data: { id: 'outbound-' + batch + '-' + smsSent.length } }));
      return;
    }
    providerCalls++;
    const reply = { reply: 'Yes, the backyard is fenced.', memoryIds: [], photoIds: [], readyToBook: false };
    assert.equal(req.url, '/v1/chat/completions');
    assert.ok(request.messages.some(message => message.role === 'user'));
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  await startApp();
});

async function startApp(overrides = {}) {
  const providerOrigin = 'http://127.0.0.1:' + provider.address().port;
  base = undefined;
  app = spawn(process.execPath, ['--import', './test/support/provider-mocks.js', 'src/server.js'], {
    env: localEnv({
      NODE_ENV: 'production', PORT: '0', JWT_SECRET: jwtSecret, PASSWORD_RESET_SECRET: resetSecret,
      AUTOMATIC_OUTREACH: 'false',
      FRONTEND_URL: publicOrigin, APP_BASE_URL: publicOrigin, BASE_URL: publicOrigin,
      GOOGLE_CLIENT_ID: 'test-google-id', GOOGLE_CLIENT_SECRET: 'test-google-secret',
      GOOGLE_REDIRECT_URI: publicOrigin + '/auth/google/callback',
      MICROSOFT_CLIENT_ID: 'test-microsoft-id', MICROSOFT_CLIENT_SECRET: 'test-microsoft-secret',
      MICROSOFT_REDIRECT_URI: publicOrigin + '/auth/microsoft/callback',
      GMAIL_TOPIC: gmailTopic, PUB_SUB_AUDIENCE: publicOrigin, SCHEDULER_URL: publicOrigin,
      GOOGLE_PUB_SUB_AUTH_SERVICE_ACCOUNT: 'pubsub@keystone.example.test',
      SCHEDULER_AUTH_SERVICE_ACCOUNT: 'scheduler@keystone.example.test',
      KEYSTONE_TEST_GOOGLE_PROFILES: JSON.stringify(googleProfiles),
      KEYSTONE_TEST_PROVIDER_ORIGIN: providerOrigin,
      ZAPIER_LEAD_OWNER_EMAIL: ownerEmail, ZAPIER_ZILLOW_WEBHOOK_KEY: zapierKey, ZAPIER_STREETEASY_WEBHOOK_KEY: zapierKey,
      OPENAI_API_KEY: 'local-fixture', OPENAI_BASE_URL: providerOrigin + '/v1',
      TELNYX_API_KEY: 'telnyx-test-fixture', TELNYX_FROM_EMAIL: 'keystone@example.test',
      TELNYX_BASE_URL: providerOrigin + '/v2', TELNYX_PHONE_NUMBER: inboundNumber, TELNYX_PUBLIC_KEY: telnyxPublicKey,
      TWILIO_INBOUND_NUMBER: inboundNumber, TWILIO_AUTH_TOKEN: twilioToken,
      ...overrides,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stderr.on('data', chunk => { serverErrors += chunk; });
  const lines = createInterface({ input: app.stdout });
  for await (const line of lines) {
    if (line.startsWith('Server running on port ')) {
      base = 'http://127.0.0.1:' + line.split(' ').at(-1);
      break;
    }
  }
  assert.ok(base, serverErrors);
}

after(async () => {
  if (app && app.exitCode === null) {
    const ended = once(app, 'exit');
    app.kill();
    await ended;
  }
  if (provider) provider.close();
  try {
    if (app) {
      await db.query('DELETE FROM unassigned_sms WHERE contact_number IN ($1, $2)', [unassignedNumber, '+12125550102']);
      await db.query('DELETE FROM users WHERE email = ANY($1)', [[ownerEmail, otherEmail, googleEmail, microsoftEmail, reportEmail]]);
    }
  } finally {
    await db.end();
  }
  assert.equal(serverErrors, '', 'Application wrote unexpected errors to stderr');
});

async function request(path, { method = 'GET', body, cookie, headers = {}, status = 200 } = {}) {
  const response = await fetch(base + path, {
    method, redirect: 'manual',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, status, method + ' ' + path + ': ' + text.slice(0, 200));
  const data = response.headers.get('Content-Type')?.includes('application/json') ? JSON.parse(text) : text;
  return { data, headers: response.headers };
}

function post(path, body, status, cookie, headers) {
  return request(path, { method: 'POST', body, status, cookie, headers });
}

async function signup(email, name) {
  const body = { email, name, password };
  const { data, headers } = await post('/api/auth/signup', body, 201);
  const setCookie = headers.get('Set-Cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.ok(!Object.hasOwn(data.user, 'passwordHash'));
  await post('/api/auth/signup', { ...body, email: email.toUpperCase() }, 409);
  return { cookie: setCookie.split(';')[0], id: data.user.id };
}

test('serves the production app, checks schema readiness, and handles malformed requests', async () => {
  assert.deepEqual((await request('/healthz')).data, { status: 'ok' });
  assert.deepEqual((await request('/readyz')).data, { status: 'ready' });
  const { data, headers } = await request('/leads/123');
  assert.match(data, /<title>Keystone/);
  assert.match(headers.get('Content-Security-Policy'), /script-src 'self'/);
  assert.equal(headers.get('X-Powered-By'), null);
  await request('/assets/missing.js', { status: 404 });
  await request('/api/missing', { status: 404 });
  await post('/api/auth/login', '{"email":', 400);
  await post('/api/auth/login', { filler: 'x'.repeat(105000) }, 413);
  await request('/api/auth/me', { status: 401 });
  assert.deepEqual((await request('/api/auth/session')).data, { user: null });
  await request('/schaduler/gmail-watch-reset/daily', { status: 401 });
  await post('/schaduler/purge/daily', {}, 401);
  await post('/webhook/gmail', {}, 401);
});

test('production rejects a public HTTP origin even when loopback HTTP is enabled', async () => {
  const origin = 'http://keystone.example.test:5000';
  await assert.rejects(run(process.execPath, ['src/server.js'], {
    env: localEnv({
      NODE_ENV: 'production', PORT: '0', JWT_SECRET: jwtSecret, PASSWORD_RESET_SECRET: resetSecret,
      FRONTEND_URL: origin, APP_BASE_URL: origin, ALLOW_LOCAL_HTTP: 'true',
    }),
    timeout: 20000,
  }), error => /must be an HTTPS origin or an explicitly enabled loopback HTTP origin/.test(error.stderr));
});

test('opens email signup, starts a session, and protects browser state changes', async () => {
  owner = await signup(ownerEmail, 'Alex Example');
  other = await signup(otherEmail, 'Riley Example');
  const { data: { user } } = await request('/api/auth/me', { cookie: owner.cookie });
  assert.equal(user.email, ownerEmail);
  assert.equal(user.onboardComplete, false);
  assert.equal(user.emailConfirmed, false);
  await post('/api/auth/logout', {}, 403, owner.cookie, { Origin: 'https://unrelated.example.test' });
  await post('/api/auth/login', { email: {}, password }, 400);
  await post('/api/auth/login', { email: ownerEmail, password: 'Incorrect 01!' }, 401);
  await post('/api/auth/login', { email: ownerEmail.toUpperCase(), password }, 200);
});

test('Google start and callback enforce browser state', async () => {
  const { headers } = await request('/auth/google/signup', { status: 302 });
  const location = new URL(headers.get('Location'));
  const state = location.searchParams.get('state');
  assert.ok(state);
  const cookie = headers.get('Set-Cookie').split(';')[0];
  assert.match(cookie, /^google_oauth_state=/);
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.deepEqual(location.searchParams.get('scope').split(' '), ['openid', 'email', 'profile']);
  await request('/auth/google/callback?code=fixture&state=' + state, { status: 400 });
  const { headers: cancelled } = await request('/auth/google/callback?error=access_denied&state=' + state, { status: 302, cookie });
  assert.equal(cancelled.get('Location'), publicOrigin + '/login?mailbox=cancelled');
});

async function providerCallback(providerName, code, status, sessionCookie, connect = false, callbackCookie = sessionCookie) {
  const authPath = '/auth/' + providerName;
  const { headers } = await request(authPath + (connect ? '/connect' : '/signup'), { status: 302, cookie: sessionCookie });
  const location = new URL(headers.get('Location'));
  const scopes = location.searchParams.get('scope');
  assert.equal(scopes.includes(providerName === 'google' ? '/auth/gmail.send' : '/Mail.Send'), connect);
  if (providerName === 'microsoft') {
    microsoftChallenges.set(code, location.searchParams.get('code_challenge'));
    assert.equal(scopes.includes('offline_access'), connect);
  }
  const state = new URL(headers.get('Location')).searchParams.get('state');
  const stateCookie = headers.get('Set-Cookie').split(';')[0];
  return request(authPath + '/callback?' + new URLSearchParams({ code, state }), {
    status,
    cookie: [callbackCookie, stateCookie].filter(Boolean).join('; '),
  });
}

test('opens Google signup and protects an existing password account', async () => {
  const { headers } = await providerCallback('google', 'new-' + batch, 302);
  assert.equal(headers.get('Location'), publicOrigin + '/google/callback?firstTime=true');
  googleCookie = headers.getSetCookie().find(cookie => cookie.startsWith('token=')).split(';')[0];
  const { data: { user } } = await request('/api/auth/me', { cookie: googleCookie });
  assert.equal(user.email, googleEmail);
  assert.equal(user.emailConfirmed, true);
  googleUserId = user.id;
  await providerCallback('google', 'existing-' + batch, 409);
  assert.equal((await request('/api/onboarding', { cookie: googleCookie })).data.gmailConnected, false);
  await request('/auth/google/connect', { status: 401 });
  await providerCallback('google', 'mail-' + batch, 401, googleCookie, true, owner.cookie);
  const connected = await providerCallback('google', 'mail-' + batch, 302, googleCookie, true);
  assert.equal(connected.headers.get('location'), publicOrigin + '/onboard?mailbox=connected');
  assert.equal((await request('/api/onboarding', { cookie: googleCookie })).data.gmailConnected, true);
});

test('sends and records a synthetic outbound email through the Gmail provider fixture', async () => {
  const recipient = (await post('/api/leads', {
    name: 'Taylor Fixture', email: 'gmail-send-' + batch + '@example.test',
  }, 201, googleCookie)).data;
  const outbound = {
    leadId: recipient.id, channel: 'email', subject: 'Synthetic showing',
    content: 'The fictional townhouse is available Saturday.',
  };
  await post('/api/messages', { ...outbound, subject: 'Synthetic\r\nBcc: invalid@example.test' }, 400, googleCookie);
  await post('/api/messages', outbound, 404, owner.cookie);
  await post('/api/messages', outbound, 201, googleCookie);
  const { data } = await request('/api/messages', { cookie: googleCookie });
  assert.ok(data.some(message => message.direction === 'outbound' &&
    message.leadId === String(recipient.id) && message.body === outbound.content));
});

test('processes authenticated Gmail history, skips sent and deleted messages, and renews its watch', async () => {
  const state = async () => (await db.query(
    'SELECT last_history_id, gmail_watch_expiration FROM oauth_accounts WHERE user_id = $1', [googleUserId],
  )).rows[0];
  const notify = emailAddress => ({ message: { data: Buffer.from(JSON.stringify({ emailAddress, historyId: '105' })).toString('base64') } });
  const pubsub = { Authorization: 'Bearer pubsub-fixture' };
  const scheduler = { Authorization: 'Bearer scheduler-fixture' };
  assert.equal((await state()).last_history_id, '101');
  assert.equal(gmailWatchCalls, 1);
  await post('/webhook/gmail', notify(googleEmail), 401, undefined, scheduler);
  await post('/webhook/gmail', {}, 400, undefined, pubsub);
  await post('/webhook/gmail', notify('missing@example.test'), 200, undefined, pubsub);
  const leadEmails = async () => (await db.query('SELECT email FROM leads WHERE user_id = $1 ORDER BY id', [googleUserId])).rows;
  const existing = await leadEmails();
  await post('/webhook/gmail', notify(googleEmail), 200, undefined, pubsub);
  await post('/webhook/gmail', notify(googleEmail), 200, undefined, pubsub);
  assert.deepEqual(await leadEmails(), [...existing, { email: gmailLeadEmail }]);
  assert.equal((await state()).last_history_id, '105');
  const { data: mailboxMessages } = await request('/api/messages', { cookie: googleCookie });
  const outgoing = mailboxMessages.find(row => row.body === 'The fictional townhouse is available Saturday.');
  const reply = mailboxMessages.find(row => row.body === 'Saturday works for me.');
  assert.equal(reply.conversationId, outgoing.conversationId);

  const watchPath = '/schaduler/gmail-watch-reset/daily';
  await request(watchPath, { headers: pubsub, status: 401 });
  assert.deepEqual((await request(watchPath, { headers: scheduler })).data, { success: 0, failed: 0 });
  await db.query('UPDATE oauth_accounts SET gmail_watch_expiration = now() WHERE user_id = $1', [googleUserId]);
  assert.deepEqual((await request(watchPath, { headers: scheduler })).data, { success: 1, failed: 0 });
  const renewed = await state();
  assert.equal(renewed.last_history_id, '105', 'Renewing a watch must preserve the ingestion cursor');
  assert.ok(renewed.gmail_watch_expiration > new Date());
  assert.equal(gmailWatchCalls, 2);
  assert.deepEqual((await request('/schaduler/unreply/daily', { headers: scheduler })).data,
    { success: 0, failed: 0, cold: 0 });
});

test('separates Microsoft sign-in from Outlook consent and syncs and replies through Graph', async () => {
  const signedIn = await providerCallback('microsoft', 'outlook-identity', 302);
  const cookie = signedIn.headers.getSetCookie().find(value => value.startsWith('token=')).split(';')[0];
  const initial = (await request('/api/auth/me', { cookie })).data.user;
  assert.equal(initial.email, microsoftEmail);
  assert.equal((await request('/api/onboarding', { cookie })).data.outlookConnected, false);
  await request('/auth/microsoft/connect', { status: 401 });
  const insufficient = await providerCallback('microsoft', 'outlook-limited', 302, cookie, true);
  assert.equal(insufficient.headers.get('location'), publicOrigin + '/onboard?mailbox=permissions');
  const connected = await providerCallback('microsoft', 'outlook-link', 302, cookie, true);
  assert.equal(connected.headers.get('location'), publicOrigin + '/onboard?mailbox=connected');
  const account = (await db.query('SELECT mailbox_email FROM oauth_accounts WHERE user_id = $1', [initial.id])).rows[0];
  assert.equal(account.mailbox_email, outlookEmail);
  const conflict = await providerCallback('microsoft', 'outlook-link', 302, owner.cookie, true);
  assert.equal(conflict.headers.get('location'), publicOrigin + '/onboard?mailbox=conflict');
  const returning = await providerCallback('microsoft', 'outlook-return', 302);
  const session = returning.headers.getSetCookie().find(value => value.startsWith('token=')).split(';')[0];
  assert.equal((await request('/api/auth/me', { cookie: session })).data.user.id, initial.id);
  assert.equal((await request('/api/onboarding', { cookie: session })).data.outlookConnected, true);

  const lead = (await post('/api/leads', { name: 'Outlook Fixture Contact', email: outlookContact }, 201, session)).data;
  await post('/api/messages', { leadId: lead.id, channel: 'email', subject: 'Listing', content: 'Available tomorrow?' }, 201, session);
  const sync = '/schaduler/outlook/sync';
  await request(sync, { status: 401 });
  const scheduler = { Authorization: 'Bearer scheduler-fixture' };
  for (let i = 0; i < 2; i++) assert.deepEqual((await request(sync, { headers: scheduler })).data, { synced: 1, failed: 0 });
  const inbox = (await request('/api/messages', { cookie: session })).data;
  assert.equal(inbox.length, 2);
  assert.equal(inbox[0].conversationId, inbox[1].conversationId);
  assert.ok(inbox.some(row => row.body === 'I can tour tomorrow.'));
  const message = { conversationId: inbox[0].conversationId, channel: 'email', subject: 'Re: Listing', content: 'Tomorrow works.' };
  await post('/api/messages', message, 404, owner.cookie);
  await post('/api/messages', message, 201, session);
  assert.deepEqual(graphSends, ['/v1.0/me/messages/first-draft/send', '/v1.0/me/messages/reply-draft/send']);
  const persisted = (await db.query('SELECT refresh_token, last_delta_link FROM oauth_accounts WHERE user_id = $1', [initial.id])).rows[0];
  assert.equal(persisted.refresh_token, 'outlook-refresh-rotated');
  assert.match(persisted.last_delta_link, /deltatoken=fixture$/);
});

test('validates and persists onboarding and preferences', async () => {
  const onboarding = { completed: true, brokerage: 'Maple Realty', primaryMarket: 'Brooklyn',
    leadsPerMonth: '25_50', leadSources: ['zillow', 'referral'], contactMethod: 'sms',
    teamSize: 'just_me', biggestChallenge: 'following_up' };
  await post('/api/onboarding', { ...onboarding, brokerage: [] }, 400, owner.cookie);
  await post('/api/onboarding', onboarding, 200, owner.cookie);
  await post('/api/onboarding', { ...onboarding, brokerage: 'Maple & Birch Realty' }, 200, owner.cookie);
  assert.equal((await request('/api/auth/me', { cookie: owner.cookie })).data.user.onboardComplete, true);
  assert.equal((await request('/api/onboarding', { cookie: owner.cookie })).data.gmailConnected, false);
  await post('/api/settings/preferences', { newLeadNotify: 'invalid' }, 400, owner.cookie);
  await post('/api/settings/preferences', { newLeadNotify: 'both' }, 200, owner.cookie);
  assert.equal((await request('/api/auth/me', { cookie: owner.cookie })).data.user.newLeadNotify, 'both');
});

test('creates properties, leads and notes, with tenant boundaries and input validation', async () => {
  await post('/api/properties', { ...listing, price: '10000000000' }, 400, owner.cookie);
  await post('/api/properties', { ...listing, addressLine1: 42 }, 400, owner.cookie);
  property = (await post('/api/properties', listing, 201, owner.cookie)).data;
  const propertyPath = '/api/properties/' + property.id;
  await request(propertyPath, { method: 'PATCH', body: { source: 'unknown' }, cookie: owner.cookie, status: 400 });
  await request(propertyPath, { method: 'PATCH', body: { source: 'listing', status: 'archived' }, cookie: owner.cookie });
  await request(propertyPath, { method: 'PATCH', body: { status: 'open' }, cookie: other.cookie, status: 404 });
  await request(propertyPath, { method: 'PATCH', body: { status: 'open' }, cookie: owner.cookie });
  assert.deepEqual((await request('/api/properties', { cookie: other.cookie })).data, []);
  await post('/api/leads', { ...contacts, propertyId: property.id }, 400, other.cookie);
  lead = (await post('/api/leads', { ...contacts, propertyId: property.id, notes: 'Buyers have pre-approval.' }, 201, owner.cookie)).data;
  await request('/api/leads/NaN', { cookie: owner.cookie, status: 400 });
  await request('/api/leads/' + lead.id, { cookie: other.cookie, status: 404 });
  await post('/api/notes', { leadId: lead.id, content: 'Private test note' }, 404, other.cookie);
  await post('/api/notes', { leadId: lead.id, content: '  Wants a Saturday viewing.  ' }, 201, owner.cookie);
  assert.deepEqual((await request('/api/leads/' + lead.id, { cookie: owner.cookie })).data.notes.map(note => note.note).sort(),
    ['Buyers have pre-approval.', 'Wants a Saturday viewing.']);
  assert.ok(JSON.stringify((await request('/api/dashboard', { cookie: owner.cookie })).data).includes(contacts.name));
});

test('imports concurrent deliveries, supports review and keeps one set of notes', async () => {
  const body = { deliveryId: batch, name: 'Zillow Fixture', email: 'zillow@example.test',
    address: listing.addressLine1, message: 'Can we visit Saturday?' };
  await post('/webhook/zapier/zillow', body, 401);
  await post('/webhook/zapier/zillow', body, 503, undefined, { 'X-Keystone-Key': zapierKey });
  await db.query('UPDATE users SET email_confirmed = true WHERE id = $1', [owner.id]);
  assert.equal((await request('/api/auth/me', { cookie: owner.cookie })).data.user.emailConfirmed, true);
  const send = () => fetch(base + '/webhook/zapier/zillow', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Keystone-Key': zapierKey },
    body: JSON.stringify(body),
  });
  const results = await Promise.all(Array.from({ length: 12 }, send));
  assert.deepEqual(results.map(result => result.status).sort(), [...Array(11).fill(200), 201]);
  const { leadId } = await results.find(result => result.status === 201).json();
  const { data } = await request('/api/leads/' + leadId, { cookie: owner.cookie });
  assert.equal(data.propertyId, property.id);
  assert.equal(data.status, 'unverified');
  assert.equal(data.aiEnabled, false);
  assert.equal(data.notes.length, 1);
  await post('/api/leads/verify/' + leadId, { verify: true }, 404, other.cookie);
  await post('/api/leads/verify/' + leadId, { verify: true }, 200, owner.cookie);
  const streetEasy = await post('/webhook/zapier/streeteasy', { ...body, name: 'StreetEasy Fixture' }, 201, undefined, { 'X-Keystone-Key': zapierKey });
  await post('/api/leads/verify/' + streetEasy.data.leadId, { verify: false }, 200, owner.cookie);
  await request('/api/leads/' + streetEasy.data.leadId, { cookie: owner.cookie, status: 404 });
});

test('learns after three distinct account-scoped rejections and honors an approval', async () => {
  const pattern = 'review-pattern-' + batch;
  const learned = async userId => {
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', `
      import { rejectedEmailPatterns } from './src/lead-detection/review-feedback.js';
      import { pool } from './db/index.js';
      console.log((await rejectedEmailPatterns(${userId})).has(${JSON.stringify(pattern)}));
      await pool.end();
    `], { env: localEnv() });
    return stdout.trim().split(/\r?\n/).at(-1) === 'true';
  };
  const review = async (messageKey, verify) => {
    const { rows: [row] } = await db.query(
      "INSERT INTO leads (user_id, name, source, status, detection) VALUES ($1, 'Synthetic email review', 'email', 'unverified', $2) RETURNING id",
      [owner.id, { reviewFingerprint: { pattern, messageKey } }],
    );
    await post('/api/leads/verify/' + row.id, { verify }, 404, other.cookie);
    await post('/api/leads/verify/' + row.id, { verify }, 200, owner.cookie);
  };
  await review('one', false);
  await review('two', false);
  await review('two', false);
  assert.equal(await learned(owner.id), false);
  await review('three', false);
  assert.equal(await learned(owner.id), true);
  assert.equal(await learned(other.id), false);
  await review('four', true);
  assert.equal(await learned(owner.id), false);
});

function sendTelnyxWebhook({
  id = randomUUID(), eventType = 'message.received', text = telnyxQuestion, from = contacts.phone,
  to = inboundNumber, signed = true, status = 204, timestamp = Math.floor(Date.now() / 1000),
} = {}) {
  const body = JSON.stringify({ data: { event_type: eventType, payload: {
    id, text, from: { phone_number: from }, to: [{ phone_number: to }],
  } } }, null, 2);
  const signature = sign(null, Buffer.from(timestamp + '|' + body), privateKey).toString('base64');
  return post('/webhook/telnyx/sms', body, status, undefined, {
    'telnyx-timestamp': String(timestamp),
    ...(signed ? { 'telnyx-signature-ed25519': signature } : {}),
  });
}

test('accepts signed Telnyx SMS once and ignores events outside the configured number and lead owner', async () => {
  const id = randomUUID();
  await sendTelnyxWebhook({ signed: false, status: 403 });
  await sendTelnyxWebhook({ timestamp: Math.floor(Date.now() / 1000) - 600, status: 403 });
  await sendTelnyxWebhook({ to: '+12125550100' });
  await sendTelnyxWebhook({ from: '+12125550102' });
  await sendTelnyxWebhook({ eventType: 'message.finalized' });
  await Promise.all([sendTelnyxWebhook({ id }), sendTelnyxWebhook({ id }), sendTelnyxWebhook({ id })]);

  const { data } = await request('/api/messages', { cookie: owner.cookie });
  assert.equal(data.length, 1);
  assert.equal(data[0].body, telnyxQuestion);
  assert.deepEqual((await request('/api/messages', { cookie: other.cookie })).data, []);
  assert.equal(smsSent.length, 0);
});

test('keeps Twilio inbound compatible, sends manually through Telnyx, and honors SMS opt-outs', async () => {
  const fields = { From: contacts.phone, To: inboundNumber, Body: smsBody, MessageSid: 'SM' + batch.replaceAll('-', '') };
  const signed = data => twilio.getExpectedTwilioSignature(twilioToken, publicOrigin + '/webhook/sms', data);
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': signed(fields) };
  const send = () => post('/webhook/sms', new URLSearchParams(fields).toString(), 200, undefined, headers);
  await Promise.all([send(), send(), send(), send()]);
  const { data: messages } = await request('/api/messages', { cookie: owner.cookie });
  assert.equal(messages.filter(message => message.body === smsBody).length, 1);
  conversationId = messages.find(message => message.body === smsBody).conversationId;
  assert.deepEqual((await request('/api/messages', { cookie: other.cookie })).data, []);
  assert.equal(providerCalls, 0);
  await post('/api/leads/' + lead.id + '/generate-draft', {}, 404, other.cookie);
  const { data: draft } = await post('/api/leads/' + lead.id + '/generate-draft', {}, 200, owner.cookie);
  assert.equal(draft.body, 'Yes, the backyard is fenced.');
  assert.equal(providerCalls, 1);
  await post('/api/messages', { leadId: lead.id, content: draft.body, channel: 'sms' }, 404, other.cookie);
  await post('/api/messages', { leadId: lead.id, content: draft.body, channel: 'sms' }, 201, owner.cookie);
  assert.deepEqual(smsSent, [{ from: inboundNumber, to: contacts.phone, text: draft.body }]);
  await post('/api/messages', { leadId: lead.id, content: draft.body, channel: 'email' }, 400, owner.cookie);
  assert.equal((await request('/api/messages', { cookie: owner.cookie })).data.length, 3);
  await sendTelnyxWebhook({ text: 'STOP' });
  await post('/api/messages', { leadId: lead.id, content: draft.body, channel: 'sms' }, 409, owner.cookie);
  assert.equal(smsSent.length, 1);
  await post('/api/messages/convert', { conversationId }, 404, other.cookie);
  await post('/api/messages/convert', { conversationId }, 200, owner.cookie);
  await post('/api/leads/' + lead.id + '/generate-draft', {}, 409, owner.cookie);
});

test('can draft in the public demo through the provider stub', async () => {
  await post('/api/demo/reply', { scene: 'question', message: '' }, 400);
  const { data } = await post('/api/demo/reply', { scene: 'question', message: smsBody }, 200);
  assert.equal(data.reply, 'Yes, the backyard is fenced.');
  assert.equal(providerCalls, 2);
});

test('keeps older leads visible and preserves a lead when its listing is purged', async () => {
  await db.query("UPDATE leads SET created_at = now() - interval '90 days' WHERE id = $1", [lead.id]);
  const dashboard = (await request('/api/dashboard?since=1d', { cookie: owner.cookie })).data;
  assert.ok(dashboard.leads.some(record => record.id === lead.id && record.propertyId === property.id));

  const listingPath = '/api/properties/' + property.id;
  const scheduled = await request(listingPath, {
    method: 'PATCH', body: { status: 'pending_deletion' }, cookie: owner.cookie,
  });
  assert.ok(Date.parse(scheduled.data.deletionDate) > Date.now());
  assert.equal((await request('/api/properties', { cookie: owner.cookie })).data.length, 0);
  const restored = await request(listingPath, { method: 'PATCH', body: { status: 'open' }, cookie: owner.cookie });
  assert.equal(restored.data.deletionDate, null);
  const purgePath = '/schaduler/purge/daily';
  const scheduler = { Authorization: 'Bearer scheduler-fixture' };
  await post(purgePath, {}, 401);
  await request(listingPath, { method: 'PATCH', body: { status: 'pending_deletion' }, cookie: owner.cookie });
  assert.deepEqual((await post(purgePath, {}, 200, undefined, scheduler)).data, { leads: 0, properties: 0 });
  await db.query('UPDATE properties SET deletion_date = now() WHERE id = $1', [property.id]);
  assert.deepEqual((await post(purgePath, {}, 200, undefined, scheduler)).data, { leads: 0, properties: 1 });
  assert.equal((await request('/api/leads/' + lead.id, { cookie: owner.cookie })).data.propertyId, null);
});

test('sends password emails through Telnyx and consumes reset links once', async () => {
  const first = emailsSent.length;
  await post('/api/auth/change-password', { email: 'unknown@example.test' }, 200);
  assert.equal(emailsSent.length, first);
  await post('/api/auth/change-password', { email: otherEmail }, 200);
  assert.equal(emailsSent.length, first + 1);
  const resetEmail = emailsSent[first];
  assert.deepEqual(resetEmail.to, [otherEmail]);
  assert.equal(resetEmail.subject, 'Reset your Keystone CRM password');
  const resetUrl = new URL(resetEmail.text_body.match(/https:\/\/\S+/)[0]);
  assert.equal(resetUrl.origin, publicOrigin);
  assert.equal(resetUrl.pathname, '/change-password');
  const token = resetUrl.searchParams.get('token');
  assert.ok(token);
  assert.ok(resetEmail.html_body.includes(token));
  const newPassword = 'Fictional-New-Password-02!';
  const reset = () => fetch(base + '/api/auth/change-password/confirm', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, newPassword }),
  });
  assert.deepEqual((await Promise.all([reset(), reset()])).map(response => response.status).sort(), [200, 400]);
  assert.equal(emailsSent.length, first + 2);
  assert.deepEqual(emailsSent.at(-1).to, [otherEmail]);
  assert.equal(emailsSent.at(-1).subject, 'Your Keystone CRM password has changed');
  await request('/api/auth/me', { cookie: other.cookie, status: 401 });
  await post('/api/auth/login', { email: otherEmail, password }, 401);
  await post('/api/auth/login', { email: otherEmail, password: newPassword }, 200);
  const logout = await post('/api/auth/logout', {}, 200, owner.cookie);
  assert.match(logout.headers.get('Set-Cookie'), /token=;.*Expires=/i);
});

test('verifies notification destinations and delivers one report via each selected channel', async () => {
  const { cookie, id } = await signup(reportEmail, 'Notification Fixture');
  const verification = emailsSent.at(-1);
  assert.equal(verification.subject, 'Verify your Keystone email');
  assert.deepEqual(verification.to, [reportEmail]);
  const link = new URL(verification.text_body.match(/https:\/\/\S+/)[0]);
  assert.equal(link.pathname, '/confirm-email');
  const confirmation = { token: link.searchParams.get('token') };
  await post('/api/settings/notification-phone', { phone: '+12125550189' }, 403, cookie);
  await post('/api/auth/email/confirm', confirmation, 200);
  await post('/api/auth/email/confirm', confirmation, 400);
  await post('/api/settings/notification-phone', { phone: '+12125550189' }, 200, cookie);
  await post('/api/settings/notification-phone', { phone: '+12125550188' }, 429, cookie);
  const code = smsSent.at(-1).text.match(/\b\d{6}\b/)[0];
  await post('/api/settings/notification-phone/confirm', { code: '000000' }, 400, cookie);
  await post('/api/settings/notification-phone/confirm', { code }, 200, cookie);
  await post('/api/settings/notification-phone/confirm', { code }, 400, cookie);
  await post('/api/settings/preferences', { newLeadNotify: 'both', newMessageReplyNotify: 'off' }, 200, cookie);
  await db.query("INSERT INTO leads (user_id, name, source, created_at) VALUES ($1, 'Report fixture', 'referral', now() - interval '1 day')", [id]);
  const path = '/schaduler/reports/daily';
  await post(path, {}, 401);
  const scheduler = { Authorization: 'Bearer scheduler-fixture' };
  assert.deepEqual((await post(path, {}, 200, undefined, scheduler)).data, { sent: 2, failed: 0 });
  assert.deepEqual((await post(path, {}, 200, undefined, scheduler)).data, { sent: 0, failed: 0 });
  assert.deepEqual(emailsSent.at(-1).to, [reportEmail]);
  assert.equal(smsSent.at(-1).to, '+12125550189');
});

test('applies a bounded limit to repeated failed logins', async () => {
  await delay(250);
  const statuses = [];
  for (let index = 0; index < 22; index++) {
    const response = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":null}',
    });
    statuses.push(response.status);
  }
  assert.ok(statuses.includes(400));
  assert.equal(statuses.at(-1), 429);
});

test('routes the shared number to private inboxes for distinct contacts', async () => {
  const priorSends = smsSent.length;
  const outboundPhone = '+12125550193';
  const inboundPhone = '+12125550194';
  const outboundLead = (await post('/api/leads', { name: 'First contact', phone: outboundPhone }, 201, owner.cookie)).data;
  const inboundLead = (await post('/api/leads', { name: 'Second contact', phone: '(212) 555-0194' }, 201, googleCookie)).data;

  await post('/api/messages', { leadId: outboundLead.id, content: 'Hello from the first account.', channel: 'sms' }, 201, owner.cookie);
  assert.deepEqual(smsSent.at(-1), { from: inboundNumber, to: outboundPhone, text: 'Hello from the first account.' });
  const inbox = async (cookie, leadId) => (await request('/api/messages', { cookie })).data
    .filter(row => row.channel === 'sms' && row.leadId === String(leadId));
  const [first] = await inbox(owner.cookie, outboundLead.id);
  const replyId = randomUUID();
  await Promise.all([sendTelnyxWebhook({ from: outboundPhone, id: replyId }), sendTelnyxWebhook({ from: outboundPhone, id: replyId })]);
  const firstInbox = await inbox(owner.cookie, outboundLead.id);
  assert.equal(firstInbox.length, 2);
  assert.ok(firstInbox.every(message => message.conversationId === first.conversationId));

  await sendTelnyxWebhook({ from: inboundPhone, text: 'This is a first-time incoming text.' });
  const [second] = await inbox(googleCookie, inboundLead.id);
  assert.equal(second.body, 'This is a first-time incoming text.');
  assert.deepEqual(await inbox(googleCookie, outboundLead.id), []);
  assert.deepEqual(await inbox(owner.cookie, inboundLead.id), []);
  await post('/api/messages', { conversationId: first.conversationId, channel: 'sms', content: 'Cross-account attempt' }, 404, googleCookie);
  await post('/api/messages', { conversationId: second.conversationId, channel: 'sms', content: 'Cross-account attempt' }, 404, owner.cookie);
  await post('/api/messages', { conversationId: second.conversationId, channel: 'sms', content: 'Valid reply' }, 201, googleCookie);
  assert.deepEqual(smsSent.at(-1), { from: inboundNumber, to: inboundPhone, text: 'Valid reply' });

  const unknownId = randomUUID();
  await Promise.all([sendTelnyxWebhook({ from: unassignedNumber, id: unknownId, text: 'STOP' }),
    sendTelnyxWebhook({ from: unassignedNumber, id: unknownId, text: 'STOP' })]);
  const { rows: unknown } = await db.query('SELECT telnyx_number, contact_number, opted_out FROM unassigned_sms WHERE external_message_id = $1', [unknownId]);
  assert.deepEqual(unknown, [{ telnyx_number: inboundNumber, contact_number: unassignedNumber, opted_out: true }]);
  const laterContact = (await post('/api/leads', { name: 'Saved later', phone: unassignedNumber }, 201, googleCookie)).data;
  await sendTelnyxWebhook({ from: unassignedNumber, id: unknownId, text: 'STOP' });
  assert.deepEqual(await inbox(googleCookie, laterContact.id), []);
  await post('/api/messages', { leadId: laterContact.id, channel: 'sms', content: 'Blocked by prior opt-out' }, 409, googleCookie);

  await sendTelnyxWebhook({ from: inboundPhone, text: 'STOP' });
  await post('/api/messages', { conversationId: second.conversationId, channel: 'sms', content: 'Blocked reply' }, 409, googleCookie);
  assert.equal(smsSent.length, priorSends + 2);
  const { rows: routing } = await db.query(
    'SELECT sms_user_id, sms_telnyx_number, sms_contact_number FROM conversations WHERE id = $1', [second.conversationId],
  );
  assert.deepEqual(routing, [{ sms_user_id: googleUserId, sms_telnyx_number: inboundNumber, sms_contact_number: inboundPhone }]);
});
