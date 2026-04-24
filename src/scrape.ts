import gplay from 'google-play-scraper';
import store from 'app-store-scraper';
import { pool } from './db.js';

type Store = 'google' | 'apple' | 'both';

interface Args {
  term: string;
  country: string;
  store: Store;
}

function parseArgs(argv: string[]): Args {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    args[key] = argv[i + 1];
  }
  if (!args.term) throw new Error('--term is required');
  if (!args.store) throw new Error('--store is required (google, apple, or both)');
  if (!['google', 'apple', 'both'].includes(args.store)) {
    throw new Error('--store must be google, apple, or both');
  }
  return {
    term: args.term,
    country: args.country ?? 'us',
    store: args.store as Store,
  };
}

const GOOGLE_UPSERT_SQL = `
  INSERT INTO apps (store, store_app_id, google_app_id, title, description, developer, developer_id,
                    score, price, free, genre, icon_url, url, content_rating,
                    released_at, raw_data, scraped_at)
  VALUES ('google', $1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
          jsonb_build_object('google', $14::jsonb), NOW())
  ON CONFLICT (google_app_id) WHERE google_app_id IS NOT NULL
  DO UPDATE SET
    title          = EXCLUDED.title,
    description    = EXCLUDED.description,
    developer      = EXCLUDED.developer,
    developer_id   = EXCLUDED.developer_id,
    score          = EXCLUDED.score,
    price          = EXCLUDED.price,
    free           = EXCLUDED.free,
    genre          = EXCLUDED.genre,
    icon_url       = EXCLUDED.icon_url,
    url            = EXCLUDED.url,
    content_rating = EXCLUDED.content_rating,
    released_at    = EXCLUDED.released_at,
    raw_data       = CASE
      WHEN apps.store = 'both' THEN jsonb_set(apps.raw_data, '{google}', EXCLUDED.raw_data->'google')
      ELSE EXCLUDED.raw_data
    END,
    scraped_at     = NOW()
  RETURNING id
`;

const APPLE_UPSERT_SQL = `
  INSERT INTO apps (store, store_app_id, apple_app_id, title, description, developer, developer_id,
                    score, price, free, genre, icon_url, url, content_rating,
                    released_at, raw_data, scraped_at)
  VALUES ('apple', $1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
          jsonb_build_object('apple', $14::jsonb), NOW())
  ON CONFLICT (apple_app_id) WHERE apple_app_id IS NOT NULL
  DO UPDATE SET
    store          = CASE WHEN apps.store = 'both' THEN 'both' ELSE 'apple' END,
    title          = CASE WHEN apps.store = 'both' THEN apps.title ELSE EXCLUDED.title END,
    description    = CASE WHEN apps.store = 'both' THEN apps.description ELSE EXCLUDED.description END,
    developer      = CASE WHEN apps.store = 'both' THEN apps.developer ELSE EXCLUDED.developer END,
    developer_id   = CASE WHEN apps.store = 'both' THEN apps.developer_id ELSE EXCLUDED.developer_id END,
    score          = EXCLUDED.score,
    price          = EXCLUDED.price,
    free           = EXCLUDED.free,
    genre          = CASE WHEN apps.store = 'both' THEN apps.genre ELSE EXCLUDED.genre END,
    icon_url       = CASE WHEN apps.store = 'both' THEN apps.icon_url ELSE EXCLUDED.icon_url END,
    url            = CASE WHEN apps.store = 'both' THEN apps.url ELSE EXCLUDED.url END,
    content_rating = EXCLUDED.content_rating,
    released_at    = CASE WHEN apps.store = 'both' THEN apps.released_at ELSE EXCLUDED.released_at END,
    raw_data       = CASE
      WHEN apps.store = 'both' THEN jsonb_set(apps.raw_data, '{apple}', EXCLUDED.raw_data->'apple')
      ELSE EXCLUDED.raw_data
    END,
    scraped_at     = NOW()
  RETURNING id
`;

function parseDate(val: string | undefined | null): Date | null {
  if (!val) return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

async function scrapeGoogle(term: string, country: string): Promise<void> {
  console.log(`Searching Google Play: "${term}" [${country}]`);
  const results = await gplay.search({ term, country, fullDetail: true, num: 200 });
  console.log(`  Found ${results.length} apps`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const searchRes = await client.query(
      `INSERT INTO searches (search_term, store, country) VALUES ($1, 'google', $2) RETURNING id`,
      [term, country]
    );
    const searchId = searchRes.rows[0].id as number;

    for (let rank = 0; rank < results.length; rank++) {
      const app = results[rank];
      const appRes = await client.query(GOOGLE_UPSERT_SQL, [
        app.appId,
        app.title,
        app.description ?? null,
        app.developer ?? null,
        app.developerId ?? null,
        app.score ?? null,
        app.price ?? null,
        app.free ?? null,
        app.genre ?? null,
        app.icon ?? null,
        app.url ?? null,
        app.contentRating ?? null,
        parseDate(app.released),
        JSON.stringify(app),
      ]);

      const appId = appRes.rows[0].id as number;
      await client.query(
        `INSERT INTO search_results (search_id, app_id, rank)
         VALUES ($1, $2, $3) ON CONFLICT (search_id, app_id) DO NOTHING`,
        [searchId, appId, rank + 1]
      );
    }

    await client.query('COMMIT');
    console.log(`  Google: saved ${results.length} apps (search id=${searchId})`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function scrapeApple(term: string, country: string): Promise<void> {
  console.log(`Searching App Store: "${term}" [${country}]`);
  const searchResults = await store.search({ term, country, num: 200 });
  console.log(`  Found ${searchResults.length} apps, fetching details...`);

  const fullResults = [];
  for (const result of searchResults) {
    try {
      const detail = await store.app({ id: result.id, country });
      fullResults.push(detail);
    } catch (err) {
      console.warn(`  Skipped app id=${result.id} (${result.title}): ${err}`);
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const searchRes = await client.query(
      `INSERT INTO searches (search_term, store, country) VALUES ($1, 'apple', $2) RETURNING id`,
      [term, country]
    );
    const searchId = searchRes.rows[0].id as number;

    for (let rank = 0; rank < fullResults.length; rank++) {
      const app = fullResults[rank];
      const appRes = await client.query(APPLE_UPSERT_SQL, [
        app.appId,
        app.title,
        app.description ?? null,
        app.developer ?? null,
        String(app.developerId),
        app.score ?? null,
        app.price ?? null,
        app.free ?? null,
        app.primaryGenre ?? null,
        app.icon ?? null,
        app.url ?? null,
        app.contentRating ?? null,
        parseDate(app.released),
        JSON.stringify(app),
      ]);

      const appId = appRes.rows[0].id as number;
      await client.query(
        `INSERT INTO search_results (search_id, app_id, rank)
         VALUES ($1, $2, $3) ON CONFLICT (search_id, app_id) DO NOTHING`,
        [searchId, appId, rank + 1]
      );
    }

    await client.query('COMMIT');
    console.log(`  Apple: saved ${fullResults.length} apps (search id=${searchId})`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  try {
    if (args.store === 'google' || args.store === 'both') {
      await scrapeGoogle(args.term, args.country);
    }
    if (args.store === 'apple' || args.store === 'both') {
      await scrapeApple(args.term, args.country);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
