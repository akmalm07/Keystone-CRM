import { ConfidentialClientApplication } from '@azure/msal-node';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { oauthAccounts } from '../db/schema.js';

export const microsoftAvailable = Boolean(process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET && process.env.MICROSOFT_REDIRECT_URI);
export const microsoftMailScopes = ['https://graph.microsoft.com/Mail.ReadWrite', 'https://graph.microsoft.com/Mail.Send'];

export async function microsoftToken(parameters) {
  if (!microsoftAvailable) throw new Error('Microsoft is unavailable');
  const response = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      client_id: process.env.MICROSOFT_CLIENT_ID, client_secret: process.env.MICROSOFT_CLIENT_SECRET, ...parameters,
    }),
  });
  if (!response.ok) throw Object.assign(new Error('Microsoft token request failed'), { status: response.status });
  return response.json();
}

export async function graphRequest(token, path, { method = 'GET', body } = {}) {
  const url = new URL(path.startsWith('/') ? '/v1.0' + path : path, 'https://graph.microsoft.com');
  if (url.origin !== 'https://graph.microsoft.com' || !/^\/v1\.0\/me(?:\/|$)/.test(url.pathname)) {
    throw new Error('Invalid Microsoft Graph mailbox URL');
  }
  const response = await fetch(url.href, {
    method, redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + token, Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
      ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw Object.assign(new Error('Microsoft Graph mailbox request failed'), { status: response.status });
  if (response.status === 202 || response.status === 204) return null;
  return response.json();
}

export async function refreshOutlook(account, database = db) {
  const { access_token: access, refresh_token: refresh } = await microsoftToken({
    grant_type: 'refresh_token', refresh_token: account.refreshToken,
    scope: [...microsoftMailScopes, 'offline_access'].join(' '),
  });
  if (!access) throw new Error('Microsoft access token missing');
  if (refresh) {
    await database.update(oauthAccounts).set({ refreshToken: refresh }).where(and(
      eq(oauthAccounts.id, account.id), eq(oauthAccounts.refreshToken, account.refreshToken),
    ));
  }
  return access;
}

export async function sendOutlook(account, to, subject, body, replyTo) {
  const token = await refreshOutlook(account);
  const fields = { body: { contentType: 'text', content: body }, toRecipients: [{ emailAddress: { address: to } }] };
  const draft = replyTo
    ? await graphRequest(token, '/me/messages/' + encodeURIComponent(replyTo) + '/createReply', { method: 'POST', body: { message: fields } })
    : await graphRequest(token, '/me/messages', { method: 'POST', body: { ...fields, subject } });
  if (!draft?.id) throw new Error('Microsoft Graph draft ID missing');
  await graphRequest(token, '/me/messages/' + encodeURIComponent(draft.id) + '/send', { method: 'POST' });
  // Graph can return before the sent copy is available. The draft's immutable ID still identifies it.
  return { id: draft.id, threadId: draft.conversationId, internetMessageId: draft.internetMessageId };
}

export const msalClient = process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET ? new ConfidentialClientApplication({
  auth: {
    clientId: process.env.MICROSOFT_CLIENT_ID,
    clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
    authority: 'https://login.microsoftonline.com/common',
  },
}) : null;

export async function createOutlookAuthClient(refreshToken) {
  // MSAL does NOT expose a simple 'set refresh token' API like Google.
  // Instead we store the refresh token and exchange it for access tokens.

  const tokenResponse = await msalClient.acquireTokenByRefreshToken({
    refreshToken,
    scopes: ['Mail.Read'],
  });

  return {
    accessToken: tokenResponse.accessToken,
  };
}



async function outlookRequest(accessToken, path) {
  const response = await fetch(
    `https://graph.microsoft.com/v1.0/${path}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(await response.text());
  }

  return response.json();
}


export async function listMessages(accessToken, top = 10) {
  const data = await outlookRequest(
    accessToken,
    `me/messages?$top=${top}`
  );

  return data.value || [];
}



export async function getMessage(accessToken, messageId) {
  return outlookRequest(
    accessToken,
    `me/messages/${messageId}`
  );
}
