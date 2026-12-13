import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

/*
|--------------------------------------------------------------------------
| Module mocks — set up before importing the modules under test.
|
| The OpenAI client is replaced by a stub whose answer each test controls,
| and the database by an in-memory stub that serves lead and conversation
| rows, so detection, dedup and outreach run without a network or database.
|--------------------------------------------------------------------------
*/

process.env.OPENAI_API_KEY = 'test-key';
process.env.DOTENV_CONFIG_PATH = 'test/nonexistent.env';

const aiRequests = [];
let aiResponder = null;

mock.module('openai', {
  defaultExport: class {
    chat = {
      completions: {
        create: async (body) => {
          aiRequests.push(body);
          if (!aiResponder) throw new Error('Unexpected AI call');
          const answer = await aiResponder(body);
          return { choices: [{ message: { content: typeof answer === 'string' ? answer : JSON.stringify(answer) } }] };
        },
      },
    };
  },
});

const table = (name, columns) => Object.fromEntries([['__name', name], ...columns.map((c) => [c, `${name}.${c}`])]);
const schema = {
  properties: table('properties', ['userId', 'status']),
  leads: table('leads', ['id', 'userId']),
  conversations: table('conversations', ['leadId']),
  leadTasks: table('leadTasks', ['leadId']),
  userOnboarding: table('userOnboarding', ['userId']),
};

const store = { leads: [], conversations: [], onboarding: [] };
const writes = { updates: [], inserts: [] };

function rowsFor(tableRef, condition) {
  if (tableRef === schema.leads) return store.leads;
  if (tableRef === schema.userOnboarding) return store.onboarding;
  if (tableRef === schema.conversations) {
    return store.conversations.filter((c) => condition?.col !== 'conversations.leadId' || c.leadId === condition.val);
  }
  return [];
}

const db = {
  select: () => ({
    from: (tableRef) => ({
      where: (condition) => {
        const rows = rowsFor(tableRef, condition);
        return { then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject), limit: async () => rows.slice(0, 1) };
      },
    }),
  }),
  insert: (tableRef) => ({
    values: (values) => {
      writes.inserts.push({ table: tableRef.__name, values });
      return { returning: async () => [values], then: (resolve) => resolve(undefined) };
    },
  }),
  update: (tableRef) => ({
    set: (values) => ({
      where: async (condition) => { writes.updates.push({ table: tableRef.__name, values, condition }); },
    }),
  }),
};

mock.module('../db/index.js', { namedExports: { db } });
mock.module('../db/schema.js', { namedExports: schema });
mock.module('drizzle-orm', {
  namedExports: {
    eq: (col, val) => ({ col, val }),
    and: (...conditions) => ({ and: conditions }),
  },
});
mock.module('../src/phone.js', { namedExports: { smsConfigured: true } });

const sent = { sms: [], email: [] };
mock.module('../src/sms-helpers.js', {
  namedExports: {
    findOrCreateSmsConversation: async (lead, phone) => ({ id: 1, leadId: lead.id, phone }),
    sendConversationSms: async (conversation, userId, body) => { sent.sms.push({ conversation, body }); return { status: 201 }; },
    generateSmsReply: async () => ({ reply: 'Hi from the agent' }),
  },
});
mock.module('../src/email-helpers.js', {
  namedExports: {
    findOrCreateEmailConversation: async (leadId) => ({ id: 2, leadId }),
    saveEmailMessage: async () => {},
    sendAndSaveEmail: async (token, from, to, subject, body) => { sent.email.push({ to, subject, body }); },
    generateEmailReply: async () => ({ subject: 'Hello', body: 'Hi from the agent' }),
  },
});

const { checkEmails, checkDuplicates, sendInitialMessages, MAX_AI_CALLS_PER_BATCH } =
  await import('../src/pubsub-webhook-helpers.js');
const { triageEmail, unwrapForward } = await import('../src/lead-detection/triage.js');
const { detectEmailSource } = await import('../src/lead-detection/source-detector.js');
const { validateAiClassification } = await import('../src/lead-detection/ai-classifier.js');
const { detectContactPreference, mergeContactPreference } = await import('../src/lead-detection/contact-preference.js');

/*
|--------------------------------------------------------------------------
| Helpers
|--------------------------------------------------------------------------
*/

const AGENT = 'agent@keystone-realty.test';

let counter = 0;
function message({ from, subject = '', body, headers = [] }) {
  counter++;
  return {
    id: `msg-${counter}`,
    payload: {
      headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }, ...headers],
      bodyText: body,
    },
  };
}

function aiAnswer(overrides = {}) {
  return {
    is_lead: true,
    confidence: 0.9,
    source: 'direct',
    name: null,
    email: null,
    phone: null,
    property_reference: null,
    intent: 'buy',
    referred_by: null,
    contact_preference: null,
    avoid_channels: [],
    do_not_contact: false,
    reasons: ['asks about a listing'],
    ...overrides,
  };
}

// checkEmails() logs and swallows per-email exceptions; a test must not pass
// because an email crashed the pipeline and produced no result.
const pipelineErrors = [];
const realConsoleError = console.error;
console.error = (...args) => {
  if (String(args[0]).includes('Unexpected error')) pipelineErrors.push(args);
  realConsoleError(...args);
};
afterEach(() => {
  assert.deepEqual(pipelineErrors.splice(0), [], 'the detection pipeline threw');
});

beforeEach(() => {
  aiRequests.length = 0;
  aiResponder = null;
  store.leads = [];
  store.conversations = [];
  store.onboarding = [];
  writes.updates.length = 0;
  writes.inserts.length = 0;
  sent.sms.length = 0;
  sent.email.length = 0;
});

/*
|--------------------------------------------------------------------------
| False positives: mail that must not become a lead
|--------------------------------------------------------------------------
*/

describe('checkEmails — rejects mail that is not a lead', () => {
  it('drops a Medium-style digest and a Shein promotion even without mailing-list headers', async () => {
    const results = await checkEmails([
      message({ from: 'Medium <digest@medium.com>', subject: 'Stories for this week',
        body: "Today's highlights: learn how to buy a home. Switch to the Weekly Digest. Unsubscribe here." }),
      message({ from: 'Deals <promo@shein.com>', subject: 'Your exclusive offer',
        body: 'Shop now. Please get in touch with our team for sale details. Unsubscribe.' }),
    ], { agentEmails: [AGENT] });
    assert.deepEqual(results, []);
    assert.equal(aiRequests.length, 0);
  });

  it('suppresses only a matching unverified message when the account has learned its pattern', async () => {
    const incoming = message({
      from: 'Lena Fox <lena@fastloans.test>', subject: 'Partnership idea 12',
      body: 'Hi! We help agents close faster. Please reach out if you want to chat. Cell: 646-555-0177',
    });
    const options = { agentEmails: [AGENT], useAi: false };
    const [review] = await checkEmails([incoming], options);
    assert.equal(review.askClient, true);
    const rejectedPatterns = new Set([review.detection.reviewFingerprint.pattern]);
    const match = message({
      from: 'Lena Fox <lena@fastloans.test>', subject: 'Partnership idea 13',
      body: 'Hi! We help agents close faster. Please reach out if you want to chat. Cell: 646-555-0177',
    });
    assert.deepEqual(await checkEmails([match], { ...options, rejectedPatterns }), []);
    assert.equal((await checkEmails([match], options)).length, 1);
  });

  it('drops a newsletter with mailing-list headers, without asking the AI', async () => {
    const results = await checkEmails([message({
      from: 'Brokerage Weekly <news@brokerweekly.test>',
      subject: 'This week in real estate',
      headers: [{ name: 'List-Unsubscribe', value: '<mailto:unsub@brokerweekly.test>' }],
      body: 'Market update: inventory is up. Please contact us to advertise. Call 212-555-0100. Unsubscribe here.',
    })], { agentEmails: [AGENT] });
    assert.deepEqual(results, []);
    assert.equal(aiRequests.length, 0);
  });

  it('drops a Zillow market report that carries no lead details', async () => {
    const results = await checkEmails([message({
      from: 'Zillow <no-reply@mail.zillow.com>',
      subject: 'Your weekly market report',
      body: 'Homes in your area sold for 3% more. View in browser. Unsubscribe. Questions? support@zillowgroup.com 206-555-0100',
    })], { agentEmails: [AGENT] });
    assert.deepEqual(results, []);
    assert.equal(aiRequests.length, 0);
  });

  it("drops the agent's own mail even when it reads like a referral", async () => {
    const results = await checkEmails([message({
      from: `Agent <${AGENT}>`,
      subject: 'Following up',
      body: 'Please reach out to John Carter, he was referred by Mary. john.carter@example.com 917-555-0101',
    })], { agentEmails: [AGENT] });
    assert.deepEqual(results, []);
    assert.equal(aiRequests.length, 0);
  });

  it('drops out-of-office replies and bounces', async () => {
    const results = await checkEmails([
      message({ from: 'Ann <ann@example.com>', subject: 'Automatic reply: Your listing', body: 'I am out of the office. Please contact Bob at 555-111-2222.' }),
      message({ from: 'MAILER-DAEMON@mx.example.com', subject: 'Undeliverable: New lead', body: 'New lead could not be delivered to buyer@example.com' }),
    ], { agentEmails: [AGENT] });
    assert.deepEqual(results, []);
  });

  it('lets the AI reject a vendor pitch that only has weak lead words', async () => {
    aiResponder = () => aiAnswer({ is_lead: false, confidence: 0.92, source: 'other', reasons: ['mortgage vendor marketing'] });
    const results = await checkEmails([message({
      from: 'Lena Fox <lena@fastloans.test>',
      subject: 'Partnership idea',
      body: 'Hi! We help agents close faster. Please reach out if you want to chat.\nLena Fox\nCell: 646-555-0177',
    })], { agentEmails: [AGENT] });
    assert.deepEqual(results, []);
    assert.equal(aiRequests.length, 1);
  });

  it('without AI, keeps an uncertain email only as an unverified lead (never auto-contacted)', async () => {
    const results = await checkEmails([message({
      from: 'Lena Fox <lena@fastloans.test>',
      subject: 'Partnership idea',
      body: 'Hi! We help agents close faster. Please reach out if you want to chat.\nLena Fox\nCell: 646-555-0177',
    })], { agentEmails: [AGENT], useAi: false });
    assert.equal(results.length, 1);
    assert.equal(results[0].askClient, true);
    assert.equal(results[0].detection.verdict, 'uncertain');
    assert.equal(aiRequests.length, 0);
  });

  it('treats a reply in an existing thread from a known contact as not new', async () => {
    store.leads = [{ id: 7, userId: 1, email: 'maria.lopez@example.com', phone: null, propertyId: 3, status: 'ready' }];
    aiResponder = () => aiAnswer({ confidence: 0.85, email: 'maria.lopez@example.com', name: 'Maria Lopez' });
    const parsed = await checkEmails([message({
      from: 'Maria Lopez <maria.lopez@example.com>',
      subject: 'Re: 12 Elm St',
      headers: [{ name: 'In-Reply-To', value: '<abc@mail.test>' }],
      body: 'Thanks! Is it still available next week? We could see the house on Tuesday.',
    })], { agentEmails: [AGENT] });
    assert.equal(parsed.length, 1, 'the email itself still parses');
    const fresh = await checkDuplicates(parsed, { id: 1 });
    assert.deepEqual(fresh, [], 'but it is not inserted as a new lead');
  });
});

/*
|--------------------------------------------------------------------------
| Misses: leads the old keyword gate skipped or mis-parsed
|--------------------------------------------------------------------------
*/

describe('checkEmails — finds leads the keyword gate missed', () => {
  it('detects a prose-only inquiry from an unknown sender with the AI, including the stated channel', async () => {
    aiResponder = () => aiAnswer({
      confidence: 0.93,
      name: 'Maria Lopez',
      email: 'maria.lopez@gmail.com',
      phone: '(646) 555-0182',
      property_reference: '12 Elm St',
      contact_preference: 'sms',
    });
    const results = await checkEmails([message({
      from: 'Maria Lopez <maria.lopez@gmail.com>',
      subject: 'Question about 12 Elm St',
      body: "Hi, I saw your listing at 12 Elm St. Is it still available? I'd like to schedule a showing. Text me at (646) 555-0182.\nMaria",
    })], { agentEmails: [AGENT] });
    assert.equal(results.length, 1);
    const [lead] = results;
    assert.equal(lead.email, 'maria.lopez@gmail.com');
    assert.equal(lead.phone, '6465550182');
    assert.equal(lead.source, 'email');
    assert.equal(lead.askClient, false);
    assert.equal(lead.contactPreference.prefers, 'sms');
    assert.equal(lead.detection.ai.isLead, true);
    assert.equal(lead.detection.intent, 'buy');
    assert.equal(aiRequests.length, 1);
    assert.equal(aiRequests[0].response_format.type, 'json_schema');
  });

  it('parses a website form notification without AI and never stores the notifier as the lead', async () => {
    const results = await checkEmails([message({
      from: 'WordPress <wordpress@smithrealty.test>',
      subject: 'New submission from Contact Form',
      body: 'Name: Tom Baker\nEmail: tom.baker@example.com\nPhone: 917-555-0144\nMessage: Interested in the condo on 5th Ave, please email me.',
    })], { agentEmails: [AGENT] });
    assert.equal(results.length, 1);
    assert.equal(results[0].email, 'tom.baker@example.com');
    assert.equal(results[0].name, 'Tom Baker');
    assert.equal(results[0].leadIsSender, false);
    assert.equal(results[0].contactPreference.prefers, 'email');
    assert.equal(aiRequests.length, 0);
  });

  it('unwraps a Zillow lead the agent forwarded from another inbox', async () => {
    const results = await checkEmails([message({
      from: `Agent <${AGENT}>`,
      subject: 'Fwd: New Lead: Sam Rivera',
      body: [
        'FYI', '',
        '---------- Forwarded message ---------',
        'From: Zillow <noreply@zillow.com>',
        'Date: Mon, Dec 7, 2026 at 9:14 AM',
        'Subject: New Lead',
        `To: ${AGENT}`, '',
        'Name: Sam Rivera',
        'Email: sam.rivera@example.com',
        'Phone: (212) 555-0199',
        'Property: 10 Main St, Brooklyn, NY',
      ].join('\n'),
    })], { agentEmails: [AGENT] });
    assert.equal(results.length, 1);
    assert.equal(results[0].source, 'zillow');
    assert.equal(results[0].email, 'sam.rivera@example.com');
    assert.equal(results[0].detection.forwardedBy, AGENT);
    assert.equal(aiRequests.length, 0);
  });

  it("takes a forwarded inquiry's lead from the original sender, never the agent", async () => {
    const results = await checkEmails([message({
      from: `Agent <${AGENT}>`,
      subject: 'Fwd: Looking in Brooklyn',
      body: [
        '---------- Forwarded message ---------',
        'From: Priya Shah <priya.shah@example.com>',
        'Subject: Looking in Brooklyn', '',
        "Hi, we're looking to buy a 2 bedroom in Brooklyn and are pre-approved. Can we set up a tour?",
      ].join('\n'),
    })], { agentEmails: [AGENT], useAi: false });
    assert.equal(results.length, 1);
    assert.equal(results[0].email, 'priya.shah@example.com');
    assert.notEqual(results[0].email, AGENT);
    assert.equal(results[0].source, 'email');
  });

  it('maps platforms outside the leads.source enum to unknown and keeps the platform in detection', async () => {
    const results = await checkEmails([message({
      from: 'Trulia <leads@trulia.com>',
      subject: 'New lead',
      body: 'Name: Ana Ruiz\nEmail: ana.ruiz@example.com\nPhone: 305-555-0123\nProperty: 4 Bay Rd',
    })], { agentEmails: [AGENT] });
    assert.equal(results.length, 1);
    assert.equal(results[0].source, 'unknown');
    assert.equal(results[0].detection.platform, 'trulia');
  });

  it('marks a referral for review and takes the referred person as the lead', async () => {
    const results = await checkEmails([message({
      from: 'Dan Cole <dan.cole@example.com>',
      subject: 'Intro',
      body: "Hi! I'd like to refer my friend Jane Smith to you. They're looking to buy this spring.\nEmail: jane.smith@example.com\nPhone: 718-555-0150",
    })], { agentEmails: [AGENT], useAi: false });
    assert.equal(results.length, 1);
    assert.equal(results[0].source, 'referral');
    assert.equal(results[0].email, 'jane.smith@example.com');
    assert.equal(results[0].askClient, true);
  });
});

/*
|--------------------------------------------------------------------------
| AI output handling
|--------------------------------------------------------------------------
*/

describe('checkEmails — AI output is validated before use', () => {
  it('falls back to the deterministic result when the AI returns malformed JSON', async () => {
    aiResponder = () => 'not json at all';
    const results = await checkEmails([message({
      from: 'Kim Lee <kim.lee@example.com>',
      subject: 'Hello',
      body: 'Is the apartment still available? I would like to see the apartment this weekend.',
    })], { agentEmails: [AGENT] });
    assert.equal(results.length, 1);
    assert.equal(results[0].email, 'kim.lee@example.com');
    assert.equal(results[0].askClient, true);
    assert.equal(results[0].detection.ai, null);
  });

  it('keeps a deterministic lead for review when the AI disagrees', async () => {
    aiResponder = () => aiAnswer({ is_lead: false, confidence: 0.95, reasons: ['test message'] });
    const results = await checkEmails([message({
      from: 'Zillow <noreply@zillow.com>',
      subject: 'New Lead',
      body: 'Email: test.person@example.com',
    })], { agentEmails: [AGENT] });
    assert.equal(results.length, 1);
    assert.equal(results[0].askClient, true);
    assert.equal(results[0].detection.verdict, 'uncertain');
  });

  it(`caps AI calls at ${MAX_AI_CALLS_PER_BATCH} per batch`, async () => {
    aiResponder = () => aiAnswer({ confidence: 0.5 });
    const emails = Array.from({ length: MAX_AI_CALLS_PER_BATCH + 3 }, (_, i) => message({
      from: `Person ${i} <person${i}@example.com>`,
      subject: 'Hi',
      body: 'Is the house still available?',
    }));
    const results = await checkEmails(emails, { agentEmails: [AGENT] });
    assert.equal(aiRequests.length, MAX_AI_CALLS_PER_BATCH);
    assert.equal(results.length, emails.length);
    assert.ok(results.every((r) => r.askClient), 'uncertain leads all wait for review');
  });
});

describe('validateAiClassification', () => {
  const text = 'From: Bo <bo@example.com>\nSubject: hi\n\nCall me at 415-555-0111 about 9 Oak St.';

  it('accepts details that appear in the email and normalizes the phone', () => {
    const v = validateAiClassification(aiAnswer({ email: 'bo@example.com', phone: '415-555-0111' }), { text });
    assert.equal(v.email, 'bo@example.com');
    assert.equal(v.phone, '+14155550111');
    assert.deepEqual(v.dropped, []);
  });

  it('drops an email or phone the model invented', () => {
    const v = validateAiClassification(aiAnswer({ email: 'someone.else@example.com', phone: '212-555-0000' }), { text });
    assert.equal(v.email, null);
    assert.equal(v.phone, null);
    assert.deepEqual(v.dropped, ['email', 'phone']);
  });

  it("drops the agent's own address and platform addresses", () => {
    const withAgent = `${text}\nagent@keystone-realty.test noreply@zillow.com`;
    assert.equal(validateAiClassification(aiAnswer({ email: AGENT }), { text: withAgent, agentEmails: [AGENT] }).email, null);
    assert.equal(validateAiClassification(aiAnswer({ email: 'noreply@zillow.com' }), { text: withAgent, blockedDomains: ['zillow.com'] }).email, null);
  });

  it('rejects answers with a missing verdict or an out-of-range confidence', () => {
    assert.equal(validateAiClassification({ confidence: 0.9 }, { text }), null);
    assert.equal(validateAiClassification(aiAnswer({ confidence: 3 }), { text }), null);
    assert.equal(validateAiClassification('yes', { text }), null);
  });

  it('coerces unknown enums and caps reasons', () => {
    const v = validateAiClassification(aiAnswer({ source: 'craigslist', intent: 'shop', reasons: ['a', 'b', 'c', 'd', 'e'] }), { text });
    assert.equal(v.source, 'other');
    assert.equal(v.intent, 'other');
    assert.equal(v.reasons.length, 4);
  });
});

/*
|--------------------------------------------------------------------------
| Deterministic building blocks
|--------------------------------------------------------------------------
*/

describe('detectEmailSource — domain matching', () => {
  const src = (from) => detectEmailSource({ payload: { headers: [{ name: 'From', value: from }] } }).source;

  it('matches platform domains and their subdomains', () => {
    assert.equal(src('Zillow <leads@mail.zillow.com>'), 'zillow');
    assert.equal(src('noreply@streeteasy.com'), 'streeteasy');
  });

  it('does not match look-alike domains', () => {
    assert.equal(src('deals@remove.com'), 'unknown');
    assert.equal(src('team@luxuryhomes.com'), 'unknown');
    assert.equal(src('me@notzillow.com'), 'unknown');
  });
});

describe('unwrapForward', () => {
  it('returns the original sender, subject and body', () => {
    const f = unwrapForward('Fwd: Hello', 'see below\n\n---------- Forwarded message ---------\nFrom: A B <a@b.test>\nSubject: Hello\n\nOriginal text');
    assert.equal(f.isForward, true);
    assert.equal(f.from, 'A B <a@b.test>');
    assert.equal(f.body, 'Original text');
    assert.equal(f.note, 'see below');
  });

  it('is false for ordinary mail', () => {
    assert.equal(unwrapForward('Hello', 'Just a note').isForward, false);
  });
});

describe('triageEmail', () => {
  it('calls clear inquiries with form fields a lead', () => {
    const t = triageEmail(message({
      from: 'Website <forms@site.test>',
      subject: 'New website inquiry',
      body: 'Name: A B\nEmail: a@b.test\nMessage: I would like to schedule a showing.',
    }), { body: 'Name: A B\nEmail: a@b.test\nMessage: I would like to schedule a showing.' });
    assert.equal(t.verdict, 'lead');
  });

  it('calls mail with no lead signals not a lead', () => {
    const body = 'Please review the quarterly report.';
    assert.equal(triageEmail(message({ from: 'boss@company.test', body }), { body }).verdict, 'not_lead');
  });
});

describe('detectContactPreference', () => {
  it('reads explicit preferences', () => {
    assert.equal(detectContactPreference('Feel free to text me at 555-123-4567').prefers, 'sms');
    assert.equal(detectContactPreference('Email only please.').prefers, 'email');
    assert.deepEqual(detectContactPreference('Email only please.').avoids.sort(), ['phone', 'sms']);
    assert.equal(detectContactPreference('Please call me after 5').prefers, 'phone');
  });

  it('never prefers a channel the lead ruled out', () => {
    const p = detectContactPreference("Please don't text me, email me instead.");
    assert.ok(p.avoids.includes('sms'));
    assert.equal(p.prefers, 'email');
  });

  it('detects a request not to be contacted', () => {
    const p = detectContactPreference('Not interested. Please do not contact me again.');
    assert.equal(p.optOut, true);
    assert.equal(p.prefers, null);
  });

  it('returns nothing for neutral text', () => {
    assert.deepEqual(detectContactPreference('Is the condo still available?'), { prefers: null, avoids: [], optOut: false, evidence: [] });
  });

  it('lets the AI fill a missing preference but never undo an opt-out', () => {
    const merged = mergeContactPreference(detectContactPreference('Hello'), { prefers: 'sms', avoids: [], optOut: false });
    assert.equal(merged.prefers, 'sms');
    const kept = mergeContactPreference(detectContactPreference('Do not contact me'), { prefers: 'sms', avoids: [], optOut: false });
    assert.equal(kept.optOut, true);
    assert.equal(kept.prefers, null);
  });
});

/*
|--------------------------------------------------------------------------
| sendInitialMessages — channel choice end to end
|--------------------------------------------------------------------------
*/

describe('sendInitialMessages', () => {
  const lead = (overrides = {}) => ({ id: 11, userId: 1, name: 'Sam', phone: '2125550199', email: 'sam@example.com', source: 'zillow', ...overrides });

  it('texts a platform lead with a valid mobile and records why', async () => {
    process.env.AUTOMATIC_OUTREACH = 'true';
    const [outcome] = await sendInitialMessages([lead()], AGENT, 'refresh-token');
    assert.equal(outcome.channel, 'sms');
    assert.equal(sent.sms.length, 1);
    assert.equal(sent.email.length, 0);
    const decision = writes.updates.find((u) => u.table === 'leads')?.values.outreachDecision;
    assert.equal(decision.channel, 'sms');
    assert.match(decision.reason, /mobile/);
  });

  it('never contacts a lead with an opted-out conversation', async () => {
    process.env.AUTOMATIC_OUTREACH = 'true';
    store.conversations = [{ leadId: 11, type: 'sms', optedOut: true, status: 'opted_out' }];
    const [outcome] = await sendInitialMessages([lead()], AGENT, 'refresh-token');
    assert.equal(outcome.channel, null);
    assert.equal(outcome.code, 'opted_out');
    assert.equal(sent.sms.length + sent.email.length, 0);
  });

  it("emails a lead who asked not to be texted, even when the agent prefers SMS", async () => {
    process.env.AUTOMATIC_OUTREACH = 'true';
    store.onboarding = [{ userId: 1, contactMethod: 'sms' }];
    const [outcome] = await sendInitialMessages([lead({
      detection: { contactPreference: { prefers: 'email', avoids: ['sms', 'phone'], optOut: false } },
    })], AGENT, 'refresh-token');
    assert.equal(outcome.channel, 'email');
    assert.equal(sent.email.length, 1);
    assert.equal(sent.sms.length, 0);
  });

  it('does nothing when automatic outreach is off', async () => {
    process.env.AUTOMATIC_OUTREACH = 'false';
    assert.deepEqual(await sendInitialMessages([lead()], AGENT, 'refresh-token'), []);
    assert.equal(sent.sms.length + sent.email.length, 0);
  });
});
