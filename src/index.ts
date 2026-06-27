import { Client } from 'pg';
import { Hono, Context } from 'hono';
import {
    contextStorage,
    getContext,
    tryGetContext,
} from 'hono/context-storage'

interface Env {
    Bindings: {
        HYPERDRIVE: {
            connectionString?: string;
        }
    }
}

const app = new Hono<Env>();

function errorResponse(c: Context<Env>, error: unknown) {
    console.error(error);
    return c.json(
        {
            error: error instanceof Error ? error.message : String(error),
        },
        500,
    );
}

async function getDbClient() {
    const db = getContext<Env>().env.HYPERDRIVE;
    const client = new Client({ connectionString: db.connectionString });
    await client.connect();
    return client;
}

app.onError((error, c) => errorResponse(c, error));

app.use(contextStorage());

app.get('/api/votes', async c => {
    const groupId = c.req.query('group_id') ?? '24ERA1wloghvtgl00';

    const nanOr = (s: number, def: number) => isNaN(s) ? def : s;

    const to = nanOr(parseInt(c.req.query('to') ?? ''), Math.floor(Date.now() / 1000));
    const from = nanOr(parseInt(c.req.query('from') ?? ''), to - 24 * 60 * 60);

    const client = await getDbClient();
    const res = await client.query(`
        SELECT bucket_1s, m.title, vote FROM vote_item v
        JOIN vote_item_meta m ON v.vote_id = m.vote_id AND v.group_id = m.group_id AND v.item_id = m.item_id
        WHERE v.vote_id = '23ERA1wloghvxay00' AND v.group_id = $1 
        AND bucket_1s > to_timestamp($2) AT TIME ZONE 'UTC'
        AND bucket_1s < to_timestamp($3) AT TIME ZONE 'UTC'
        AND (EXTRACT(SECOND FROM bucket_1s) = 0 OR bucket_1s > to_timestamp($3) AT TIME ZONE 'UTC' - interval '20m')
        AND (EXTRACT(MINUTE FROM bucket_1s) % 5 = 0 OR bucket_1s > to_timestamp($3) AT TIME ZONE 'UTC' - interval '1h')
        -- AND (EXTRACT(MINUTE FROM bucket_1s) % 30 = 0 OR bucket_1s > to_timestamp($3) AT TIME ZONE 'UTC' - interval '12h')
        ORDER BY bucket_1s desc, v.item_id
    `, [groupId, from, to]);

    // map of item_id to array of votes over time
    var datay = new Map<string, number[]>();
    res.rows.forEach(row => datay.set(row.title, []));

    // Create aligned arrays with nulls for missing data
    const datax = Array.from(new Set(res.rows.map(r => r.bucket_1s.getTime() / 1000))).sort((a, b) => a - b);

    // Initialize arrays with correct length
    datay.forEach((_, itemId) => {
        datay.set(itemId, new Array(datax.length).fill(-1));
    });

    // Fill in actual values
    res.rows.forEach(row => {
        const timeIndex = datax.indexOf(row.bucket_1s.getTime() / 1000);
        const votes = datay.get(row.title);
        if (votes && timeIndex !== -1) {
            votes[timeIndex] = row.vote;
        }
    });

    // c.header('Cache-Control', 'private, max-age=30');
    return c.json({ time: datax, series: Object.fromEntries(datay) });
});

app.get('/api/healthz', async c => {
    // const res = await client.query(
    //     "SELECT reltuples::bigint FROM pg_class WHERE oid = \'public.vote_item\'::regclass");
    const client = await getDbClient();
    const res = await client.query('SELECT COUNT(*) FROM vote_item');
    return c.json({ status: 'ok', ...res.rows[0] });
});

export default app;
