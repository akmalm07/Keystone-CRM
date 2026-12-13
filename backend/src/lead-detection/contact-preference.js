/**
 * contact-preference.js
 * ---------------------
 * Reads what a lead said about how (or whether) they want to be contacted.
 *
 * Deterministic and cheap: runs on every detected lead. The AI classifier can
 * fill in a preference when these patterns find nothing, but an explicit
 * opt-out found here always wins.
 *
 * Returns { prefers, avoids, optOut, evidence }:
 *   prefers:  'sms' | 'email' | 'phone' | null
 *   avoids:   subset of ['sms', 'email', 'phone']
 *   optOut:   true when the lead asked not to be contacted at all
 *   evidence: the matched phrases, for the audit trail
 */

const OPT_OUT = [
  /\b(?:do\s*n[o']t|don'?t|please\s+don'?t|never)\s+(?:contact|message|reach\s+out\s+to)\s+me\b/i,
  /\bremove\s+me\s+from\s+(?:your|this)\s+(?:list|mailing)/i,
  /\bstop\s+(?:contacting|messaging|texting\s+and\s+emailing)\s+me\b/i,
  /\bnot\s+interested,?\s+(?:please\s+)?(?:stop|remove)/i,
];

const AVOID = {
  sms: [
    /\b(?:do\s*n[o']t|don'?t|please\s+don'?t|no)\s+(?:text|txt|sms)(?:s|es|ing)?\b/i,
    /\bno\s+(?:texts|text\s+messages)\b/i,
    /\b(?:do\s*n[o']t|don'?t)\s+(?:call\s+or\s+text|text\s+or\s+call)\b/i,
    /\b(?:email|e-mail)\s+only\b/i,
    /\bonly\s+(?:by\s+)?(?:email|e-mail)\b/i,
  ],
  phone: [
    /\b(?:do\s*n[o']t|don'?t|please\s+don'?t|no)\s+(?:call|phone)(?:s|ing)?\b/i,
    /\bno\s+(?:phone\s+)?calls\b/i,
    /\b(?:do\s*n[o']t|don'?t)\s+(?:call\s+or\s+text|text\s+or\s+call)\b/i,
    /\b(?:email|e-mail|text)\s+only\b/i,
  ],
  email: [
    /\b(?:do\s*n[o']t|don'?t|please\s+don'?t)\s+(?:email|e-mail)\b/i,
    /\b(?:text|sms|phone|call)\s+only\b/i,
    /\bonly\s+(?:by\s+)?(?:text|sms)\b/i,
  ],
};

const PREFER = {
  sms: [
    /\b(?:please\s+|you\s+can\s+|feel\s+free\s+to\s+|best\s+to\s+)?(?:text|txt|sms)\s+me\b/i,
    /\b(?:text|sms)\s+(?:is|works)\s+(?:best|better|fine|great)\b/i,
    /\bprefer(?:s|red)?\s+(?:a\s+)?(?:text|texts|texting|sms)\b/i,
    /\b(?:text|sms)\s+only\b/i,
    /\bonly\s+(?:by\s+)?(?:text|sms)\b/i,
    /\bbest\s+way\s+to\s+reach\s+me\s+is\s+(?:by\s+|via\s+)?(?:text|sms)\b/i,
  ],
  email: [
    /\b(?:please\s+|you\s+can\s+|feel\s+free\s+to\s+)?(?:email|e-mail)\s+me\b/i,
    /\b(?:email|e-mail)\s+(?:is|works)\s+(?:best|better|fine|great)\b/i,
    /\bprefer(?:s|red)?\s+(?:an?\s+)?(?:email|e-mail)\b/i,
    /\b(?:email|e-mail)\s+only\b/i,
    /\bonly\s+(?:by\s+)?(?:email|e-mail)\b/i,
    /\bbest\s+way\s+to\s+reach\s+me\s+is\s+(?:by\s+|via\s+)?(?:email|e-mail)\b/i,
  ],
  phone: [
    /\b(?:please\s+)?(?:call|phone|ring)\s+me\b/i,
    /\bgive\s+me\s+a\s+call\b/i,
    /\bprefer(?:s|red)?\s+(?:a\s+)?(?:phone\s+)?call\b/i,
    /\bbest\s+way\s+to\s+reach\s+me\s+is\s+(?:by\s+)?(?:phone|calling)\b/i,
  ],
};

const CHANNELS = ['sms', 'email', 'phone'];

function firstMatch(text, patterns) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return null;
}

/**
 * detectContactPreference(text)
 * @param {string} text - the inquiry text written by (or for) the lead
 */
export function detectContactPreference(text) {
  const empty = { prefers: null, avoids: [], optOut: false, evidence: [] };
  if (typeof text !== 'string' || !text.trim()) return empty;

  const evidence = [];
  const optOutPhrase = firstMatch(text, OPT_OUT);
  if (optOutPhrase) {
    return { prefers: null, avoids: [...CHANNELS], optOut: true, evidence: [optOutPhrase] };
  }

  const avoids = [];
  for (const channel of CHANNELS) {
    const phrase = firstMatch(text, AVOID[channel]);
    if (phrase) {
      avoids.push(channel);
      evidence.push(phrase);
    }
  }

  // A negated phrase ("don't text me") also matches the positive pattern
  // ("text me"), so a channel the lead avoids can never be the preference.
  let prefers = null;
  for (const channel of CHANNELS) {
    if (avoids.includes(channel)) continue;
    const phrase = firstMatch(text, PREFER[channel]);
    if (phrase) {
      prefers = channel;
      evidence.push(phrase);
      break;
    }
  }

  return { prefers, avoids, optOut: false, evidence };
}

/**
 * mergeContactPreference(deterministic, ai)
 * The deterministic reading wins; the AI only fills a missing preference and
 * can add avoided channels or an opt-out (never remove them).
 */
export function mergeContactPreference(deterministic, ai) {
  const base = deterministic ?? { prefers: null, avoids: [], optOut: false, evidence: [] };
  if (!ai) return base;
  const optOut = base.optOut || ai.optOut === true;
  const avoids = optOut
    ? [...CHANNELS]
    : [...new Set([...base.avoids, ...(ai.avoids ?? []).filter((c) => CHANNELS.includes(c))])];
  let prefers = base.prefers;
  if (!prefers && CHANNELS.includes(ai.prefers) && !avoids.includes(ai.prefers)) prefers = ai.prefers;
  return {
    prefers: optOut ? null : prefers,
    avoids,
    optOut,
    evidence: [...base.evidence, ...(prefers && prefers !== base.prefers ? ['ai'] : [])],
  };
}
