/**
 * pubsub-webhook-helpers.js
 * -------------------------
 * Orchestrates the full lead detection pipeline for inbound emails.
 *
 * Pipeline stages (in order):
 *   1. Source detection      — detectEmailSource()       [source-detector.js]
 *   2. Triage                — triageEmail()             [triage.js: lead / not_lead / uncertain,
 *                                                         unwraps forwards, runs referral detection]
 *   3. Platform-specific parse — parseLead()             [platform-parsers.js]
 *   4. Confidence scoring    — computeConfidence()       [confidence-scorer.js]
 *   5. AI classification     — classifyLeadWithAi()      [only for uncertain emails or missing details]
 *   6. Status assignment     — shouldMarkUnverified()    [confidence-scorer.js]
 *   7. Duplicate detection   — checkDuplicates()
 *   8. Initial outreach      — sendInitialMessages()     [channel from chooseOutreachChannel()]
 */

import { eq, and } from 'drizzle-orm';
import { db } from '../db/index.js';
import { properties, leads, conversations, leadTasks, userOnboarding } from '../db/schema.js';
import { smsConfigured } from './phone.js';
import { smsNumber } from './validation.js';
import {
  findOrCreateSmsConversation,
  sendConversationSms,
  generateSmsReply,
} from './sms-helpers.js';
import {
  findOrCreateEmailConversation,
  sendAndSaveEmail,
  generateEmailReply,
} from './email-helpers.js';

// Lead detection pipeline modules
import { detectEmailSource, getEmailHeaders, PLATFORM_DOMAINS } from './lead-detection/source-detector.js';
import { parseLead }                          from './lead-detection/platform-parsers.js';
import { extractReferrerName }                from './lead-detection/referral-detector.js';
import { triageEmail }                        from './lead-detection/triage.js';
import { reviewFingerprint } from './lead-detection/review-pattern.js';
import { classifyLeadWithAi, aiAvailable }    from './lead-detection/ai-classifier.js';
import { detectContactPreference, mergeContactPreference } from './lead-detection/contact-preference.js';
import {
  shouldMarkUnverified,
  shouldTryAiFallback,
  describeConfidence,
  computeConfidence,
} from './lead-detection/confidence-scorer.js';
import { chooseOutreachChannel } from './outreach-channel.js';

/*
|--------------------------------------------------------------------------
| Plain-text extraction
|--------------------------------------------------------------------------
*/

/**
 * Recursively extracts plain text from a Gmail-style payload.
 * Prefers text/plain parts; falls back to stripped HTML.
 *
 * @param {object} payload - Gmail message payload
 * @returns {string|null}
 */
export function extractPlainText(payload) {
  // Direct body
  if (payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64').toString('utf8');
  }

  if (payload.parts) {
    // Prefer text/plain
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return Buffer.from(part.body.data, 'base64').toString('utf8');
      }
      if (part.parts) {
        const nested = extractPlainText(part);
        if (nested) return nested;
      }
    }

    // Fallback: strip HTML
    for (const part of payload.parts) {
      if (part.mimeType === 'text/html' && part.body?.data) {
        const html = Buffer.from(part.body.data, 'base64').toString('utf8');
        return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      }
    }
  }

  return null;
}

/*
|--------------------------------------------------------------------------
| checkEmails — main pipeline orchestrator
|--------------------------------------------------------------------------
*/

const PLATFORM_SOURCES = Object.keys(PLATFORM_DOMAINS);
const ALL_PLATFORM_DOMAINS = Object.values(PLATFORM_DOMAINS).flat();

/** Values the leads.source enum accepts (db/schema.js sourceEnum). */
const DB_SOURCES = new Set(['zillow', 'realtor', 'referral', 'email', 'unknown', 'streeteasy']);

/** Cap on AI calls per batch, so a first mailbox sync cannot fan out into hundreds of requests. */
export const MAX_AI_CALLS_PER_BATCH = 10;

/** AI must be at least this sure that an uncertain email is NOT a lead before it is dropped. */
const AI_REJECT_CONFIDENCE = 0.6;
/** AI must be at least this sure that an uncertain email IS a lead before it can skip agent review. */
const AI_ACCEPT_CONFIDENCE = 0.8;

function nationalPhone(e164) {
  if (!e164) return null;
  return e164.startsWith('+1') && e164.length === 12 ? e164.slice(2) : e164;
}

function isBlockedLeadEmail(address, agentEmails) {
  if (!address) return false;
  const lower = address.toLowerCase();
  const domain = lower.split('@')[1] ?? '';
  return agentEmails.includes(lower) ||
    ALL_PLATFORM_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

function finalSourceFor({ platform, isReferral, ai, leadIsSender }) {
  if (platform) return DB_SOURCES.has(platform) ? platform : 'unknown';
  if (isReferral || ai?.source === 'referral') return 'referral';
  if (ai && DB_SOURCES.has(ai.source)) return ai.source;
  if (leadIsSender || ai?.source === 'direct') return 'email';
  return 'unknown';
}

/**
 * checkEmails(emails, options)
 * ----------------------------
 * Processes an array of normalized email objects through the full
 * lead detection pipeline.
 *
 * Each email must have:
 *   - payload.headers: Array<{name, value}>
 *   - payload.bodyText: string (optional pre-extracted body)
 *   - id: string (Gmail message ID)
 *
 * @param {object[]} emails
 * @param {object}   [options]
 * @param {string[]} [options.agentEmails] - the mailbox owner's addresses; their own mail is never a lead
 * @param {boolean}  [options.useAi=true]  - allow AI classification for uncertain emails
 * @returns {Promise<object[]>} detected leads ready for checkDuplicates()
 */
export async function checkEmails(emails, { agentEmails = [], useAi = true, rejectedPatterns = new Set() } = {}) {
  const results = [];
  const agents = [...new Set(agentEmails.filter(Boolean).map((a) => a.toLowerCase()))];
  let aiCalls = 0;

  for (const email of emails) {
    try {
      // ── Extract headers and body ─────────────────────────────────────────
      const headers = getEmailHeaders(email);
      const body    = email.payload?.bodyText ?? extractPlainText(email.payload);

      if (!body) {
        console.log(`[checkEmails] Skipping email ${email.id} — no body text`);
        continue;
      }

      // ── STAGE 1: Platform detection ──────────────────────────────────────
      const { source: detectedSource } = detectEmailSource(email);
      const outerPlatform = PLATFORM_SOURCES.includes(detectedSource) ? detectedSource : null;

      // ── STAGE 2: Triage ──────────────────────────────────────────────────
      const triage = triageEmail(email, { body, agentEmails: agents, platform: outerPlatform });
      if (triage.verdict === 'not_lead') {
        console.log(`[checkEmails] Skipping email ${email.id} — not a lead (${triage.reasons.join('; ')})`);
        continue;
      }
      const { platform, referral: referralResult, effective } = triage;

      // ── STAGE 3 & 4: Platform-specific parsing + confidence ─────────────
      const parseHeaders = { ...headers, from: effective.from, subject: effective.subject };
      let parseResult = parseLead(platform ?? 'unknown', effective.body, parseHeaders, {
        senderIsLead: triage.leadIsSender,
      });
      if (isBlockedLeadEmail(parseResult.leadEmail, agents)) {
        parseResult = { ...parseResult, leadEmail: null };
        parseResult.confidence = computeConfidence(parseResult);
      }

      console.log(`[checkEmails] Email ${email.id}: triage=${triage.verdict} platform=${platform ?? 'none'} parse confidence=${parseResult.confidence} (${describeConfidence(parseResult.confidence)}) referral=${referralResult.isReferral}`);

      // ── STAGE 5: AI classification (uncertain or incomplete only) ───────
      const needsAi = triage.verdict === 'uncertain' ||
        shouldTryAiFallback(parseResult.confidence) ||
        (!parseResult.leadEmail && !parseResult.leadPhone);
      let ai = null;
      if (needsAi && useAi && aiAvailable && aiCalls < MAX_AI_CALLS_PER_BATCH) {
        aiCalls++;
        try {
          ai = await classifyLeadWithAi({
            from: effective.from,
            subject: effective.subject,
            body: effective.body,
            agentEmails: agents,
            hints: triage.reasons,
            blockedDomains: ALL_PLATFORM_DOMAINS,
          });
        } catch (err) {
          console.error(`[checkEmails] AI classification failed for email ${email.id}:`, err.status ?? err.name);
        }
      }

      let verdict = triage.verdict;
      if (ai) {
        if (verdict === 'uncertain') {
          if (!ai.isLead && ai.confidence >= AI_REJECT_CONFIDENCE) {
            console.log(`[checkEmails] Skipping email ${email.id} — AI: not a lead (${ai.reasons.join('; ')})`);
            continue;
          }
          if (ai.isLead && ai.confidence >= AI_ACCEPT_CONFIDENCE) verdict = 'lead';
        } else if (!ai.isLead && ai.confidence >= AI_ACCEPT_CONFIDENCE) {
          // Deterministic rules and AI disagree: keep the lead, but for review.
          verdict = 'uncertain';
        }

        // Platform parsers are precise, so they win; for everything else a
        // confident AI reading beats "first address in the body".
        const aiFirst = !platform && ai.isLead && ai.confidence >= AI_REJECT_CONFIDENCE;
        const pick = (detValue, aiValue) => (aiFirst ? (aiValue ?? detValue) : (detValue ?? aiValue)) ?? null;
        parseResult = {
          leadName:        pick(parseResult.leadName, ai.name),
          leadEmail:       pick(parseResult.leadEmail, ai.email),
          leadPhone:       pick(parseResult.leadPhone, nationalPhone(ai.phone)),
          propertyAddress: pick(parseResult.propertyAddress, ai.propertyReference),
          sourceId:        parseResult.sourceId ?? null,
          senderPlatform:  parseResult.senderPlatform,
          rawFields:       { ...parseResult.rawFields, ai: { ...ai, contactPreference: undefined } },
        };
        parseResult.confidence = computeConfidence(parseResult);
      }

      // ── Skip if we still have no contact info ────────────────────────────
      if (!parseResult.leadEmail && !parseResult.leadPhone) {
        console.warn(`[checkEmails] Email ${email.id}: no contact info found after all parsing stages — skipping`);
        continue;
      }

      const isReferral = Boolean(referralResult.isReferral || (ai?.isLead && ai.source === 'referral'));
      const finalSource = finalSourceFor({ platform, isReferral, ai, leadIsSender: triage.leadIsSender });

      // ── STAGE 6: Status ─────────────────────────────────────────────────
      // Uncertain emails, referrals and low-confidence parses wait for the
      // agent; nothing is sent to an unverified lead.
      const requiresVerification =
        verdict !== 'lead' ||
        isReferral ||
        shouldMarkUnverified(parseResult.confidence);
      const fingerprint = reviewFingerprint(email, triage);
      if (requiresVerification && fingerprint && rejectedPatterns.has(fingerprint.pattern)) continue;

      const referredBy = isReferral
        ? (extractReferrerName(effective.body) ?? ai?.referredBy ?? null)
        : null;

      const contactPreference = mergeContactPreference(
        detectContactPreference(effective.body),
        ai?.contactPreference,
      );

      const detection = {
        reviewFingerprint: fingerprint,
        verdict,
        triageVerdict: triage.verdict,
        reasons: [...triage.reasons, ...(ai ? ai.reasons.map((r) => `AI: ${r}`) : [])],
        platform: platform ?? null,
        forwardedBy: triage.forwardedBy,
        leadIsSender: triage.leadIsSender,
        parseConfidence: parseResult.confidence,
        ai: ai ? { isLead: ai.isLead, confidence: ai.confidence, source: ai.source, intent: ai.intent, dropped: ai.dropped } : null,
        aiSkipped: needsAi && !ai ? (useAi && aiAvailable ? 'unavailable_or_capped' : 'disabled') : null,
        intent: ai?.intent ?? null,
        propertyReference: parseResult.propertyAddress ?? null,
        contactPreference,
      };

      results.push({
        // Lead contact info (actual lead, not platform sender)
        name:     parseResult.leadName,
        email:    parseResult.leadEmail?.toLowerCase() ?? null,
        phone:    parseResult.leadPhone,
        property: parseResult.propertyAddress,
        sourceId: parseResult.sourceId,

        // Classification
        source:      finalSource,
        askClient:   requiresVerification,  // true → status = "unverified"
        isReferral,
        referredBy,
        leadIsSender: triage.leadIsSender,
        contactPreference,
        detection,

        // Metadata for correction logging and debugging
        subject:          headers.subject,
        from:             headers.from,
        gmailMessageId:   email.id ?? null,
        parseConfidence:  parseResult.confidence,
        referralScore:    referralResult.referralScore,
        matchedSignals:   referralResult.matchedSignals,
        rawFields:        parseResult.rawFields,
      });

    } catch (err) {
      console.error(`[checkEmails] Unexpected error processing email ${email.id}:`, err);
    }
  }

  return results;
}

/*
|--------------------------------------------------------------------------
| Property matching
|--------------------------------------------------------------------------
*/

/**
 * tokenize(str)
 * Splits a string into lowercase word/number tokens.
 */
function tokenize(str) {
  return str.toLowerCase().match(/\w+/g) ?? [];
}

/**
 * matchProperty(parsedPropertyStr, openProperty)
 * -----------------------------------------------
 * Tries to match a parsed lead's property string against one of the
 * agent's open properties.
 *
 * Matching strategies (any one is sufficient):
 *   1. ID match: source + externalId both match (object input only)
 *   2. Substring match: address contains the needle or vice versa
 *   3. Token match: every token in the needle appears in the address
 *
 * @param {string|object} parsedPropertyStr
 * @param {object}        openProperty
 * @returns {object|null} - the matched property, or null
 */
export function matchProperty(parsedPropertyStr, openProperty) {
  if (!parsedPropertyStr) return null;

  // Object input: try ID-based match first
  if (typeof parsedPropertyStr === 'object') {
    if (
      parsedPropertyStr.source     != null &&
      parsedPropertyStr.externalId != null &&
      parsedPropertyStr.source     === openProperty.source &&
      parsedPropertyStr.externalId === openProperty.externalId
    ) {
      return openProperty;
    }
    return null;
  }

  // String input: address-based matching
  const needle = parsedPropertyStr.toLowerCase();
  if (!needle) return null;

  const addr = `${openProperty.addressLine1} ${openProperty.addressLine2 ?? ''}`.toLowerCase().trim();

  // Strategy 1: substring match
  if (addr.includes(needle) || needle.includes(addr)) return openProperty;

  // Strategy 2: every token in the needle exists in the address tokens
  const addrTokens   = new Set(tokenize(addr));
  const needleTokens = tokenize(needle);

  if (needleTokens.length > 0 && needleTokens.every((t) => addrTokens.has(t))) {
    return openProperty;
  }

  return null;
}

/*
|--------------------------------------------------------------------------
| Duplicate detection
|--------------------------------------------------------------------------
*/

/**
 * checkDuplicates(parsedLeads, user)
 * -----------------------------------
 * Filters out leads that already exist in the database.
 * Deduplication is scoped per property:
 *   - If a lead matched a property, it's only a duplicate if the same
 *     email/phone already exists for THAT property.
 *   - If no property matched, dedup is global across null-property leads.
 *
 * @param {object[]} parsedLeads
 * @param {object}   user
 * @returns {Promise<Array<{parsedLead, propertyId}>>}
 */
export async function checkDuplicates(parsedLeads, user) {
  // Fetch all open properties for this user
  const openProperties = await db
    .select()
    .from(properties)
    .where(and(
      eq(properties.userId, user.id),
      eq(properties.status, 'open'),
    ));

  // Fetch every existing lead for this user. All statuses count: a 'ready',
  // 'unverified' or archived lead writing again is not a new lead.
  let existingLeads;
  try {
    const result = await db
      .select()
      .from(leads)
      .where(eq(leads.userId, user.id));
    existingLeads = Array.isArray(result) ? result : [];
  } catch (error) {
    console.error('[checkDuplicates] Error fetching existing leads:', error);
    existingLeads = [];
  }

  const phoneKey = (value) => (value ? smsNumber(String(value)) ?? String(value).toLowerCase() : null);

  // Build a Map: propertyId (or null) → { emails: Set, phones: Set }
  const existingByProperty = new Map();
  const knownEmails = new Set();
  for (const l of existingLeads) {
    const key = l.propertyId ?? null;
    if (!existingByProperty.has(key)) {
      existingByProperty.set(key, { emails: new Set(), phones: new Set() });
    }
    const bucket = existingByProperty.get(key);
    if (l.email) {
      bucket.emails.add(l.email.toLowerCase());
      knownEmails.add(l.email.toLowerCase());
    }
    if (l.phone) bucket.phones.add(phoneKey(l.phone));
  }

  const newLeads = [];

  for (const parsedLead of parsedLeads) {
    const leadEmail = parsedLead.email?.toLowerCase() ?? null;
    const leadPhone = phoneKey(parsedLead.phone);

    if (!leadEmail && !leadPhone) {
      console.warn('[checkDuplicates] Lead has no contact info — skipping.');
      continue;
    }

    // Mail written by an existing contact (not a platform notice or a
    // referral about someone else) belongs to that contact's conversation.
    if (parsedLead.leadIsSender && leadEmail && knownEmails.has(leadEmail)) {
      console.log('[checkDuplicates] Email from an existing contact — not a new lead.');
      continue;
    }

    // Try to match to an open property
    let matchedPropertyId = null;
    for (const property of openProperties) {
      const matched = matchProperty(parsedLead.property, property);
      if (matched) {
        matchedPropertyId = matched.id;
        break;
      }
    }

    const key = matchedPropertyId ?? null;
    if (!existingByProperty.has(key)) {
      existingByProperty.set(key, { emails: new Set(), phones: new Set() });
    }

    const bucket = existingByProperty.get(key);

    if (
      (leadEmail && bucket.emails.has(leadEmail)) ||
      (leadPhone && bucket.phones.has(leadPhone))
    ) {
      console.log(`[checkDuplicates] Duplicate skipped for property ${key}.`);
      continue;
    }

    newLeads.push({ parsedLead, propertyId: matchedPropertyId });

    // Track within this batch to avoid double-inserting
    if (leadEmail) {
      bucket.emails.add(leadEmail);
      if (parsedLead.leadIsSender) knownEmails.add(leadEmail);
    }
    if (leadPhone) bucket.phones.add(leadPhone);
  }

  return newLeads;
}

/*
|--------------------------------------------------------------------------
| Initial outreach
|--------------------------------------------------------------------------
*/

/**
 * sendInitialSms(lead, message, agentInfo)
 * -----------------------------------------
 * Sends an initial outbound SMS to a newly created lead.
 * If no message is provided, generates one via AI.
 *
 * @param {object}      lead
 * @param {string|null} message - optional manual message
 * @param {{ name: string, email: string|null, phone: string|null, brokerage: string|null }|null} agentInfo
 */
export async function sendInitialSms(lead, message = null, agentInfo = null) {
  const phone = smsNumber(lead.phone);
  if (!phone) throw new Error('Invalid SMS recipient.');
  const conversation = await findOrCreateSmsConversation(lead, phone);

  let reply;
  if (!message) {
    const obj = await generateSmsReply(lead, conversation, '', null, [], [], agentInfo);
    reply = obj.reply;
  } else {
    reply = message;
  }

  // Guard: AI may return null on failure. Don't send empty SMS.
  if (!reply) throw new Error('Could not generate an SMS.');
  if (conversation.optedOut || conversation.status === 'opted_out') throw new Error('Lead opted out of SMS.');

  const delivery = await sendConversationSms(conversation, lead.userId, reply);
  if (delivery.status !== 201) throw new Error('SMS delivery failed.');
}

/**
 * sendInitialEmail(lead, agentEmail, oauthRefreshToken, message, subject, agentInfo)
 * -----------------------------------------------------------------------------------
 * Sends an initial outbound email to a newly created lead.
 * If no message/subject is provided, generates them via AI.
 *
 * @param {object}      lead
 * @param {string}      agentEmail
 * @param {string}      oauthRefreshToken
 * @param {string|null} message  - optional manual body
 * @param {string|null} subject  - optional manual subject
 * @param {{ name: string, email: string|null, phone: string|null, brokerage: string|null }|null} agentInfo
 */
export async function sendInitialEmail(lead, agentEmail, oauthRefreshToken, message = null, subject = null, agentInfo = null, mailbox = null) {
  const conversation = await findOrCreateEmailConversation(
    lead.id,
    agentEmail,
    [lead.email],
    null,
    null,
    null,
    mailbox?.id,
  );

  let msg;
  let sub;

  if (!message || !subject) {
    const generated = await generateEmailReply(lead, conversation, null, '', null, [], [], agentInfo);
    msg = generated.body;
    sub = generated.subject;
  } else {
    msg = message;
    sub = subject;
  }

  // Guard: AI may return body=null on failure. Don't send empty email.
  if (!msg || !sub) throw new Error('Could not generate an email.');
  if (conversation.optedOut || conversation.status === 'opted_out') throw new Error('Lead opted out of email.');

  await sendAndSaveEmail(
    oauthRefreshToken,
    agentEmail,
    lead.email,
    sub,
    msg,
    conversation.id,
    null,
    null,
    mailbox,
  );
}

/**
 * loadOutreachContext(lead, cache)
 * Loads what chooseOutreachChannel() needs beyond the lead row: the agent's
 * onboarding preference (cached per agent) and the lead's conversations.
 */
async function loadOutreachContext(lead, cache) {
  if (!cache.has(lead.userId)) {
    const [onboarding] = await db.select().from(userOnboarding).where(eq(userOnboarding.userId, lead.userId)).limit(1);
    cache.set(lead.userId, onboarding?.contactMethod ?? 'mix');
  }
  const leadConversations = await db.select().from(conversations).where(eq(conversations.leadId, lead.id));
  return { agentPreference: cache.get(lead.userId), conversations: Array.isArray(leadConversations) ? leadConversations : [] };
}

/**
 * recordOutreachDecision(leadId, decision)
 * Stores the channel decision and its reason on the lead for display/audit.
 */
export async function recordOutreachDecision(leadId, decision) {
  try {
    await db.update(leads)
      .set({ outreachDecision: { ...decision, decidedAt: new Date().toISOString() } })
      .where(eq(leads.id, leadId));
  } catch (err) {
    console.error(`[outreach] Could not record the channel decision for lead ${leadId}:`, err.code ?? err.name);
  }
}

/**
 * sendInitialMessages(leads, agentEmail, oauthRefreshToken, message, subject, agentInfo, mailbox)
 * ------------------------------------------------------------------------------------------------
 * Sends the initial outreach message to each newly inserted lead, on the
 * channel chooseOutreachChannel() picks (SMS, email, a call task, or nothing
 * for opted-out leads). The decision and its reason are stored on the lead.
 *
 * @param {object[]}    leads
 * @param {string}      agentEmail
 * @param {string}      oauthRefreshToken
 * @param {string|null} message  - optional manual message (SMS body or email body)
 * @param {string|null} subject  - optional manual email subject
 * @param {{ name: string, email: string|null, phone: string|null, brokerage: string|null }|null} agentInfo
 * @param {object|null} mailbox
 * @returns {Promise<Array<{ leadId: number, channel: string|null, code: string, reason: string, sent: boolean }>>}
 */
export async function sendInitialMessages(leads, agentEmail, oauthRefreshToken, message = null, subject = null, agentInfo = null, mailbox = null) {
  if (process.env.AUTOMATIC_OUTREACH !== 'true') return [];
  const outcomes = [];
  const preferenceCache = new Map();
  for (const lead of leads) {
    let decision = null;
    try {
      const context = await loadOutreachContext(lead, preferenceCache);
      decision = chooseOutreachChannel({
        lead,
        agentPreference: context.agentPreference,
        smsAvailable: smsConfigured,
        emailAvailable: Boolean(agentEmail && (oauthRefreshToken || mailbox)),
        conversations: context.conversations,
      });
      await recordOutreachDecision(lead.id, decision);
      console.log(`[sendInitialMessages] Lead ${lead.id}: channel=${decision.channel ?? 'none'} (${decision.code})`);

      if (decision.channel === 'sms') {
        await sendInitialSms(lead, message, agentInfo);
      } else if (decision.channel === 'email') {
        await sendInitialEmail(lead, agentEmail, oauthRefreshToken, message, subject, agentInfo, mailbox);
      } else if (decision.channel === 'phone') {
        await db.insert(leadTasks).values({ leadId: lead.id, title: `Call ${lead.name ?? 'lead'}: ${decision.reason}` });
      }
      outcomes.push({ leadId: lead.id, ...decision, sent: Boolean(decision.channel) });
    } catch (err) {
      console.error(`[sendInitialMessages] Failed to send to lead ${lead.id}:`, err.message ?? err);
      outcomes.push({ leadId: lead.id, ...(decision ?? { channel: null, code: 'error', reason: 'Delivery failed.' }), sent: false });
    }
  }
  return outcomes;
}
