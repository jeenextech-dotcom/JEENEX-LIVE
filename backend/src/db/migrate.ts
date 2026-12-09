import {getEnv} from '../config/env.js';
import {logger} from '../utils/logger.js';
import {getMigrationStatus, loadAndValidateMigrations, runMigrations} from './migrator.js';
import {closePool} from './pool.js';

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  getEnv();

  if (args.has('--validate')) {
    const migrations = loadAndValidateMigrations();
    logger.info('SQL migrations validated successfully', {
      count: migrations.length,
      files: migrations.map((m) => m.filename),
    });
    return;
  }

  if (args.has('--status')) {
    const status = await getMigrationStatus();
    console.log(JSON.stringify({migrations: status}, null, 2));
    return;
  }

  const result = await runMigrations();
  logger.info('Database migrations completed', {
    validatedCount: result.validatedCount,
    appliedVersions: result.appliedVersions,
    skippedVersions: result.skippedVersions,
  });
}

main()
  .catch((error) => {
    logger.error('Migration command failed', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
