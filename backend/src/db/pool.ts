import {Pool, type PoolClient, type QueryResult, type QueryResultRow} from 'pg';
import {getEnv} from '../config/env.js';
import {AppError} from '../utils/errors.js';
import {logger} from '../utils/logger.js';

export type DatabaseHealthStatus = 'connected' | 'disconnected' | 'not_configured';

export interface DatabaseHealthCheck {
  status: DatabaseHealthStatus;
  connected: boolean;
  latencyMs: number | null;
}

let poolInstance: Pool | null = null;
let poolConfiguredUrl: string | undefined;

export function resolveSslConfig(
  databaseUrl: string,
  dbSsl: 'auto' | 'true' | 'false',
  rejectUnauthorized: boolean
): false | {rejectUnauthorized: boolean} {
  if (dbSsl === 'false') {
    return false;
  }

  if (dbSsl === 'true') {
    return {rejectUnauthorized};
  }

  try {
    const parsed = new URL(databaseUrl);
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    const sslParam = parsed.searchParams.get('ssl')?.toLowerCase();
    const isRenderExternalHost = parsed.hostname.endsWith('.render.com');

    if (
      sslParam === 'true' ||
      sslMode === 'require' ||
      sslMode === 'verify-ca' ||
      sslMode === 'verify-full' ||
      isRenderExternalHost
    ) {
      return {
        rejectUnauthorized:
          isRenderExternalHost && process.env.DB_SSL_REJECT_UNAUTHORIZED === undefined
            ? false
            : rejectUnauthorized,
      };
    }

    return false;
  } catch {
    return false;
  }
}

export function getPool(): Pool | null {
  const env = getEnv();
  if (!env.DATABASE_URL) {
    return null;
  }

  if (poolInstance && poolConfiguredUrl === env.DATABASE_URL) {
    return poolInstance;
  }

  const ssl = resolveSslConfig(
    env.DATABASE_URL,
    env.DB_SSL,
    env.DB_SSL_REJECT_UNAUTHORIZED
  );

  poolInstance = new Pool({
    connectionString: env.DATABASE_URL,
    ssl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  poolConfiguredUrl = env.DATABASE_URL;

  poolInstance.on('error', (err) => {
    logger.error('Unexpected PostgreSQL pool error', {
      error: err.message,
    });
  });

  return poolInstance;
}

export function requirePool(): Pool {
  const pool = getPool();
  if (!pool) {
    throw new AppError('PostgreSQL DATABASE_URL is not configured.', {
      statusCode: 503,
      code: 'DATABASE_NOT_CONFIGURED',
      expose: true,
    });
  }
  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  const pool = requirePool();
  return pool.query<T>(text, params);
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const pool = requirePool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabaseHealth(): Promise<DatabaseHealthCheck> {
  const pool = getPool();
  if (!pool) {
    return {
      status: 'not_configured',
      connected: false,
      latencyMs: null,
    };
  }

  const startedAt = performance.now();
  try {
    await pool.query('SELECT 1 AS ok');
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return {
      status: 'connected',
      connected: true,
      latencyMs,
    };
  } catch (error) {
    logger.error('PostgreSQL health check failed', {
      error: error instanceof Error ? error.message : 'Unknown database error',
    });
    return {
      status: 'disconnected',
      connected: false,
      latencyMs: null,
    };
  }
}

export async function closePool(): Promise<void> {
  if (poolInstance) {
    const closing = poolInstance;
    poolInstance = null;
    poolConfiguredUrl = undefined;
    await closing.end();
  }
}
