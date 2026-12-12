CREATE FUNCTION keystone_sms_number(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN btrim(value) !~ '^\+?[0-9(). -]+$' THEN NULL
    WHEN btrim(value) LIKE '+%' AND digits ~ '^[1-9][0-9]{6,14}$' THEN '+' || digits
    WHEN btrim(value) LIKE '+%' THEN NULL
    WHEN length(digits) = 10 THEN '+1' || digits
    WHEN digits ~ '^1[0-9]{10}$' THEN '+' || digits
  END
  FROM (SELECT regexp_replace(value, '[^0-9]', '', 'g') AS digits) normalized;
$$;

ALTER TABLE conversations
  ADD COLUMN sms_user_id integer REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN sms_telnyx_number text,
  ADD COLUMN sms_contact_number text;

UPDATE conversations AS c
SET sms_user_id = l.user_id,
    sms_telnyx_number = keystone_sms_number(c.initial_sender->>'phone'),
    sms_contact_number = coalesce(keystone_sms_number(c.initial_recipient->0->>'phone'), keystone_sms_number(l.phone))
FROM leads AS l
WHERE c.lead_id = l.id AND c.type = 'sms';

CREATE INDEX conversations_sms_user_idx ON conversations (sms_user_id);
CREATE INDEX conversations_sms_routing_idx ON conversations (sms_telnyx_number, sms_contact_number) WHERE type = 'sms';
CREATE INDEX leads_sms_contact_idx ON leads (keystone_sms_number(phone));

CREATE TABLE unassigned_sms (
  external_message_id text PRIMARY KEY,
  telnyx_number text NOT NULL,
  contact_number text NOT NULL,
  body text NOT NULL,
  opted_out boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX unassigned_sms_routing_idx ON unassigned_sms (telnyx_number, contact_number);
