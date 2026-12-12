import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { chooseOutreachChannel } from '../src/outreach-channel.js';

const base = { smsAvailable: true, emailAvailable: true, agentPreference: 'mix' };
const lead = (overrides = {}) => ({ id: 1, phone: '2125550199', email: 'lead@example.com', source: 'zillow', ...overrides });
const choose = (input) => chooseOutreachChannel({ ...base, ...input });

describe('chooseOutreachChannel — opt-outs', () => {
  it('sends nothing when any conversation is opted out, whatever the lead or agent prefers', () => {
    const d = choose({
      lead: lead(),
      agentPreference: 'sms',
      conversations: [{ type: 'email', optedOut: false, status: 'active' }, { type: 'sms', optedOut: true }],
      contactPreference: { prefers: 'sms', avoids: [], optOut: false },
    });
    assert.equal(d.channel, null);
    assert.equal(d.code, 'opted_out');
  });

  it('treats a conversation in opted_out status as an opt-out', () => {
    assert.equal(choose({ lead: lead(), conversations: [{ status: 'opted_out' }] }).channel, null);
  });

  it('sends nothing when the inquiry asked not to be contacted', () => {
    const d = choose({ lead: lead({ detection: { contactPreference: { prefers: null, avoids: ['sms', 'email', 'phone'], optOut: true } } }) });
    assert.equal(d.channel, null);
    assert.equal(d.code, 'opted_out');
  });
});

describe('chooseOutreachChannel — contact details', () => {
  it('uses email when the phone number is invalid, and says so', () => {
    const d = choose({ lead: lead({ phone: '555-01' }) });
    assert.equal(d.channel, 'email');
    assert.ok(d.factors.includes('phone_invalid'));
  });

  it('uses SMS when the email address is invalid', () => {
    const d = choose({ lead: lead({ email: 'not-an-email' }) });
    assert.equal(d.channel, 'sms');
    assert.ok(d.factors.includes('email_invalid'));
  });

  it('reports no contact when neither detail is valid', () => {
    const d = choose({ lead: lead({ phone: 'abc', email: null }) });
    assert.equal(d.channel, null);
    assert.equal(d.code, 'no_contact');
  });

  it('asks for a mailbox when email is the only detail and none is connected', () => {
    const d = choose({ lead: lead({ phone: null }), emailAvailable: false });
    assert.equal(d.channel, null);
    assert.equal(d.code, 'mailbox_unavailable');
  });
});

describe("chooseOutreachChannel — the lead's stated preference", () => {
  it('follows "text me" even when the agent prefers email', () => {
    const d = choose({ lead: lead(), agentPreference: 'email', contactPreference: { prefers: 'sms', avoids: [], optOut: false } });
    assert.equal(d.channel, 'sms');
    assert.equal(d.code, 'lead_preference');
  });

  it('follows "email only" even when the agent prefers SMS', () => {
    const d = choose({ lead: lead(), agentPreference: 'sms', contactPreference: { prefers: 'email', avoids: ['sms', 'phone'], optOut: false } });
    assert.equal(d.channel, 'email');
  });

  it('sends nothing for "email only" when there is no email address', () => {
    const d = choose({ lead: lead({ email: null }), contactPreference: { prefers: 'email', avoids: ['sms', 'phone'], optOut: false } });
    assert.equal(d.channel, null);
    assert.equal(d.code, 'no_channel');
  });

  it('falls back to email when the lead wants a text but SMS is not configured', () => {
    const d = choose({ lead: lead(), smsAvailable: false, contactPreference: { prefers: 'sms', avoids: [], optOut: false } });
    assert.equal(d.channel, 'email');
    assert.equal(d.code, 'fallback');
    assert.ok(d.factors.includes('sms_unavailable'));
  });
});

describe("chooseOutreachChannel — the agent's onboarding preference", () => {
  it('uses the agent preference when the lead stated none', () => {
    assert.equal(choose({ lead: lead(), agentPreference: 'email' }).code, 'agent_preference');
    assert.equal(choose({ lead: lead(), agentPreference: 'email' }).channel, 'email');
  });

  it('creates a call task for agents who call first', () => {
    assert.equal(choose({ lead: lead(), agentPreference: 'phone' }).channel, 'phone');
  });

  it('falls back to email when the agent prefers SMS but SMS is not configured', () => {
    const d = choose({ lead: lead(), agentPreference: 'sms', smsAvailable: false });
    assert.equal(d.channel, 'email');
    assert.equal(d.code, 'fallback');
  });
});

describe('chooseOutreachChannel — mix: how the lead reached out', () => {
  it('texts a platform lead with a valid mobile', () => {
    const d = choose({ lead: lead() });
    assert.equal(d.channel, 'sms');
    assert.equal(d.code, 'evidence');
  });

  it('replies by email to a lead who emailed the agent directly', () => {
    const d = choose({ lead: lead({ source: 'email' }) });
    assert.equal(d.channel, 'email');
    assert.match(d.reason, /emailed you directly/);
  });

  it('creates a call task when only a phone number is usable', () => {
    const d = choose({ lead: lead({ email: null }), smsAvailable: false });
    assert.equal(d.channel, 'phone');
  });

  it('always returns a reason', () => {
    for (const input of [{ lead: lead() }, { lead: lead({ phone: null, email: null }) }, { lead: lead(), conversations: [{ optedOut: true }] }]) {
      assert.ok(choose(input).reason.length > 10);
    }
  });
});
