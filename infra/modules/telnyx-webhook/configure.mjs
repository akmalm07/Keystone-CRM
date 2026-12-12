const key = process.env.TELNYX_API_KEY?.trim();
if (!key) throw new Error('Set TELNYX_API_KEY in the Terraform runner environment to configure the Telnyx profile.');

const profileId = process.env.TELNYX_MESSAGING_PROFILE_ID;
const webhookUrl = process.env.TELNYX_WEBHOOK_URL;
const profileUrl = new URL(`/v2/messaging_profiles/${encodeURIComponent(profileId)}`, 'https://api.telnyx.com');
const response = await fetch(profileUrl, {
  method: 'PATCH',
  signal: AbortSignal.timeout(15000),
  redirect: 'error',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ webhook_url: webhookUrl, webhook_api_version: '2' }),
});
if (!response.ok) throw new Error(`Telnyx rejected the profile update (HTTP ${response.status}).`);
const { data } = await response.json();
if (data?.webhook_url !== webhookUrl || data?.webhook_api_version !== '2') {
  throw new Error('Telnyx did not confirm the requested v2 profile webhook.');
}
