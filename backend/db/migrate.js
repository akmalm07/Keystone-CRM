import { readFile, readdir } from 'node:fs/promises';
import { getTableName, getTableColumns, is, Table } from 'drizzle-orm';
import { pool } from './index.js';
import * as schema from './schema.js';

const directory = new URL('./migrations/', import.meta.url);
const migrations = (await readdir(directory)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const client = await pool.connect().catch(async error => {
  await pool.end();
  throw error;
});
try {
  await client.query('BEGIN');
  await client.query('SET LOCAL search_path = public');
  await client.query("SET LOCAL lock_timeout = '10s'");
  await client.query('SELECT pg_advisory_xact_lock(9427723)');
  await client.query(`CREATE TABLE IF NOT EXISTS keystone_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const { rows } = await client.query('SELECT name FROM keystone_migrations');
  const applied = new Set(rows.map(row => row.name));

  const { rows: [{ existing }] } = await client.query("SELECT to_regclass('public.users') IS NOT NULL AS existing");
  for (const name of migrations) {
    if (applied.has(name)) continue;
    // Existing Keystone installations predate the migration ledger. Their core
    // schema is verified below before the baseline is recorded.
    if (!name.startsWith('0000_') || !existing) {
      await client.query(await readFile(new URL(name, directory), 'utf8'));
    }
    await client.query('INSERT INTO keystone_migrations (name) VALUES ($1)', [name]);
  }

  for (const table of Object.values(schema).filter(value => is(value, Table))) {
    const columns = Object.values(getTableColumns(table)).map(column => `"${column.name}"`).join(', ');
    await client.query(`SELECT ${columns} FROM public."${getTableName(table)}" LIMIT 0`);
  }
  await client.query('SELECT id, name, email, leads_per_week, lead_volume, reason, created_at FROM access_requests LIMIT 0');
  await client.query('COMMIT');
  console.log(`Database schema verified (${migrations.length} migrations).`);
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
