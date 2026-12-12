import { Router } from 'express';
import { db } from '../../db/index.js';
import { properties } from '../../db/schema.js';
import { eq, desc, ne, and, sql } from 'drizzle-orm';
import { requireAuth } from '../middleware/requireAuth.js';
import { invalidText, recordId } from '../validation.js';

const router = Router();

const VALID_STATUSES = ['draft', 'open', 'archived', 'pending_deletion'];
const VALID_SOURCES = ['zillow', 'realtor', 'listing'];
const textLimits = { addressLine1: 300, addressLine2: 300, description: 10000, externalId: 250 };
const amounts = { price: [10000000000, false], bathrooms: [1000, false], bedrooms: [2147483648, true], sqft: [2147483648, true] };

function propertyAmounts(body) {
  const values = {};
  for (const [key, [limit, integer]] of Object.entries(amounts)) {
    const raw = body[key];
    if (raw === undefined) continue;
    if (raw === null || raw === '') {
      values[key] = null;
      continue;
    }
    const number = Number(raw);
    const unit = key === 'price' ? 100 : 10;
    if ((typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw.trim()))) ||
        !Number.isFinite(number) || number < 0 || (integer ? number >= limit || !Number.isInteger(number) : Math.round(number * unit) >= limit * unit)) {
      return { error: `${key} value is invalid.` };
    }
    values[key] = integer ? number : String(number);
  }
  return { values };
}

// GET /api/properties
router.get('/', requireAuth, async (req, res) => {
  try {
    const rows = await db
      .select()
      .from(properties)
      .where(and(eq(properties.userId, req.user.id), ne(properties.status, 'pending_deletion')))
      .orderBy(
        sql`CASE WHEN ${properties.status} = 'archived' THEN 1 ELSE 0 END`,
        desc(properties.createdAt)
      );
    return res.json(rows);
  } catch (err) {
    console.error('GET /api/properties error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/properties
router.post('/', requireAuth, async (req, res) => {
  try {
    const body = req.body ?? {};
    const { addressLine1, addressLine2, description, status, source, externalId } = body;
    const invalid = invalidText(body, textLimits);
    if (invalid) return res.status(400).json({ error: `${invalid} value is invalid.` });

    if (!addressLine1?.trim()) return res.status(400).json({ error: 'addressLine1 is required.' });
    if (!description?.trim())  return res.status(400).json({ error: 'description is required.' });

    const validCreateStatuses = ['draft', 'open', 'archived'];
    if (!validCreateStatuses.includes(status)) {
      return res.status(400).json({ error: `status must be one of: ${validCreateStatuses.join(', ')}` });
    }

    const resolvedSource = VALID_SOURCES.includes(source) ? source : 'listing';
    const numeric = propertyAmounts(body);
    if (numeric.error) return res.status(400).json({ error: numeric.error });

    const [newProperty] = await db.insert(properties).values({
      userId:       req.user.id,
      addressLine1: addressLine1.trim(),
      addressLine2: addressLine2?.trim() || null,
      description:  description.trim(),
      status,
      source:       resolvedSource,
      externalId:   externalId?.trim() || null,
      ...numeric.values,
    }).returning();

    return res.status(201).json(newProperty);
  } catch (err) {
    console.error('POST /api/properties error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /api/properties/:id
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const propertyId = recordId(req.params.id);
    if (!propertyId) return res.status(400).json({ error: 'Invalid property ID.' });

    const [existing] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, propertyId), eq(properties.userId, req.user.id)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Property not found.' });

    const body = req.body ?? {};
    const { addressLine1, addressLine2, description, status, source, externalId } = body;
    const invalid = invalidText(body, textLimits);
    if (invalid) return res.status(400).json({ error: `${invalid} value is invalid.` });
    const numeric = propertyAmounts(body);
    if (numeric.error) return res.status(400).json({ error: numeric.error });
    const updates = numeric.values;

    if (addressLine1 !== undefined) updates.addressLine1 = addressLine1?.trim() || existing.addressLine1;
    if (addressLine2 !== undefined) updates.addressLine2 = addressLine2?.trim() || null;
    if (description  !== undefined) updates.description  = description?.trim()  || existing.description;
    if (externalId   !== undefined) updates.externalId   = externalId?.trim()   || null;

    if (status !== undefined) {
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
      }
      updates.status = status;
      if (status === 'pending_deletion' && !existing.deletionDate) {
        const deletionDate = new Date();
        deletionDate.setDate(deletionDate.getDate() + 30);
        updates.deletionDate = deletionDate;
      } else if (status !== 'pending_deletion') updates.deletionDate = null;
    }

    if (source !== undefined) {
      if (!VALID_SOURCES.includes(source)) {
        return res.status(400).json({ error: `source must be one of: ${VALID_SOURCES.join(', ')}` });
      }
      updates.source = source;
    }

    if (!Object.keys(updates).length) return res.json(existing);

    const [updated] = await db
      .update(properties)
      .set(updates)
      .where(and(eq(properties.id, propertyId), eq(properties.userId, req.user.id)))
      .returning();

    return res.json(updated);
  } catch (err) {
    console.error('PATCH /api/properties/:id error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
