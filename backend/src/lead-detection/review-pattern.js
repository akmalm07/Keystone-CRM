import { createHash } from 'node:crypto';
import { parseAddress } from './triage.js';

const digest = value => createHash('sha256').update(value).digest('hex');

export function reviewFingerprint(email, triage) {
  const headers = email.payload?.headers ?? [];
  const field = name => headers.find(header => header.name?.toLowerCase() === name)?.value?.trim();
  const sender = parseAddress(triage.effective.from).email;
  const subject = triage.effective.subject?.toLowerCase().trim().replace(/\s+/g, ' ').replace(/\d+/g, '#');
  const list = !triage.isForward && field('list-id')?.toLowerCase();
  const id = field('message-id') || email.id;
  if (!id || !(list || sender && subject)) return null;
  return {
    pattern: digest(list ? 'list:' + list : JSON.stringify([sender, subject])),
    messageKey: digest(String(id)),
  };
}
