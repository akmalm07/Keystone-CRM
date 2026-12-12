ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_property_id_properties_id_fk;
ALTER TABLE leads ADD CONSTRAINT leads_property_id_properties_id_fk
  FOREIGN KEY (property_id) REFERENCES public.properties(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS leads_pending_deletion_idx ON leads (deletion_date) WHERE status = 'pending_deletion';
CREATE INDEX IF NOT EXISTS properties_pending_deletion_idx ON properties (deletion_date) WHERE status = 'pending_deletion';
