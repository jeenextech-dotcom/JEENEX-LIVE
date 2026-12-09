import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {logger} from '../utils/logger.js';
import {requirePool} from './pool.js';

export interface MigrationFile {
  version: string;
  name: string;
  filename: string;
  filePath: string;
  sql: string;
  checksum: string;
}

export interface MigrationExecutionResult {
  validatedCount: number;
  appliedVersions: string[];
  skippedVersions: string[];
}

const MIGRATION_FILENAME_PATTERN = /^(\d{3})_([a-z0-9_]+)\.sql$/;

const FORBIDDEN_DESTRUCTIVE_PATTERNS: Array<{pattern: RegExp; reason: string}> = [
  {pattern: /\bDROP\s+TABLE\b/i, reason: 'DROP TABLE is forbidden in non-destructive migrations'},
  {pattern: /\bDROP\s+DATABASE\b/i, reason: 'DROP DATABASE is forbidden'},
  {pattern: /\bTRUNCATE\b/i, reason: 'TRUNCATE is forbidden in non-destructive migrations'},
  {pattern: /\bDELETE\s+FROM\b/i, reason: 'DELETE FROM is forbidden in schema migrations'},
];

export function resolveMigrationsDir(customDir?: string): string {
  if (customDir) {
    return path.resolve(customDir);
  }

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);

  const candidates = [
    path.resolve(__dirname, '../../migrations'),
    path.resolve(__dirname, '../migrations'),
    path.resolve(process.cwd(), 'migrations'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }

  throw new Error(`Could not locate SQL migrations directory. Checked: ${candidates.join(', ')}`);
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();
}

export function loadAndValidateMigrations(customDir?: string): MigrationFile[] {
  const migrationsDir = resolveMigrationsDir(customDir);
  const entries = fs
    .readdirSync(migrationsDir, {withFileTypes: true})
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  if (entries.length === 0) {
    throw new Error(`No .sql migration files found in ${migrationsDir}`);
  }

  const seenVersions = new Set<string>();
  const migrations: MigrationFile[] = [];

  for (const filename of entries) {
    const match = MIGRATION_FILENAME_PATTERN.exec(filename);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${filename}". Expected format: NNN_description.sql (e.g. 001_initial_schema.sql).`
      );
    }

    const version = match[1]!;
    const name = match[2]!;

    if (seenVersions.has(version)) {
      throw new Error(`Duplicate migration version prefix "${version}" found in ${filename}.`);
    }
    seenVersions.add(version);

    const filePath = path.join(migrationsDir, filename);
    const sql = fs.readFileSync(filePath, 'utf8');
    const stripped = stripSqlComments(sql);

    if (!stripped) {
      throw new Error(`Migration file "${filename}" contains no SQL statements.`);
    }

    for (const rule of FORBIDDEN_DESTRUCTIVE_PATTERNS) {
      if (rule.pattern.test(stripped)) {
        throw new Error(`Migration "${filename}" failed safety validation: ${rule.reason}.`);
      }
    }

    const checksum = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');

    migrations.push({
      version,
      name,
      filename,
      filePath,
      sql,
      checksum,
    });
  }

  return migrations;
}

export async function runMigrations(customDir?: string): Promise<MigrationExecutionResult> {
  const migrations = loadAndValidateMigrations(customDir);
  const pool = requirePool();
  const client = await pool.connect();

  const appliedVersions: string[] = [];
  const skippedVersions: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existingResult = await client.query<{
      version: string;
      checksum: string;
    }>('SELECT version, checksum FROM schema_migrations ORDER BY version ASC');

    const appliedMap = new Map(existingResult.rows.map((row) => [row.version, row.checksum]));

    for (const migration of migrations) {
      const existingChecksum = appliedMap.get(migration.version);
      if (existingChecksum !== undefined) {
        if (existingChecksum !== migration.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration ${migration.filename}. Do not modify committed migrations.`
          );
        }
        skippedVersions.push(migration.version);
        continue;
      }

      logger.info('Applying database migration', {
        version: migration.version,
        filename: migration.filename,
      });

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, migration.checksum]
        );
        await client.query('COMMIT');
        appliedVersions.push(migration.version);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
    }

    return {
      validatedCount: migrations.length,
      appliedVersions,
      skippedVersions,
    };
  } finally {
    client.release();
  }
}

export async function getMigrationStatus(customDir?: string): Promise<
  Array<{
    version: string;
    filename: string;
    applied: boolean;
    appliedAt: string | null;
    checksumMatches: boolean | null;
  }>
> {
  const migrations = loadAndValidateMigrations(customDir);
  const pool = requirePool();

  const tableExistsResult = await pool.query<{exists: boolean}>(
    `SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'schema_migrations'
    ) AS exists`
  );

  if (!tableExistsResult.rows[0]?.exists) {
    return migrations.map((m) => ({
      version: m.version,
      filename: m.filename,
      applied: false,
      appliedAt: null,
      checksumMatches: null,
    }));
  }

  const appliedResult = await pool.query<{
    version: string;
    checksum: string;
    applied_at: Date;
  }>('SELECT version, checksum, applied_at FROM schema_migrations');

  const appliedMap = new Map(appliedResult.rows.map((row) => [row.version, row]));

  return migrations.map((m) => {
    const record = appliedMap.get(m.version);
    return {
      version: m.version,
      filename: m.filename,
      applied: Boolean(record),
      appliedAt: record ? new Date(record.applied_at).toISOString() : null,
      checksumMatches: record ? record.checksum === m.checksum : null,
    };
  });
}
