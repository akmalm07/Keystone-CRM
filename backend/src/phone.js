import 'dotenv/config'

import twilio from 'twilio';
import Telnyx from 'telnyx';
import { smsNumber } from './validation.js';


export const twilioClient = process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_API_KEY_SID && process.env.TWILIO_API_KEY_SECRET ? twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_API_KEY_SID,     
  process.env.TWILIO_API_KEY_SECRET, 
) : null;


export const telnyx = process.env.TELNYX_API_KEY ? new Telnyx({ apiKey: process.env.TELNYX_API_KEY }) : null;
export const passwordEmailConfigured = Boolean(process.env.TWILIO_API_KEY_SID && process.env.TWILIO_API_KEY_SECRET && process.env.TWILIO_FROM_EMAIL);
export const smsOwnerEmail = process.env.SMS_OWNER_EMAIL?.trim().toLowerCase();
export const smsConfigured = Boolean(telnyx && process.env.TELNYX_PHONE_NUMBER && smsOwnerEmail);

export async function sendSMS(to, body) {
  try {
    if (!smsConfigured) throw new Error('SMS delivery is not configured');
    const recipient = smsNumber(to);
    if (!recipient) throw new Error('Invalid SMS recipient');
    const response = await telnyx.messages.send({
      from: process.env.TELNYX_PHONE_NUMBER,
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
  const response = await fetch(
  'https://comms.twilio.com/v1/Emails',
  {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: {
      'Content-Type': 'application/json',
      Authorization:
        'Basic ' +
        Buffer.from(
          `${process.env.TWILIO_API_KEY_SID}:${process.env.TWILIO_API_KEY_SECRET}`
        ).toString('base64'),
    },
    body: JSON.stringify({
      from: {
        address: process.env.TWILIO_FROM_EMAIL,
        name: 'CRM Bot',
      },
      to: [
        {
          address: email,
        },
      ],
      content: {
        subject: subject,
        html: html,
        text: text,
      },
    }),
  }
);

  if (!response.ok) throw new Error(`Password email provider returned ${response.status}`);
}
