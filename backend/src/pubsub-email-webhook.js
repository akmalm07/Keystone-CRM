import { Router } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { and, eq, sql } from 'drizzle-orm';
import { rejectedEmailPatterns } from './lead-detection/review-feedback.js';
import { db } from '../db/index.js';
import { users, oauthAccounts, leads, leadNotes, userOnboarding } from '../db/schema.js';
import { checkForLeadAndReply } from './email-helpers.js';
import {
  checkEmails,
  checkDuplicates,
  sendInitialMessages,
} from './pubsub-webhook-helpers.js';
import { isExpiredTokenError } from './gmail.js';
import { buildReconsentUrl } from './google-auth.js';

const googleOAuthClient = new OAuth2Client();

const pubsubEmailWebhook = Router();

const pubSubAudience = process.env.PUB_SUB_AUDIENCE;

/*
|--------------------------------------------------------------------------
| Helpers
|--------------------------------------------------------------------------
*/

async function verifyPubSubToken(token) {
  const ticket = await googleOAuthClient.verifyIdToken({
    idToken: token,
    audience: pubSubAudience,
  });

  return ticket.getPayload();
}

async function readNewEmails(oauth) {
  const oauth2Client = new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );

  oauth2Client.setCredentials({
    refresh_token: oauth.refreshToken,
  });

  const accessTokenResponse = await oauth2Client.getAccessToken();
  const accessToken = accessTokenResponse.token;

  const startHistoryId = oauth.lastHistoryId;

  if (!startHistoryId) {
    throw new Error('No stored historyId. Initialize it when creating the watch.');
  }

  const messageIds = new Set();
  let pageToken;
  let historyId;
  do {
    const params = new URLSearchParams({ startHistoryId, labelId: 'INBOX', historyTypes: 'messageAdded' });
    if (pageToken) params.set('pageToken', pageToken);
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/history?' + params, {
      headers: { Authorization: 'Bearer ' + accessToken },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Gmail history returned status ' + response.status);
    const data = await response.json();
    for (const record of data.history ?? []) {
      for (const added of record.messagesAdded ?? []) messageIds.add(added.message.id);
    }
    pageToken = data.nextPageToken;
    historyId = data.historyId;
  } while (pageToken);

  const emails = [];

  for (const messageId of messageIds) {
    const messageResponse = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}?format=full`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(10000),
      }
    );

    if (messageResponse.status === 404) continue;
    if (!messageResponse.ok) throw new Error('Gmail message returned status ' + messageResponse.status);
    const message = await messageResponse.json();
    if (!message.labelIds?.includes('SENT')) emails.push(message);
  }
  if (typeof historyId !== 'string' || !/^\d+$/.test(historyId)) throw new Error('Invalid Gmail history ID');
  return { emails, historyId };
}

/* Builds the agentInfo object expected by the AI reply pipeline.
 * Loads the user's name/email/phone and onboarding brokerage in parallel.
 * Returns null if the user can't be found (defensive — shouldn't happen).
 */
async function buildAgentInfo(userId) {
  const [agent, onboarding] = await Promise.all([
    db.select().from(users).where(eq(users.id, userId)).limit(1),
    db.select().from(userOnboarding).where(eq(userOnboarding.userId, userId)).limit(1),
  ]);

  if (!agent || agent.length === 0) return null;

  return {
    name:      agent[0].name,
    email:     agent[0].email,
    phone:     agent[0].phone || null,
    brokerage: (onboarding && onboarding.length > 0) ? onboarding[0].brokerage : null,
  };
}

/*
|--------------------------------------------------------------------------
| Routes
|--------------------------------------------------------------------------
*/

/* This route is called by Google Pub/Sub when a new Gmail message arrives
 * for a watched inbox. It verifies the Pub/Sub push token, reads new emails
 * via the Gmail History API, parses them for leads, deduplicates, inserts
 * new leads into the database, and sends an initial outreach message.
 * It also checks whether any incoming email is a reply from a known lead
 * and responds automatically via AI.
 *
 * Headers:
 *   Authorization: Bearer <Google-signed OIDC token>
 *
 * Request Body:
 *   {
 *     message: {
 *       data: string  // base64-encoded JSON: { emailAddress: string, historyId: string }
 *     }
 *   }
 *
 * Response:
 *   200 OK — always returned on success or graceful no-op
 *   401    — if the Pub/Sub token is invalid or the service account doesn't match
 *
 * Side Effects:
 *   - Updates lastHistoryId on the oauth_accounts record
 *   - Inserts new lead records into the leads table
 *   - For referral leads, also writes a "Referred by: ..." lead note for visibility
 *   - Creates conversation records and sends initial SMS or email outreach
 *   - Saves inbound lead reply emails and sends AI-generated threaded replies
 */
pubsubEmailWebhook.post('/gmail', async (req, res) => {
  const sender = process.env.GOOGLE_PUB_SUB_AUTH_SERVICE_ACCOUNT;
  if (!pubSubAudience || !sender) return res.sendStatus(503);
  const auth = req.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return res.sendStatus(401);
  try {
    const identity = await verifyPubSubToken(auth.slice(7));
    if (identity?.email !== sender || identity.email_verified !== true) return res.sendStatus(401);
  } catch {
    return res.sendStatus(401);
  }

  let pubSubMsgDecoded;
  try {
    pubSubMsgDecoded = JSON.parse(Buffer.from(req.body.message.data, 'base64').toString('utf8'));
    if (typeof pubSubMsgDecoded.emailAddress !== 'string') return res.sendStatus(400);
  } catch {
    return res.sendStatus(400);
  }

  try {
    const [oauthAcc] = await db
      .select()
      .from(oauthAccounts)
      .innerJoin(users, eq(oauthAccounts.userId, users.id))
      .where(and(eq(oauthAccounts.mailboxEmail, pubSubMsgDecoded.emailAddress.toLowerCase()), eq(oauthAccounts.provider, 'google')))
      .limit(1);

    if (!oauthAcc) {
      console.log('OAuth account not found for email:', pubSubMsgDecoded.emailAddress);
      return res.sendStatus(200); // Ignore unrecognized email
    }

    let result;
    try {
      result = await readNewEmails(oauthAcc.oauth_accounts);
    } catch (err) {
      if (isExpiredTokenError(err)) {
        // The stored refresh token is expired or revoked. We cannot redirect
        // from a Pub/Sub webhook, so log a clear message with the re-consent
        // URL and return 200 to prevent Pub/Sub from retrying indefinitely.
        console.error(
          `Refresh token expired for ${pubSubMsgDecoded.emailAddress}. ` +
          `User must re-authorize at: ${buildReconsentUrl()}`
        );
        return res.sendStatus(200);
      }
      throw err;
    }

    const { emails: rawEmails, historyId } = result;

    // Run both pipelines concurrently:
    //   1. New lead detection + initial outreach
    //   2. Lead reply detection + AI threaded response
    const [parsedLeads] = await Promise.all([
      checkEmails(rawEmails, {
        agentEmails: [oauthAcc.oauth_accounts.mailboxEmail, oauthAcc.users.email],
        rejectedPatterns: await rejectedEmailPatterns(oauthAcc.users.id),
      }),
      checkForLeadAndReply(
        rawEmails,
        oauthAcc.users.id,
        oauthAcc.oauth_accounts.mailboxEmail,
        oauthAcc.oauth_accounts.refreshToken,
        oauthAcc.oauth_accounts,
      ),
    ]);

    if (parsedLeads.length > 0) {
      const newLeads = await checkDuplicates(parsedLeads, oauthAcc.users);

      if (newLeads.length > 0) {
        // For platform leads (zillow, realtor, etc.), sourceId holds the listing ID.
        // For referral leads, sourceId holds the referrer's name (if extracted).
        // For direct/unknown leads, sourceId is null.
        const computeSourceId = (parsedLead) => {
          if (parsedLead.source === 'referral') {
            return parsedLead.referredBy ?? null;
          }
          return parsedLead.sourceId ?? null;
        };

        // Carry parsedLead alongside each inserted lead so indices stay aligned
        // after filtering out unverified leads below.
        const insertedLeads = await db
          .insert(leads)
          .values(
            newLeads.map(({ parsedLead, propertyId }) => ({
              propertyId:  propertyId ?? null,
              userId:      oauthAcc.users.id,
              name:        parsedLead.name  ?? null,
              email:       parsedLead.email ?? null,
              phone:       parsedLead.phone ?? null,
              source:      parsedLead.source,
              status:      parsedLead.askClient ? 'unverified' : 'active',
              aiEnabled:   parsedLead.askClient ? false : true,
              sourceId:    computeSourceId(parsedLead),
              detection:   parsedLead.detection ?? null,
            }))
          )
          .returning();

        // Pair each inserted lead with its original parsedLead before filtering
        // so that array indices remain aligned after removing unverified leads.
        const pairedLeads = insertedLeads.map((insertedLead, i) => ({
          insertedLead,
          parsedLead: newLeads[i].parsedLead,
        }));

        // For all referral leads (verified or not), write a note recording who
        // referred them. This gives the agent visibility during verification and
        // serves as a redundant record even though the canonical referrer is
        // now stored on lead.sourceId.
        for (const { insertedLead, parsedLead } of pairedLeads) {
          if (parsedLead.source === 'referral' && parsedLead.referredBy) {
            await db.insert(leadNotes).values({
              leadId: insertedLead.id,
              note:   `Referred by: ${parsedLead.referredBy}`,
            });
          }
        }

        const verifiedPairs = pairedLeads.filter(
          ({ insertedLead }) => insertedLead.status === 'active'
        );

        const verifiedLeads = verifiedPairs.map(({ insertedLead }) => insertedLead);

        // Build agentInfo so the AI's initial outreach uses real agent details
        // and never falls back to [Your Name] placeholders.
        const agentInfo = await buildAgentInfo(oauthAcc.users.id);

        await sendInitialMessages(
          verifiedLeads,
          oauthAcc.oauth_accounts.mailboxEmail,
          oauthAcc.oauth_accounts.refreshToken,
          null,   // message
          null,   // subject
          agentInfo,
          oauthAcc.oauth_accounts,
        );

        console.log('Gmail leads accepted:', verifiedLeads.length);
      }
    }

    await db.update(oauthAccounts).set({ lastHistoryId: historyId })
      .where(and(eq(oauthAccounts.id, oauthAcc.oauth_accounts.id),
        sql`${oauthAccounts.lastHistoryId}::numeric < ${historyId}::numeric`));
    return res.sendStatus(200);
  } catch (err) {
    console.error('Gmail ingestion failed:', err.code ?? err.message);
    return res.sendStatus(502);
  }
});

export default pubsubEmailWebhook;
