ALTER TABLE authorized_signup_emails ADD COLUMN invite_digest text, ADD COLUMN invite_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS properties_user_id_idx ON properties (user_id);
CREATE INDEX IF NOT EXISTS leads_user_updated_idx ON leads (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS leads_phone_idx ON leads (phone);
CREATE INDEX IF NOT EXISTS conversations_lead_id_idx ON conversations (lead_id);
CREATE INDEX IF NOT EXISTS email_conversation_id_idx ON email (conversation_id);
CREATE INDEX IF NOT EXISTS sms_conversation_id_idx ON sms (conversation_id);
CREATE INDEX IF NOT EXISTS lead_notes_lead_id_idx ON lead_notes (lead_id);
CREATE INDEX IF NOT EXISTS lead_tasks_lead_id_idx ON lead_tasks (lead_id);
