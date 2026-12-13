CREATE TABLE email_lead_review_feedback (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pattern text NOT NULL,
  message_key text NOT NULL,
  accepted boolean NOT NULL,
  PRIMARY KEY (user_id, pattern, message_key)
);
