import { pool } from './db.js';

async function unmerge(googleAppId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      `SELECT id, apple_app_id, raw_data FROM apps WHERE google_app_id = $1`,
      [googleAppId]
    );
    if (!rows.length) throw new Error(`App not found: ${googleAppId}`);

    const merged = rows[0] as { id: number; apple_app_id: string; raw_data: Record<string, unknown> };
    if (!merged.apple_app_id) throw new Error(`App ${googleAppId} is not merged`);

    const appleData = merged.raw_data['apple'] as Record<string, unknown>;

    // Free the unique index slot before inserting the new apple row
    await client.query(`UPDATE apps SET apple_app_id = NULL WHERE id = $1`, [merged.id]);

    const { rows: [newApple] } = await client.query(
      `INSERT INTO apps (store, store_app_id, apple_app_id, title, description, developer, developer_id,
                         score, price, free, genre, icon_url, url, content_rating, released_at,
                         raw_data, scraped_at)
       VALUES ('apple', $1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
               jsonb_build_object('apple', $14::jsonb), NOW())
       RETURNING id`,
      [
        merged.apple_app_id,
        appleData['title'] ?? null,
        appleData['description'] ?? null,
        appleData['developer'] ?? null,
        appleData['developerId'] != null ? String(appleData['developerId']) : null,
        appleData['score'] ?? null,
        appleData['price'] ?? null,
        appleData['free'] ?? null,
        appleData['primaryGenre'] ?? null,
        appleData['icon'] ?? null,
        appleData['url'] ?? null,
        appleData['contentRating'] ?? null,
        appleData['released'] ? new Date(appleData['released'] as string) : null,
        JSON.stringify(appleData),
      ]
    );

    await client.query(
      `UPDATE search_results SET app_id = $1
       WHERE app_id = $2
         AND search_id IN (SELECT id FROM searches WHERE store = 'apple')`,
      [newApple.id, merged.id]
    );

    await client.query(
      `UPDATE apps SET
         store        = 'google',
         apple_app_id = NULL,
         raw_data     = jsonb_build_object('google', raw_data->'google')
       WHERE id = $1`,
      [merged.id]
    );

    await client.query('COMMIT');
    console.log(`Un-merged: google app_id=${merged.id}, new apple app_id=${newApple.id}`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

const googleAppId = process.argv[2];
if (!googleAppId) throw new Error('Usage: tsx src/unmerge.ts <google_app_id>');

unmerge(googleAppId).catch(console.error).finally(() => pool.end());
