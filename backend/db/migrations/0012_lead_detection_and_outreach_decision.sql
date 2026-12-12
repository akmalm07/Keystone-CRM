-- Record how each lead was detected and why its first-touch channel was chosen.
ALTER TABLE leads
  ADD COLUMN detection jsonb,
  ADD COLUMN outreach_decision jsonb;
