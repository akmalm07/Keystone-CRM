CREATE TABLE oauth_identities (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider provider NOT NULL,
  provider_user_id text NOT NULL,
  UNIQUE (provider, provider_user_id)
);

INSERT INTO oauth_identities (user_id, provider, provider_user_id)
SELECT a.user_id, a.provider, a.provider_user_id
FROM oauth_accounts AS a JOIN users AS u ON a.user_id = u.id
WHERE u.source::text = a.provider::text OR (a.provider = 'google' AND u.email_confirmed)
ORDER BY a.id
ON CONFLICT DO NOTHING;

ALTER TABLE oauth_accounts ADD COLUMN mailbox_email text,
  ADD COLUMN connected_at timestamptz NOT NULL DEFAULT now();
UPDATE oauth_accounts AS a SET mailbox_email = lower(u.email), connected_at = a.created_at
FROM users AS u WHERE a.user_id = u.id;
CREATE INDEX oauth_accounts_mailbox_email_idx ON oauth_accounts (provider, mailbox_email);

ALTER TABLE email ADD COLUMN provider_message_id text;
ALTER TABLE conversations ADD COLUMN mailbox_id integer REFERENCES oauth_accounts(id) ON DELETE SET NULL;

UPDATE conversations AS c SET mailbox_id = mailbox.id
FROM leads AS l
JOIN LATERAL (
  SELECT a.id FROM oauth_accounts AS a
  WHERE a.user_id = l.user_id AND a.provider = 'google'
  ORDER BY a.id LIMIT 1
) AS mailbox ON true
WHERE c.lead_id = l.id AND c.type = 'email';
