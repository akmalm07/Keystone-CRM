/**
 * outreach-channel.js
 * -------------------
 * Decides how to make first contact with a lead: SMS, email, a call task for
 * the agent, or nothing at all. Pure and deterministic, so the decision and
 * its reason can be stored on the lead and shown or audited later.
 *
 * Order of evidence:
 *   1. Opt-outs: any opted-out conversation, or a lead who asked not to be
 *      contacted, means no outreach on any channel.
 *   2. Valid, deliverable contact details: a phone number that normalizes to
 *      E.164 and SMS delivery configured; an email address with a connected
 *      mailbox.
 *   3. What the lead asked for ("text me", "email only", "don't call").
 *   4. The agent's first-touch preference from onboarding (sms/email/phone).
 *   5. For 'mix' (or no preference): reply in kind to a lead who emailed the
 *      agent directly; otherwise text a valid mobile for speed to lead.
 */

import { smsNumber } from './validation.js';

const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Sources where the lead wrote to the agent themselves, so email is "in kind". */
const DIRECT_EMAIL_SOURCES = new Set(['email']);

export function validEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL_FORMAT.test(value.trim());
}

function hasOptedOut(conversations) {
  return (conversations ?? []).some((c) => c?.optedOut === true || c?.status === 'opted_out');
}

/**
 * chooseOutreachChannel(input)
 *
 * @param {object} input
 * @param {object} input.lead              - lead row (phone, email, source, detection)
 * @param {string} [input.agentPreference] - onboarding contactMethod: 'sms' | 'email' | 'phone' | 'mix'
 * @param {boolean} input.smsAvailable     - SMS delivery configured
 * @param {boolean} input.emailAvailable   - a mailbox is connected for sending
 * @param {object[]} [input.conversations] - the lead's existing conversations
 * @param {object} [input.contactPreference] - from detectContactPreference(); defaults to lead.detection.contactPreference
 *
 * @returns {{ channel: 'sms'|'email'|'phone'|null, reason: string, code: string, factors: string[] }}
 */
export function chooseOutreachChannel({
  lead,
  agentPreference = 'mix',
  smsAvailable,
  emailAvailable,
  conversations = [],
  contactPreference,
}) {
  const factors = [];
  const pref = contactPreference ?? lead?.detection?.contactPreference ?? null;
  const decide = (channel, code, reason) => ({ channel, code, reason, factors });

  if (hasOptedOut(conversations)) {
    factors.push('conversation_opted_out');
    return decide(null, 'opted_out', 'The lead opted out of messages; no outreach will be sent.');
  }
  if (pref?.optOut) {
    factors.push('inquiry_opt_out');
    return decide(null, 'opted_out', 'The lead asked not to be contacted.');
  }

  const phone = smsNumber(lead?.phone ?? '');
  const email = validEmail(lead?.email) ? lead.email.trim() : null;
  if (lead?.phone && !phone) factors.push('phone_invalid');
  if (lead?.email && !email) factors.push('email_invalid');
  if (phone) factors.push('phone_valid');
  if (email) factors.push('email_valid');
  if (phone && !smsAvailable) factors.push('sms_unavailable');
  if (email && !emailAvailable) factors.push('mailbox_unavailable');

  const avoids = new Set(pref?.avoids ?? []);
  for (const channel of avoids) factors.push(`lead_avoids_${channel}`);

  const usable = {
    sms: Boolean(phone && smsAvailable && !avoids.has('sms')),
    email: Boolean(email && emailAvailable && !avoids.has('email')),
    phone: Boolean(phone && !avoids.has('phone')),
  };

  const label = { sms: 'SMS', email: 'email', phone: 'a call task' };

  // 3. The lead's own stated preference.
  if (pref?.prefers) {
    factors.push(`lead_prefers_${pref.prefers}`);
    if (usable[pref.prefers]) {
      return decide(pref.prefers, 'lead_preference', `The lead asked to be contacted by ${pref.prefers === 'phone' ? 'phone' : label[pref.prefers]}.`);
    }
  }

  // 4. The agent's onboarding preference, when it names one channel.
  if (['sms', 'email', 'phone'].includes(agentPreference)) {
    factors.push(`agent_prefers_${agentPreference}`);
    if (usable[agentPreference]) {
      const why = pref?.prefers ? ` The lead's preferred channel (${pref.prefers}) is not available.` : '';
      return decide(agentPreference, 'agent_preference', `Your first-touch preference is ${label[agentPreference]}.${why}`);
    }
  }

  // 5. Mix / fallback: follow how the lead reached out.
  const direct = DIRECT_EMAIL_SOURCES.has(lead?.source) || lead?.detection?.leadIsSender === true;
  if (direct) factors.push('lead_emailed_directly');

  const order = direct ? ['email', 'sms'] : ['sms', 'email'];
  for (const channel of order) {
    if (!usable[channel]) continue;
    const fellBack = (pref?.prefers && pref.prefers !== channel) ||
      (['sms', 'email', 'phone'].includes(agentPreference) && agentPreference !== channel);
    const reason = channel === 'email' && direct
      ? 'The lead emailed you directly, so the reply goes by email.'
      : channel === 'sms'
        ? 'The lead left a valid mobile number; a text gets the fastest response.'
        : 'Email is the only available channel for this lead.';
    return decide(channel, fellBack ? 'fallback' : 'evidence', fellBack ? `${reason} (Preferred channel unavailable.)` : reason);
  }

  if (usable.phone) {
    return decide('phone', 'fallback', 'Only a phone number is usable; a call task was created instead of a message.');
  }

  if (!phone && !email) return decide(null, 'no_contact', 'The lead has no valid phone number or email address.');
  if (phone && !smsAvailable && !email) return decide(null, 'sms_unavailable', 'SMS delivery is not configured and the lead has no email address.');
  if (email && !emailAvailable && !phone) return decide(null, 'mailbox_unavailable', 'Connect Gmail or Outlook to email this lead.');
  return decide(null, 'no_channel', 'No contact channel the lead accepts is available.');
}
