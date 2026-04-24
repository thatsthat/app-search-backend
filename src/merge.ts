import { pool } from './db.js';

interface AppRow {
  id: number;
  store: string;
  store_app_id: string;
  google_app_id: string | null;
  apple_app_id: string | null;
  title: string;
  description: string | null;
  relevant: boolean;
  raw_data: Record<string, unknown>;
}

const DESCRIPTION_SIMILARITY_THRESHOLD = 0.15;

function normalizeTitle(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function wordSet(s: string): Set<string> {
  return new Set(
    s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 3)
  );
}

function descriptionSimilarity(a: string | null, b: string | null): number {
  if (!a || !b) return 1; // can't compare, don't block the match
  const sa = wordSet(a);
  const sb = wordSet(b);
  if (sa.size === 0 || sb.size === 0) return 1;
  const intersection = [...sa].filter(w => sb.has(w)).length;
  const union = new Set([...sa, ...sb]).size;
  return intersection / union;
}

async function main() {
  const client = await pool.connect();
  try {
    const { rows: googleApps } = await client.query<AppRow>(
      `SELECT id, store, store_app_id, google_app_id, apple_app_id, title, description, relevant, raw_data FROM apps WHERE store = 'google'`
    );
    const { rows: appleApps } = await client.query<AppRow>(
      `SELECT id, store, store_app_id, google_app_id, apple_app_id, title, description, relevant, raw_data FROM apps WHERE store = 'apple'`
    );

    const appleById = new Map(appleApps.map(a => [a.store_app_id, a]));
    const appleByTitle = new Map(appleApps.map(a => [normalizeTitle(a.title), a]));

    const pairs: Array<{ google: AppRow; apple: AppRow; reason: string }> = [];
    const usedAppleIds = new Set<number>();

    for (const g of googleApps) {
      const byId = appleById.get(g.store_app_id);
      if (byId && !usedAppleIds.has(byId.id)) {
        pairs.push({ google: g, apple: byId, reason: 'exact bundle ID' });
        usedAppleIds.add(byId.id);
        continue;
      }

      const byTitle = appleByTitle.get(normalizeTitle(g.title));
      if (byTitle && !usedAppleIds.has(byTitle.id)) {
        const sim = descriptionSimilarity(g.description, byTitle.description);
        if (sim < DESCRIPTION_SIMILARITY_THRESHOLD) continue;
        pairs.push({ google: g, apple: byTitle, reason: `normalized title (desc sim ${sim.toFixed(2)})` });
        usedAppleIds.add(byTitle.id);
      }
    }

    if (pairs.length === 0) {
      console.log('No matching pairs found.');
      return;
    }

    console.log(`Found ${pairs.length} matching pairs:\n`);
    for (const { google, apple, reason } of pairs) {
      console.log(`  [${reason}]`);
      console.log(`    Google: "${google.title}" (${google.store_app_id})`);
      console.log(`    Apple:  "${apple.title}" (${apple.store_app_id})`);
    }
    console.log();

    let merged = 0;
    for (const { google, apple } of pairs) {
      try {
        await client.query('BEGIN');

        const mergedRawData = {
          google: google.raw_data['google'] ?? google.raw_data,
          apple: apple.raw_data['apple'] ?? apple.raw_data,
        };

        // Clear apple_app_id on the apple row first to free the unique index slot
        await client.query(`UPDATE apps SET apple_app_id = NULL WHERE id = $1`, [apple.id]);

        await client.query(
          `UPDATE apps SET
             store         = 'both',
             apple_app_id  = $1,
             relevant      = relevant OR $2,
             raw_data      = $3
           WHERE id = $4`,
          [apple.store_app_id, apple.relevant, JSON.stringify(mergedRawData), google.id]
        );

        // Remove apple's search_results where google already appears in the same search
        await client.query(
          `DELETE FROM search_results
           WHERE app_id = $1
             AND search_id IN (SELECT search_id FROM search_results WHERE app_id = $2)`,
          [apple.id, google.id]
        );

        await client.query(
          `UPDATE search_results SET app_id = $1 WHERE app_id = $2`,
          [google.id, apple.id]
        );

        await client.query(`DELETE FROM apps WHERE id = $1`, [apple.id]);

        await client.query('COMMIT');
        merged++;
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`  Error merging "${google.title}": ${err}`);
      }
    }

    console.log(`Merged ${merged} of ${pairs.length} pairs.`);
  } finally {
    client.release();
  }
}

main().catch(console.error).finally(() => pool.end());
