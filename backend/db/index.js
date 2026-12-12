import 'dotenv/config';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
});

pool.on('error', error => console.error('Idle database connection failed:', error.code ?? error.name));

export const db = drizzle(pool);
