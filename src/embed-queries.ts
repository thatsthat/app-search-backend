import pg from 'pg';
import { pool } from './db.js';
import dotenv from 'dotenv';

type PoolClient = pg.PoolClient;

dotenv.config({ path: '.env.local' });

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY!;
const EMBED_URL = 'https://openrouter.ai/api/v1/embeddings';

const QUERY_INSTRUCTION =
  'Instruct: Retrieve mobile health and wellness apps that match the following description\nQuery: ';

interface Args {
  model: string;
  batchSize: number;
  force: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (key) args[key] = argv[i + 1] ?? '';
  }
  return {
    model: args.model ?? 'qwen/qwen3-embedding-8b',
    batchSize: parseInt(args.batch ?? '32', 10),
    force: argv.includes('--force'),
  };
}

interface EmbedResponse {
  data: { embedding: number[]; index: number }[];
}

async function callEmbedAPI(texts: string[], model: string): Promise<number[][]> {
  const resp = await fetch(EMBED_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
    },
    body: JSON.stringify({ model, input: texts }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`OpenRouter ${resp.status}: ${body}`);
  }

  const json = (await resp.json()) as EmbedResponse;
  return json.data
    .sort((a, b) => a.index - b.index)
    .map((d) => d.embedding);
}

async function upsertModel(
  client: PoolClient,
  name: string,
  dimensions: number,
): Promise<number> {
  const res = await client.query<{ id: number }>(
    `INSERT INTO embedding_models (name, dimensions)
     VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET dimensions = EXCLUDED.dimensions
     RETURNING id`,
    [name, dimensions],
  );
  return res.rows[0].id;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const client = await pool.connect();

  try {
    console.log(`Model:      ${args.model}`);
    console.log(`Batch size: ${args.batchSize}`);
    console.log(`Force:      ${args.force}`);

    if (args.force) {
      const { rowCount } = await client.query(
        `DELETE FROM query_embeddings qe
         USING embedding_models em
         WHERE em.id = qe.model_id AND em.name = $1`,
        [args.model],
      );
      console.log(`Deleted ${rowCount} existing query embeddings.`);
    }

    const { rows: pending } = await client.query<{ id: number; content: string }>(
      `SELECT q.id, q.content
       FROM queries q
       WHERE NOT EXISTS (
         SELECT 1 FROM query_embeddings qe
         JOIN embedding_models em ON em.id = qe.model_id
         WHERE qe.query_id = q.id AND em.name = $1
       )
       ORDER BY q.id`,
      [args.model],
    );

    console.log(`Queries to embed: ${pending.length}`);
    if (pending.length === 0) {
      console.log('Nothing to do.');
      return;
    }

    let modelId: number | null = null;
    const totalBatches = Math.ceil(pending.length / args.batchSize);

    for (let i = 0; i < pending.length; i += args.batchSize) {
      const batch = pending.slice(i, i + args.batchSize);
      const texts = batch.map((q) => QUERY_INSTRUCTION + q.content);
      const batchNum = Math.floor(i / args.batchSize) + 1;

      process.stdout.write(
        `Batch ${batchNum}/${totalBatches} (${batch.length} queries)… `,
      );

      const embeddings = await callEmbedAPI(texts, args.model);

      if (modelId === null) {
        const dims = embeddings[0].length;
        modelId = await upsertModel(client, args.model, dims);
        console.log(`\nDimensions: ${dims}  model_id=${modelId}`);
        process.stdout.write(
          `Batch ${batchNum}/${totalBatches} (${batch.length} queries)… `,
        );
      }

      for (let j = 0; j < batch.length; j++) {
        const vec = `[${embeddings[j].join(',')}]`;
        await client.query(
          `INSERT INTO query_embeddings (query_id, model_id, embedding)
           VALUES ($1, $2, $3::vector)
           ON CONFLICT (query_id, model_id)
           DO UPDATE SET embedding = EXCLUDED.embedding`,
          [batch[j].id, modelId, vec],
        );
      }

      console.log('done');
    }

    const { rows: stats } = await client.query<{ count: string }>(
      `SELECT COUNT(*) FROM query_embeddings qe
       JOIN embedding_models em ON em.id = qe.model_id
       WHERE em.name = $1`,
      [args.model],
    );
    console.log(`\nTotal stored for "${args.model}": ${stats[0].count}`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
