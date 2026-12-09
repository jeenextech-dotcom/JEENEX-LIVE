import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {loadAndValidateMigrations, runMigrations} from '../src/db/migrator.js';
import {checkDatabaseHealth, closePool} from '../src/db/pool.js';

describe('PostgreSQL migrations and optional live DB verification', () => {
  it('validates versioned SQL migrations and required schema tables', () => {
    const migrations = loadAndValidateMigrations();
    assert.ok(migrations.length >= 1);
    assert.equal(migrations[0]?.version, '001');
    assert.equal(migrations[0]?.filename, '001_initial_schema.sql');

    const sql = migrations[0]!.sql;
    const requiredTables = [
      'users',
      'platform_connections',
      'live_sessions',
      'live_session_destinations',
      'scheduled_lives',
      'audit_logs',
    ];

    for (const table of requiredTables) {
      assert.ok(
        sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
        `Expected idempotent table creation for ${table}`
      );
    }

    assert.ok(
      sql.includes('UNIQUE (user_id, platform, platform_account_id)'),
      'Expected unique constraint on platform_connections(user_id, platform, platform_account_id)'
    );
  });

  it('runs real PostgreSQL connection and migration check only when DATABASE_URL is set', async () => {
    if (!process.env.DATABASE_URL) {
      const health = await checkDatabaseHealth();
      assert.equal(health.status, 'not_configured');
      assert.equal(health.connected, false);
      return;
    }

    const health = await checkDatabaseHealth();
    assert.equal(health.connected, true);
    const migrationResult = await runMigrations();
    assert.ok(migrationResult.validatedCount >= 1);
    await closePool();
  });
});
