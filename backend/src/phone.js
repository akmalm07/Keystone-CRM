import 'dotenv/config';

import Telnyx from 'telnyx';
import { smsNumber } from './validation.js';

const telnyxApiKey = process.env.TELNYX_API_KEY?.trim();
const telnyxFromEmail = process.env.TELNYX_FROM_EMAIL?.trim();
export const telnyx = telnyxApiKey ? new Telnyx({ apiKey: telnyxApiKey }) : null;
export const passwordEmailConfigured = Boolean(telnyxApiKey && telnyxFromEmail);
export const smsOwnerEmail = process.env.SMS_OWNER_EMAIL?.trim().toLowerCase();
export const telnyxNumber = smsNumber(process.env.TELNYX_PHONE_NUMBER);
export const smsConfigured = Boolean(telnyx && telnyxNumber && smsOwnerEmail);

export async function sendSMS(to, body) {
  try {
    if (!smsConfigured) throw new Error('SMS delivery is not configured');
    const recipient = smsNumber(to);
    if (!recipient) throw new Error('Invalid SMS recipient');
    const response = await telnyx.messages.send({
      from: telnyxNumber,
      to: recipient,
      text: body,
    });

    return {
      success: true,
      provider: 'telnyx',
      messageId: response.data.id,
      raw: response,
    };
  } catch (error) {
    console.error('Telnyx SMS failed:', error.status ?? error.name);

    return {
      success: false,
      provider: 'telnyx',
      error: error.message,
    };
  }
}

export async function sendEmail(email, subject, html, text = '') {
  if (!passwordEmailConfigured) throw new Error('Password email provider is not configured');
  const response = await fetch('https://api.telnyx.com/v2/email_messages', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${telnyxApiKey}`,
    },
    body: JSON.stringify({
      from: { email: telnyxFromEmail, name: 'Keystone CRM' },
      to: [email],
      subject,
      html_body: html,
      ...(text ? { text_body: text } : {}),
      tracking_settings: { open_tracking: false, click_tracking: false },
    }),
  });

  await response.body?.cancel();
  if (!response.ok) throw new Error(`Telnyx Email returned HTTP ${response.status}`);
}
