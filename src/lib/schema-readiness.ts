import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { Client } from "pg";
import * as schema from "../db/schema.ts";

export type SchemaColumn = { table_name: string; column_name: string };

/** Derive readiness requirements from the application schema rather than a second column manifest. */
export const REQUIRED_SCHEMA_COLUMNS: readonly SchemaColumn[] = Object.values(schema).filter(isTable)
  .flatMap(table => Object.values(getTableColumns(table)).map(column => ({
    table_name: getTableName(table),
    column_name: column.name,
  })));

/**
 * Only catalog metadata is checked. The single value says whether every current required column
 * belongs to a visible public base table; no table contents or identifiers leave the API.
 */
export const SCHEMA_READINESS_SQL = `
  WITH required AS (
    SELECT table_name, column_name FROM jsonb_to_recordset($1::jsonb)
      AS cols(table_name text, column_name text)
  )
  SELECT EXISTS (SELECT 1 FROM required)
    AND NOT EXISTS (
      SELECT 1 FROM required req
      WHERE NOT EXISTS (
        SELECT 1
        FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_catalog = c.table_catalog AND t.table_schema = c.table_schema
          AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.table_name = req.table_name AND c.column_name = req.column_name
      )
    ) AS ready
`;

const REQUIRED_SCHEMA_JSON = JSON.stringify(REQUIRED_SCHEMA_COLUMNS);
export const READINESS_TIMEOUT_MS = 2500;
const READINESS_CACHE_MS = 1000;

/**
 * Use a separate short-lived connection: a health probe must not queue indefinitely behind app
 * requests. A timeout aborts and closes the client; malformed DSNs, idle errors and query failures
 * are folded into false without exposing connection details.
 */
export async function checkDatabaseSchema(signal: AbortSignal, databaseUrl = process.env.DATABASE_URL): Promise<boolean> {
  if (!databaseUrl || signal.aborted) return false;
  let client: Client | undefined;
  let closing: Promise<void> | undefined;
  let failed = false;
  const close = () => {
    if (client) {
      const connectedClient = client;
      closing ??= Promise.resolve().then(() => connectedClient.end()).catch(() => {});
    }
    return closing;
  };
  const abort = () => { void close(); };
  try {
    client = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 1000,
      statement_timeout: 1000,
      query_timeout: 1500,
    });
    client.on("error", () => { failed = true; });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return false;
    await client.connect();
    if (signal.aborted || failed) return false;
    const result = await client.query<{ ready: boolean }>(SCHEMA_READINESS_SQL, [REQUIRED_SCHEMA_JSON]);
    return result.rows[0]?.ready === true && !signal.aborted && !failed;
  } catch {
    return false;
  } finally {
    signal.removeEventListener("abort", abort);
    await close();
  }
}

type Probe = (signal: AbortSignal) => Promise<boolean>;

/**
 * Coalesce concurrent callers and bound HTTP response time even if a driver fails to return.
 * Hold the slot until the underlying check settles, so a stuck probe cannot spawn more clients.
 * A short in-process cache prevents a public status endpoint from repeatedly hitting Postgres.
 */
export function createReadinessProbe(check: Probe, timeoutMs = READINESS_TIMEOUT_MS, cacheMs = READINESS_CACHE_MS, now = Date.now): () => Promise<boolean> {
  let active: Promise<boolean> | undefined;
  let cached: { ready: boolean; expires: number } | undefined;
  return () => {
    if (active) return active;
    if (cached && now() < cached.expires) return Promise.resolve(cached.ready);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = Promise.resolve()
      .then(() => check(controller.signal))
      .then(value => value === true && !controller.signal.aborted, () => false);
    const deadline = new Promise<boolean>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(false); }, timeoutMs);
    });
    const response = Promise.race([work, deadline]).then(ready => {
      if (timer !== undefined) clearTimeout(timer);
      cached = { ready, expires: now() + cacheMs };
      return ready;
    });
    active = response;
    void Promise.all([work, response]).then(() => { if (active === response) active = undefined; });
    return response;
  };
}

export function readinessResponse(ready: boolean): Response {
  return Response.json({ ok: ready }, { status: ready ? 200 : 503, headers: { "cache-control": "no-store" } });
}
