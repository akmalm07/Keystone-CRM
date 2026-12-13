ALTER TABLE users ADD COLUMN notification_phone_verified_at timestamptz;
CREATE TABLE notification_phone_challenges (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone text NOT NULL,
  code_digest text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);
CREATE TABLE notification_deliveries (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report text NOT NULL,
  window_start timestamptz NOT NULL,
  channel text NOT NULL,
  PRIMARY KEY (user_id, report, window_start, channel)
);
