import {
  pgTable,
  serial,
  integer,
  text,
  pgEnum,
  boolean,
  timestamp,
  jsonb,
  check,
  uniqueIndex,
  primaryKey,
  numeric,
} from 'drizzle-orm/pg-core';

import { sql } from 'drizzle-orm';

/*
|--------------------------------------------------------------------------
| Enums
|--------------------------------------------------------------------------
*/

export const providerEnum = pgEnum('provider', ['google', 'microsoft']);

export const convoTypeEnum = pgEnum('conversation_type', ['sms', 'email']);

export const messageDirection = pgEnum('message_direction', ['inbound', 'outbound']);

export const propertyStatusEnum = pgEnum('property_status', ['draft', 'open', 'pending_deletion', 'archived']);

export const entityTypeEnum = pgEnum('entity_type', ['lead', 'conversation', 'email', 'sms', 'task', 'property', 'custom']);

// Consolidated source enum — used by both leads and properties.
// 'referral' = lead came in via a personal referral from an existing contact.
export const sourceEnum = pgEnum('source_type', ['zillow', 'realtor', 'referral', 'email', 'unknown', 'streeteasy']);

export const authorizedSignupEmails = pgTable('authorized_signup_emails', {
  inviteDigest: text('invite_digest'),
  inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
  email: text('email').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const propertySourceEnum = pgEnum('property_source_type', ['zillow', 'realtor', 'listing' ]);

export const userSourceEnum = pgEnum('user_source', ['google', 'microsoft', 'manual']);

export const conversationStatus = pgEnum('conversation_status', ['active', 'cold', 'converted', 'not_interested', 'opted_out']);

// Status of a lead in the CRM lifecycle.
//   active          — lead is being worked, normal outreach continues
//   ready           — AI detected the lead is ready to book an appointment
//   archived        — lead is no longer active but kept for records
//   pending_deletion — lead is scheduled for deletion
export const leadStatusEnum = pgEnum('lead_status', ['unverified', 'active', 'ready', 'archived', 'pending_deletion']);

// How many leads the agent handles per month.
export const leadsPerMonthEnum = pgEnum('leads_per_month', ['0_25', '25_50', '50_100', '100_plus']);

// Preferred first-contact channel.
export const contactMethodEnum = pgEnum('contact_method', ['sms', 'email', 'phone', 'mix']);

// Team size.
export const teamSizeEnum = pgEnum('team_size', ['just_me', '2_5', '6_20', '20_plus']);

export const contactTypeEnum = pgEnum('contact_type', ['sms', 'email', 'off', 'both']);

/*
|--------------------------------------------------------------------------
| Users
|--------------------------------------------------------------------------
*/

export const users = pgTable('users', {
  sessionVersion: integer('session_version').default(0).notNull(),
  id: serial('id').primaryKey(),

  email: text('email')
    .notNull()
    .unique(),

  onboardComplete: boolean('onboard_complete')
    .notNull()
    .default(false),

  emailConfirmed: boolean('email_confirmed')
    .default(false)
    .notNull(),

  name: text('name')
    .notNull(),

  newLeadNotify: contactTypeEnum('notify_new_lead')
    .default('off')
    .notNull(),
  newMessageReplyNotify: contactTypeEnum('notify_new_message')
    .default('off')
    .notNull(),
  weeklySummeryNotify: contactTypeEnum('notify_weekly_summery')
    .default('off')
    .notNull(),

  phone: text('phone'),
  notificationPhoneVerifiedAt: timestamp('notification_phone_verified_at', { withTimezone: true }),

  // bcrypt hash of the user's password, if null, users authenticated through google
  passwordHash: text('password_hash'),

  source: userSourceEnum('source'),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});

/*
|--------------------------------------------------------------------------
| OAuth Accounts
|--------------------------------------------------------------------------
*/

export const oauthAccounts = pgTable('oauth_accounts', {
  id: serial('id').primaryKey(),

  userId: integer('user_id')
    .references(() => users.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  provider: providerEnum('provider')
    .notNull(),

  providerUserId: text('provider_user_id')
    .notNull(),

  refreshToken: text('refresh_token')
    .notNull(),

  mailboxEmail: text('mailbox_email'),
  connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),

  // Gmail-specific — null for Microsoft accounts.
  gmailWatchExpiration: timestamp('gmail_watch_expiration', {
    withTimezone: true,
  }),

  // Gmail-specific — null for Microsoft accounts.
  lastHistoryId: text('last_history_id'),

  // Outlook-specific — null for Google accounts.
  lastDeltaLink: text('last_delta_link'),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});

export const oauthIdentities = pgTable('oauth_identities', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: providerEnum('provider').notNull(),
  providerUserId: text('provider_user_id').notNull(),
}, table => [uniqueIndex('oauth_identities_provider_provider_user_id_key').on(table.provider, table.providerUserId)]);

/*
|--------------------------------------------------------------------------
| User Onboarding
|--------------------------------------------------------------------------
*/

export const userOnboarding = pgTable('user_onboarding', {
  id: serial('id').primaryKey(),

  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(), // one onboarding record per user

  // ── Step 1: Profile ──────────────────────────────────────────────────────
  brokerage: text('brokerage').notNull(),                        // optional free text
  primaryMarket: text('primary_market'),               // city, state, or zip
  leadsPerMonth: leadsPerMonthEnum('leads_per_month'), // 0-25 | 25-50 | 50-100 | 100+

  // ── Step 2: Lead Sources ─────────────────────────────────────────────────
  // Array of selected sources, e.g. ["zillow", "facebook_ads", "referrals"]
  leadSources: jsonb('lead_sources').notNull().default(sql`'[]'::jsonb`),
  // Free-text "Other" source (max 50 chars enforced in application layer)
  leadSourceOther: text('lead_source_other'),

  // ── Step 3: Contact Preference ───────────────────────────────────────────
  contactMethod: contactMethodEnum('contact_method')
    .notNull(),

  // ── Step 4: Team Size ────────────────────────────────────────────────────
  teamSize: teamSizeEnum('team_size'),

  // ── Step 5: Biggest Challenge ────────────────────────────────────────────
  biggestChallenge: text('biggest_challenge'),

  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),

  completedAt: timestamp('completed_at', { withTimezone: true })
    .notNull(),

  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/*
|--------------------------------------------------------------------------
| Properties
|--------------------------------------------------------------------------
*/

export const properties = pgTable('properties', {
  id: serial('id').primaryKey(),

  // Every property must belong to a user (the agent who owns it).
  userId: integer('user_id')
    .references(() => users.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  status: propertyStatusEnum('status')
    .notNull(),

  addressLine1: text('address_line_1')
    .notNull(),

  addressLine2: text('address_line_2'),

  // Nullable — may not be available when a property is auto-created from a lead email.
  description: text('description'),

  // ── Property details ─────────────────────────────────────────────────────
  // Nullable — may not be available when auto-created from a lead email.
  price:     numeric('price',     { precision: 12, scale: 2 }),
  bedrooms:  integer('bedrooms'),
  bathrooms: numeric('bathrooms', { precision: 4,  scale: 1 }), // allows 2.5 baths
  sqft:      integer('sqft'),

  deletionDate: timestamp('deletion_date', {
    withTimezone: true,
  }),

  source: propertySourceEnum('property_source')
  .default('listing')
  .notNull(),

  externalId: text('external_id'),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});

/*
|--------------------------------------------------------------------------
| Leads
|--------------------------------------------------------------------------
*/

export const leads = pgTable('leads', {
  id: serial('id').primaryKey(),

  // Nullable — a lead may come in without referencing a specific property.
  // An agent can assign it manually later.
  propertyId: integer('property_id')
    .references(() => properties.id, {
      onDelete: 'set null',
    }),

  userId: integer('user_id')
    .references(() => users.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  name: text('name'),

  email: text('email'),

  phone: text('phone'),

  source: sourceEnum('source')
    .notNull(),

  sourceId: text('source_id'),
  zapierDeliveryId: text('zapier_delivery_id'),

  // How email intake decided this was a lead: triage verdict, reasons, whether
  // the AI classifier ran and what it said, intent, and the contact
  // preference read from the inquiry ({ prefers, avoids, optOut }).
  detection: jsonb('detection'),

  // The last first-touch channel decision: { channel, code, reason, factors, decidedAt }.
  outreachDecision: jsonb('outreach_decision'),

  // Current lifecycle status of the lead.
  //   active          — normal outreach in progress
  //   ready           — AI flagged the lead as ready to book an appointment
  //   archived        — no longer active, kept for records
  //   pending_deletion — scheduled for deletion
  status: leadStatusEnum('status')
    .default('active')
    .notNull(),

  // Whether the AI is actively managing this lead's conversations.
  // true  = AI sends and responds automatically
  // false = agent handles all communication manually
  // This is a separate concern from lead status.
  aiEnabled: boolean('ai_enabled')
    .notNull()
    .default(true),

  // Set when status is 'pending_deletion'. The lead will be deleted on or after this date.
  deletionDate: timestamp('deletion_date', {
    withTimezone: true,
  }),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),

  updatedAt: timestamp('updated_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
}, table => [
  uniqueIndex('leads_zapier_delivery_unique').on(table.userId, table.source, table.zapierDeliveryId),
]);

/*
|--------------------------------------------------------------------------
| Conversations
|--------------------------------------------------------------------------
*/

export const conversations = pgTable('conversations', {
  id: serial('id').primaryKey(),
  mailboxId: integer('mailbox_id').references(() => oauthAccounts.id, { onDelete: 'set null' }),

  smsUserId: integer('sms_user_id').references(() => users.id, { onDelete: 'cascade' }),
  smsTelnyxNumber: text('sms_telnyx_number'),
  smsContactNumber: text('sms_contact_number'),

  leadId: integer('lead_id')
    .references(() => leads.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  type: convoTypeEnum('type')
    .notNull(),

  initialSender: jsonb('initial_sender')
    .notNull(),

  initialRecipient: jsonb('initial_recipient')
    .notNull(),

  externalThreadId: text('external_thread_id'),

  status: conversationStatus('status')
    .default('active')
    .notNull(),

  followupTime: timestamp('followup_time', {
    withTimezone: true,
  }),

  doNotContactUntil: timestamp('do_not_contact_until', {
    withTimezone: true,
  }),

  lastLeadMessageAt: timestamp('last_lead_message_at', {
    withTimezone: true,
  }),

  lastAgentMessageAt: timestamp('last_agent_message_at', {
    withTimezone: true,
  }),

  unansweredFollowups: integer('unanswered_followups')
    .default(0)
    .notNull(),

  optedOut: boolean('opted_out')
    .default(false)
    .notNull(),

  conversationState: jsonb('conversation_state'),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),

  updatedAt: timestamp('updated_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),

},
  (table) => [
    check(
      'initial_recipient_is_non_empty_array',
      sql`
        jsonb_typeof(${table.initialRecipient}) = 'array'
        AND jsonb_array_length(${table.initialRecipient}) > 0
      `
    ),
    check(
      'initial_sender_is_object',
      sql`
        jsonb_typeof(${table.initialSender}) = 'object'
      `
    ),
  ]
);

/*
|--------------------------------------------------------------------------
| Email
|--------------------------------------------------------------------------
*/

export const email = pgTable('email', {
  id: serial('id').primaryKey(),
  providerMessageId: text('provider_message_id'),

  conversationId: integer('conversation_id')
    .references(() => conversations.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  externalMessageId: text('external_message_id'),

  direction: messageDirection('direction')
    .notNull(),

  sender: jsonb('sender')
    .notNull(),

  inReplyTo: text('in_reply_to_id'),

  recipient: jsonb('recipient')
    .notNull(),

  cc: jsonb('cc')
    .notNull(),

  subject: text('subject'),

  body: text('body'),

  sentAt: timestamp('sent_at', {
    withTimezone: true,
  }),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
},
  (table) => [
    check(
      'recipient_is_non_empty_array',
      sql`
        jsonb_typeof(${table.recipient}) = 'array'
        AND jsonb_array_length(${table.recipient}) > 0
      `
    ),
    check(
      'cc_is_array',
      sql`
        jsonb_typeof(${table.cc}) = 'array'
      `
    ),
    check(
      'sender_is_object',
      sql`
        jsonb_typeof(${table.sender}) = 'object'
      `
    ),
  ]
);

/*
|--------------------------------------------------------------------------
| SMS
|--------------------------------------------------------------------------
*/

export const sms = pgTable('sms', {
  id: serial('id').primaryKey(),

  conversationId: integer('conversation_id')
    .references(() => conversations.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  externalMessageId: text('external_message_id'),

  direction: messageDirection('direction')
    .notNull(),

  body: text('body')
    .notNull(),

  sentAt: timestamp('sent_at', {
    withTimezone: true,
  }),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});

export const unassignedSms = pgTable('unassigned_sms', {
  externalMessageId: text('external_message_id').primaryKey(),
  telnyxNumber: text('telnyx_number').notNull(),
  contactNumber: text('contact_number').notNull(),
  body: text('body').notNull(),
  optedOut: boolean('opted_out').notNull().default(false),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

/*
|--------------------------------------------------------------------------
| Lead Notes
|--------------------------------------------------------------------------
*/

export const leadNotes = pgTable('lead_notes', {
  id: serial('id').primaryKey(),

  leadId: integer('lead_id')
    .references(() => leads.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  note: text('note')
    .notNull(),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});

/*
|--------------------------------------------------------------------------
| Lead Tasks
|--------------------------------------------------------------------------
*/

export const leadTasks = pgTable('lead_tasks', {
  id: serial('id').primaryKey(),

  leadId: integer('lead_id')
    .references(() => leads.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  title: text('title')
    .notNull(),

  completed: boolean('completed')
    .default(false)
    .notNull(),

  dueDate: timestamp('due_date', {
    withTimezone: true,
  }),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});

/*
|--------------------------------------------------------------------------
| Activity Log
|--------------------------------------------------------------------------
*/

export const activityLogs = pgTable('activity_logs', {
  id: serial('id').primaryKey(),

  leadId: integer('lead_id')
    .references(() => leads.id, {
      onDelete: 'cascade',
    })
    .notNull(),

  entityType: entityTypeEnum('entity_type')
    .notNull(),

  // No FK constraint — this is a polymorphic reference. The referenced table
  // is determined by entityType (e.g. entityType='email' → email table).
  entityId: integer('entity_id')
    .notNull(),

  metadata: jsonb('metadata')
    .notNull(),

  description: text('description'),

  createdAt: timestamp('created_at', {
    withTimezone: true,
  })
    .defaultNow()
    .notNull(),
});

export const confirmationCodes = pgTable(
  'confirmation_codes',
  {
    email: text('email')
      .notNull()
      .unique(),

    code: integer('code')
      .notNull(),

    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    emailIdx: uniqueIndex('confirmation_email_unique').on(table.email),

    confirmationCodeCheck: check(
      'confirmation_code_six_digits',
      sql`${table.code} >= 100000 AND ${table.code} <= 999999`
    ),
  })
);

/*
|--------------------------------------------------------------------------
| Lead Parse Corrections
|--------------------------------------------------------------------------
| Stores corrections made by agents to auto-parsed lead data.
| Used for future parser improvement and audit purposes.
| Populated by correction-logger.js whenever an agent edits a lead's
| name, email, phone, or source after it was auto-detected.
|
| changedFields and matchedSignals are stored as jsonb string arrays
| since drizzle-orm does not expose a native text[] column builder.
| Application layer always writes/reads these as string[].
*/

export const notificationPhoneChallenges = pgTable('notification_phone_challenges', {
  userId: integer('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  phone: text('phone').notNull(),
  codeDigest: text('code_digest').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
});

export const notificationDeliveries = pgTable('notification_deliveries', {
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  report: text('report').notNull(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  channel: text('channel').notNull(),
}, table => [primaryKey({ columns: [table.userId, table.report, table.windowStart, table.channel] })]);

export const emailLeadReviewFeedback = pgTable('email_lead_review_feedback', {
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  pattern: text('pattern').notNull(),
  messageKey: text('message_key').notNull(),
  accepted: boolean('accepted').notNull(),
}, table => [primaryKey({ columns: [table.userId, table.pattern, table.messageKey] })]);

export const leadParseCorrections = pgTable('lead_parse_corrections', {
  id: serial('id').primaryKey(),

  // FK to the lead that was corrected. Null-safe on cascade delete —
  // corrections are kept even if the lead is deleted for audit purposes,
  // so we use SET NULL rather than CASCADE.
  leadId: integer('lead_id')
    .references(() => leads.id, { onDelete: 'set null' }),

  // ── Raw email that was parsed ─────────────────────────────────────────────
  rawSubject: text('raw_subject'),
  rawBody:    text('raw_body'),
  rawFrom:    text('raw_from'),

  // ── What the parser originally detected ──────────────────────────────────
  detectedSource:     text('detected_source'),
  detectedName:       text('detected_name'),
  detectedEmail:      text('detected_email'),
  detectedPhone:      text('detected_phone'),
  // Stored as NUMERIC(4,3) — e.g. 0.750
  detectedConfidence: numeric('detected_confidence', { precision: 4, scale: 3 }),

  // ── What the agent corrected it to ───────────────────────────────────────
  correctedSource: text('corrected_source'),
  correctedName:   text('corrected_name'),
  correctedEmail:  text('corrected_email'),
  correctedPhone:  text('corrected_phone'),

  // ── Which fields were actually changed ────────────────────────────────────
  // Stored as a jsonb array of strings, e.g. ["name", "email"]
  changedFields: jsonb('changed_fields').notNull().default(sql`'[]'::jsonb`),

  // ── Parser metadata ───────────────────────────────────────────────────────
  // Semver string identifying which parser version produced the detected values.
  // Bump PARSER_VERSION in correction-logger.js when parsers change significantly.
  parserVersion: text('parser_version').notNull(),

  // Referral signals that fired during detection, e.g. ["my-friend", "referred-keyword"]
  // Stored as a jsonb array of strings.
  matchedSignals: jsonb('matched_signals').notNull().default(sql`'[]'::jsonb`),

  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});
