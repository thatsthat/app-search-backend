import { pool } from './db.js';

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query('DROP TABLE IF EXISTS search_results CASCADE');
    await client.query('DROP TABLE IF EXISTS searches CASCADE');
    await client.query('DROP TABLE IF EXISTS apps CASCADE');

    await client.query(`
      CREATE TABLE apps (
        id              SERIAL PRIMARY KEY,
        store           TEXT NOT NULL CHECK (store IN ('google', 'apple', 'both')),
        store_app_id    TEXT NOT NULL,
        google_app_id   TEXT,
        apple_app_id    TEXT,
        title           TEXT NOT NULL,
        description     TEXT,
        developer       TEXT,
        developer_id    TEXT,
        score           REAL,
        price           REAL,
        free            BOOLEAN,
        genre           TEXT,
        icon_url        TEXT,
        url             TEXT,
        content_rating  TEXT,
        released_at     TIMESTAMPTZ,
        relevant        BOOLEAN NOT NULL DEFAULT FALSE,
        raw_data        JSONB NOT NULL,
        scraped_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE UNIQUE INDEX apps_google_app_id_key ON apps (google_app_id)
      WHERE google_app_id IS NOT NULL
    `);
    await client.query(`
      CREATE UNIQUE INDEX apps_apple_app_id_key ON apps (apple_app_id)
      WHERE apple_app_id IS NOT NULL
    `);

    await client.query(`
      CREATE TABLE searches (
        id          SERIAL PRIMARY KEY,
        search_term TEXT NOT NULL,
        store       TEXT NOT NULL CHECK (store IN ('google', 'apple')),
        country     TEXT NOT NULL,
        searched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE search_results (
        id        SERIAL PRIMARY KEY,
        search_id INTEGER NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
        app_id    INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        rank      INTEGER NOT NULL,
        UNIQUE (search_id, app_id)
      )
    `);

    await client.query('COMMIT');
    console.log('Migration complete.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

migrate().catch(console.error).finally(() => pool.end());
