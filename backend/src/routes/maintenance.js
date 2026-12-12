import { Router } from 'express';
import { and, eq, lte } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { leads, properties } from '../../db/schema.js';
import { requireScheduler } from '../middleware/requireScheduler.js';

const router = Router();

router.post('/purge/daily', requireScheduler, async (_req, res) => {
  const now = new Date();
  const deleted = await db.transaction(async tx => {
    const deletedLeads = await tx.delete(leads)
      .where(and(eq(leads.status, 'pending_deletion'), lte(leads.deletionDate, now)));
    const deletedProperties = await tx.delete(properties)
      .where(and(eq(properties.status, 'pending_deletion'), lte(properties.deletionDate, now)));
    return { leads: deletedLeads.rowCount, properties: deletedProperties.rowCount };
  });
  return res.json(deleted);
});

export default router;
