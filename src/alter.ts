import { pool } from './db.js';

async function alter() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`ALTER TABLE apps ADD COLUMN IF NOT EXISTS google_app_id TEXT`);
    await client.query(`ALTER TABLE apps ADD COLUMN IF NOT EXISTS apple_app_id TEXT`);

    await client.query(`
      UPDATE apps SET google_app_id = store_app_id
      WHERE store = 'google' AND google_app_id IS NULL
    `);
    await client.query(`
      UPDATE apps SET apple_app_id = store_app_id
      WHERE store = 'apple' AND apple_app_id IS NULL
    `);

    // Replace (store, store_app_id) unique with per-store partial indexes
    await client.query(`ALTER TABLE apps DROP CONSTRAINT IF EXISTS apps_store_store_app_id_key`);
    await client.query(`DROP INDEX IF EXISTS apps_google_app_id_key`);
    await client.query(`DROP INDEX IF EXISTS apps_apple_app_id_key`);
    await client.query(`
      CREATE UNIQUE INDEX apps_google_app_id_key ON apps (google_app_id)
      WHERE google_app_id IS NOT NULL
    `);
    await client.query(`
      CREATE UNIQUE INDEX apps_apple_app_id_key ON apps (apple_app_id)
      WHERE apple_app_id IS NOT NULL
    `);

    // Allow store = 'both'
    await client.query(`ALTER TABLE apps DROP CONSTRAINT IF EXISTS apps_store_check`);
    await client.query(`
      ALTER TABLE apps ADD CONSTRAINT apps_store_check
      CHECK (store IN ('google', 'apple', 'both'))
    `);

    // Wrap raw_data as { store: payload } — idempotent via the check
    await client.query(`
      UPDATE apps SET raw_data = jsonb_build_object('google', raw_data)
      WHERE store = 'google' AND NOT (raw_data ? 'google')
    `);
    await client.query(`
      UPDATE apps SET raw_data = jsonb_build_object('apple', raw_data)
      WHERE store = 'apple' AND NOT (raw_data ? 'apple')
    `);

    await client.query('COMMIT');
    console.log('Schema alteration complete.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

alter().catch(console.error).finally(() => pool.end());
