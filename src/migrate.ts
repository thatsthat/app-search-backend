import { pool } from './db.js';

// Drops and recreates only the core scraping tables (apps, searches, search_results).
// Reference/config tables (embedding_models, app_embeddings, tags, queries,
// query_embeddings) are created with IF NOT EXISTS and are never dropped here,
// so their data survives a re-migration.
async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query('CREATE EXTENSION IF NOT EXISTS vector');

    // Drop only the core data tables (CASCADE removes dependent app_embeddings rows
    // but leaves the embedding_models / tags / queries tables intact)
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
    await client.query(
      `CREATE INDEX search_results_app_id_idx ON search_results (app_id)`
    );

    // Reference tables — created once, never dropped by this script
    await client.query(`
      CREATE TABLE IF NOT EXISTS embedding_models (
        id         SERIAL PRIMARY KEY,
        name       TEXT NOT NULL UNIQUE,
        dimensions INTEGER
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS app_embeddings (
        id          SERIAL PRIMARY KEY,
        app_id      INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        model_id    INTEGER NOT NULL REFERENCES embedding_models(id) ON DELETE CASCADE,
        embedding   vector,
        chunk_index INTEGER NOT NULL DEFAULT 0,
        UNIQUE (app_id, model_id, chunk_index)
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS tags (
        id          SERIAL PRIMARY KEY,
        description TEXT NOT NULL,
        threshold   REAL NOT NULL DEFAULT 0.75
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS queries (
        id      SERIAL PRIMARY KEY,
        content TEXT NOT NULL,
        tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS query_embeddings (
        id        SERIAL PRIMARY KEY,
        query_id  INTEGER NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
        model_id  INTEGER NOT NULL REFERENCES embedding_models(id) ON DELETE CASCADE,
        embedding vector,
        UNIQUE (query_id, model_id)
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS reranker_results (
        id         SERIAL PRIMARY KEY,
        query      TEXT NOT NULL,
        scores     JSONB NOT NULL,
        threshold  REAL NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS clusters (
        id         SERIAL PRIMARY KEY,
        apps       INTEGER[] NOT NULL DEFAULT '{}',
        model      INTEGER NOT NULL REFERENCES embedding_models(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
