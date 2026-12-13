/**
 * triage.js
 * ---------
 * STAGE 0: Deterministic triage (no AI).
 *
 * Decides, from headers and text alone, whether an inbound email is clearly a
 * lead, clearly not a lead, or uncertain. Uncertain emails go to the AI
 * classifier (when configured); without AI they can still become leads, but
 * only as 'unverified' so nothing is sent until the agent reviews them.
 *
 * Also unwraps forwarded mail so the parsers see the original sender and
 * content instead of the person who forwarded it.
 */

import { PLATFORM_DOMAINS, domainMatches, platformForAddress } from './source-detector.js';
import { detectReferral } from './referral-detector.js';

const EMAIL_RE = /([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/;

/** Parses "Name <addr@x.com>" into its parts (lower-cased address). */
export function parseAddress(header) {
  if (!header) return { name: null, email: null, domain: null };
  const email = header.match(/<([^>]+)>/)?.[1]?.trim().toLowerCase() ?? header.match(EMAIL_RE)?.[1]?.toLowerCase() ?? null;
  let name = header.match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/)?.[1]?.trim() ?? null;
  if (name?.includes('@')) name = null;
  return { name, email, domain: email?.split('@')[1] ?? null };
}

/*
|--------------------------------------------------------------------------
| Forwarded mail
|--------------------------------------------------------------------------
*/

const FORWARD_SUBJECT = /^\s*(?:fwd?|fw)\s*:/i;
const FORWARD_MARKERS = [
  /-{2,}\s*Forwarded message\s*-{2,}/i,       // Gmail
  /-{2,}\s*Original Message\s*-{2,}/i,         // Outlook (older)
  /Begin forwarded message:/i,                 // Apple Mail
  /^_{10,}\s*$/m,                              // Outlook separator line
];

/**
 * unwrapForward(subject, body)
 * Returns { isForward, from, subject, body } where from/subject/body describe
 * the forwarded (original) message when one is found.
 */
export function unwrapForward(subject = '', body = '') {
  const markerIndex = FORWARD_MARKERS
    .map((re) => body.search(re))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  const subjectSaysForward = FORWARD_SUBJECT.test(subject);
  if (markerIndex === undefined && !subjectSaysForward) return { isForward: false };

  const forwarded = markerIndex === undefined ? body : body.slice(markerIndex);
  const fromLine = forwarded.match(/^\s*\*?From:\*?\s*(.+)$/im)?.[1]?.trim() ?? null;
  const subjectLine = forwarded.match(/^\s*\*?Subject:\*?\s*(.+)$/im)?.[1]?.trim() ?? null;

  // The original content starts after the forwarded header block
  // (From/Date/Sent/Subject/To/Cc lines).
  const lines = forwarded.split(/\r?\n/);
  let start = 0;
  let sawHeader = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^\*?(?:From|Date|Sent|Subject|To|Cc|Reply-To):\*?\s/i.test(line)) {
      sawHeader = true;
      start = i + 1;
      continue;
    }
    if (FORWARD_MARKERS.some((re) => re.test(lines[i]))) {
      start = i + 1;
      continue;
    }
    if (sawHeader && line) break;
  }
  const originalBody = lines.slice(start).join('\n').trim();

  return {
    isForward: true,
    from: fromLine,
    subject: subjectLine ?? subject.replace(FORWARD_SUBJECT, '').trim(),
    body: originalBody || forwarded,
    // What the forwarder wrote above the forwarded block (may name a referral).
    note: markerIndex === undefined ? '' : body.slice(0, markerIndex).trim(),
  };
}

/*
|--------------------------------------------------------------------------
| Signals
|--------------------------------------------------------------------------
*/

const LEAD_SUBJECT = /new\s+(?:lead|inquiry|contact)|buyer\s+lead|seller\s+lead|renter\s+lead|home\s+inquiry|property\s+inquiry|contact\s+request|lead\s+notification|tour\s+request|showing\s+request|new\s+(?:form\s+)?submission|website\s+inquiry|you\s+have\s+a\s+(?:new\s+)?(?:lead|referral|message\s+from)/i;

/** Positive signals: someone wants help with property. */
const INQUIRY_SIGNALS = [
  { label: 'interested-in-listing', score: 3, re: /\binterested\s+in\s+(?:your\s+|the\s+|this\s+)?(?:listing|property|home|house|apartment|condo|unit)\b/i },
  { label: 'still-available', score: 3, re: /\bis\s+(?:it|this|the\s+\w+)\s+still\s+available\b/i },
  { label: 'schedule-showing', score: 3, re: /\b(?:schedule|book|set\s+up|arrange|request)\s+(?:a\s+)?(?:showing|tour|viewing|walk-?through|visit)\b/i },
  { label: 'see-the-property', score: 2, re: /\b(?:see|view|tour)\s+(?:the\s+|this\s+|your\s+)?(?:property|home|house|apartment|place|unit|listing)\b/i },
  { label: 'looking-to-transact', score: 2, re: /\b(?:i'?m|i\s+am|we'?re|we\s+are|they'?re|they\s+are)\s+(?:looking|hoping|planning|ready)\s+to\s+(?:buy|sell|rent|lease|purchase|list)\b/i },
  { label: 'need-agent', score: 2, re: /\b(?:need|looking\s+for|want)\s+(?:an?\s+)?(?:agent|realtor|broker)\b/i },
  { label: 'pre-approved', score: 2, re: /\bpre-?approv(?:ed|al)\b/i },
  { label: 'home-valuation', score: 2, re: /\b(?:what(?:'s|\s+is)\s+my\s+home\s+worth|home\s+valuation|value\s+of\s+my\s+(?:home|house))\b/i },
  { label: 'lead-language', score: 3, re: /\bnew\s+lead\b|\bbuyer\s+lead\b|\bseller\s+lead\b/i },
  { label: 'listing-link', score: 2, re: /(?:zillow\.com\/homedetails|realtor\.com\/realestateandhomes-detail|streeteasy\.com\/(?:building|rental|sale)|redfin\.com\/[A-Z]{2}\/|trulia\.com\/(?:p|home)\/)/i },
  { label: 'mls-number', score: 1, re: /\bMLS\s*(?:#|no\.?|number)\s*\w+/i },
  { label: 'asking-about-price', score: 1, re: /\b(?:asking\s+price|price\s+negotiable|hoa\s+fees?|what\s+(?:are|is)\s+the\s+(?:taxes|price|rent))\b/i },
  { label: 'please-contact', score: 1, re: /\bplease\s+(?:reach\s+out|contact|get\s+in\s+touch)\b/i },
];

/** Negative signals: bulk, transactional or automated mail. */
const NOISE_SIGNALS = [
  { label: 'view-in-browser', score: 2, re: /\bview\s+(?:this\s+(?:email|message)\s+)?in\s+(?:your\s+)?browser\b/i },
  { label: 'unsubscribe', score: 1, re: /\bunsubscribe\b/i },
  { label: 'newsletter', score: 2, re: /\b(?:newsletter|weekly\s+digest|market\s+(?:report|update|snapshot)|monthly\s+update)\b/i },
  { label: 'alert', score: 2, re: /\b(?:saved\s+search|price\s+(?:drop|cut|change)\s+alert|new\s+listings?\s+(?:for\s+you|matching)|homes?\s+you\s+might\s+like|listing\s+(?:views|performance|stats))\b/i },
  { label: 'transactional', score: 2, re: /\b(?:receipt|invoice|order\s+confirmation|payment\s+(?:received|due)|your\s+statement|verify\s+your\s+(?:email|account)|reset\s+your\s+password|security\s+alert|sign-?in\s+attempt)\b/i },
  { label: 'webinar', score: 1, re: /\b(?:webinar|register\s+now|limited\s+time\s+offer|% off)\b/i },
];

const LABELED_CONTACT = /(?:^|\n)\s*(?:email|e-mail|phone|mobile|cell|tel)\s*[:\-]\s*\S+/i;
const LABELED_NAME = /(?:^|\n)\s*(?:name|full\s+name|first\s+name|contact\s+name)\s*[:\-]\s*\S+/i;
const LABELED_MESSAGE = /(?:^|\n)\s*(?:message|comments?|inquiry|question)\s*[:\-]/i;

const AUTO_REPLY_SUBJECT = /^\s*(?:automatic\s+reply|auto(?:matic)?[-\s]?reply|out\s+of\s+(?:the\s+)?office|away\s+from\s+(?:the\s+)?office|undeliverable|delivery\s+status\s+notification|mail\s+delivery\s+(?:failed|subsystem)|returned\s+mail)\b/i;
const NOREPLY_LOCAL = /^(?:no-?reply|do-?not-?reply|notifications?|mailer|news|newsletter|marketing|updates?|info|hello|team)\b/i;
const BOUNCE_LOCAL = /^(?:mailer-daemon|postmaster)\b/i;

function score(text, signals) {
  const matched = [];
  let total = 0;
  for (const s of signals) {
    if (s.re.test(text)) {
      matched.push(s.label);
      total += s.score;
    }
  }
  return { total, matched };
}

function header(headers, name) {
  return headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
}

/**
 * triageEmail(email, context)
 * ---------------------------
 * @param {object} email - normalized message ({ payload: { headers }, ... })
 * @param {object} input
 * @param {string} input.body          - plain-text body
 * @param {string[]} [input.agentEmails] - the mailbox owner's addresses (lower-case)
 * @param {string|null} [input.platform] - platform from detectEmailSource() for the outer message
 *
 * @returns {{
 *   verdict: 'lead' | 'not_lead' | 'uncertain',
 *   reasons: string[],
 *   effective: { from: string, subject: string, body: string },
 *   isForward: boolean, forwardedBy: string|null,
 *   isPlatform: boolean, platform: string|null,
 *   leadIsSender: boolean,
 *   referral: object,   // detectReferral() result on the effective message
 * }}
 */
export function triageEmail(email, { body, agentEmails = [], platform = null } = {}) {
  const headers = email.payload?.headers ?? [];
  const from = header(headers, 'From');
  const subject = header(headers, 'Subject');
  const reasons = [];
  const sender = parseAddress(from);
  const agents = new Set(agentEmails.filter(Boolean).map((a) => a.toLowerCase()));
  const fromAgent = Boolean(sender.email && agents.has(sender.email));

  const forward = unwrapForward(subject, body);
  let effective = { from, subject, body };
  let forwardedBy = null;
  if (forward.isForward && forward.from) {
    effective = { from: forward.from, subject: forward.subject, body: forward.note ? `${forward.note}\n\n${forward.body}` : forward.body };
    forwardedBy = sender.email;
    reasons.push(fromAgent ? 'forwarded by the agent' : 'forwarded message');
  }
  const original = parseAddress(effective.from);
  // For a forward, the platform is whoever sent the original message.
  if (forwardedBy) platform = platformForAddress(effective.from);
  const referral = detectReferral(effective.subject, effective.body, effective.from, platform ?? 'unknown');
  const isReferral = referral.isReferral;

  const isPlatform = Boolean(platform);
  const text = `${effective.subject}\n${effective.body}`;
  const inquiry = score(text, INQUIRY_SIGNALS);
  const noise = score(text, NOISE_SIGNALS);
  const leadSubject = LEAD_SUBJECT.test(effective.subject);
  const labeledContact = LABELED_CONTACT.test(effective.body);
  const formShaped = labeledContact && (LABELED_NAME.test(effective.body) || LABELED_MESSAGE.test(effective.body));
  const bulk = Boolean(header(headers, 'List-Unsubscribe') || header(headers, 'List-Id')) ||
    /^(?:bulk|list|junk)$/i.test(header(headers, 'Precedence').trim());
  const isReply = !forward.isForward && (Boolean(header(headers, 'In-Reply-To')) || /^\s*re\s*:/i.test(subject));
  const noreply = Boolean(original.email && NOREPLY_LOCAL.test(original.email.split('@')[0]));
  const digest = /\b(?:today.s highlights|switch to the weekly digest|control your recommendations)\b/i.test(text);
  const retailPromo = /\b(?:shein\.com|shop now|exclusive offer|promo code)\b/i.test(text + '\n' + effective.from);

  // The agent's own mail is never a lead, unless it forwards one.
  if (fromAgent && !(forward.isForward && forward.from)) {
    return result('not_lead', ['sent by the agent']);
  }

  if (sender.email && BOUNCE_LOCAL.test(sender.email) || AUTO_REPLY_SUBJECT.test(subject) ||
      /^(?:auto-generated|auto-replied)$/i.test(header(headers, 'Auto-Submitted').trim()) ||
      header(headers, 'X-Autoreply') || header(headers, 'X-Autorespond')) {
    return result('not_lead', ['automatic reply or bounce']);
  }

  if (inquiry.matched.length) reasons.push(`inquiry signals: ${inquiry.matched.join(', ')}`);
  if (noise.matched.length) reasons.push(`bulk/automated signals: ${noise.matched.join(', ')}`);
  if (leadSubject) reasons.push('lead-style subject');
  if (formShaped) reasons.push('form-style contact fields');
  if (bulk) reasons.push('mailing-list headers');
  if (isReply) reasons.push('reply in an existing thread');
  if (isReferral) reasons.push('referral language');

  // Known lead platforms: a lead notification carries a lead subject or the
  // lead's labeled contact fields. Anything else from them is marketing.
  if (isPlatform) {
    reasons.unshift(`sent by ${platform}`);
    if (leadSubject || labeledContact || inquiry.matched.includes('lead-language')) return result('lead', reasons);
    if (noise.total > 0 || bulk) return result('not_lead', [...reasons, 'platform notification without lead details']);
    return result('uncertain', reasons);
  }

  if (!formShaped && !leadSubject && noise.matched.includes('unsubscribe') && (digest || retailPromo)) {
    return result('not_lead', [...reasons, 'newsletter or retail promotion']);
  }

  if (isReferral && !bulk) return result('lead', reasons);

  // Bulk mail is only worth a second look if it is shaped like a form submission.
  if (bulk && !formShaped) return result('not_lead', reasons);

  const positive = inquiry.total + (leadSubject ? 3 : 0) + (formShaped ? 3 : 0) + (isReferral ? 3 : 0);
  const negative = noise.total + (bulk ? 2 : 0) + (isReply ? 2 : 0) + (noreply && !formShaped ? 1 : 0);

  if (positive === 0) return result('not_lead', reasons.length ? reasons : ['no lead signals']);
  if (positive >= 5 && negative === 0 && (leadSubject || formShaped)) return result('lead', reasons);
  return result('uncertain', reasons);

  function result(verdict, why) {
    return {
      verdict,
      reasons: why,
      effective,
      isForward: Boolean(forward.isForward && forward.from),
      forwardedBy,
      isPlatform,
      platform,
      // For direct mail the sender is the lead; not for platforms, referrals or forwards by the agent.
      leadIsSender: !isPlatform && !isReferral && !formShaped && !noreply,
      originalSender: original,
      referral,
    };
  }
}

export { PLATFORM_DOMAINS, domainMatches };
