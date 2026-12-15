/**
 * Migrations service: only runs when --migration is set (bare = all of them,
 * --migration=<name> = that one), and even then as an AUDIT that writes nothing
 * until `--execute`.
 *
 * A `local: true` operation works on the brand's own files, so it needs neither
 * a backend target nor a service account.
 *
 * A new migration is a handler in ensure/ plus its row in operations.js
 * OPERATIONS.migrations. What each one does: docs/manager/migrations.md.
 */
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { hasTargetOfType } = require('@omega.js/config');
const { SERVICE_ACCOUNT_REL } = require('@omega.js/devkit/service-account');

const { createServiceRunner } = require('../../lib/service-runner.js');
const { FirestoreREST, loadServiceAccount } = require('../../lib/firestore-rest.js');
const { createAuthAdmin } = require('../../lib/auth-admin.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  setup: (context) => {
    const { options, operations } = context;

    if (!options?.migration) {
      return { skip: true, reason: '--migration flag not set' };
    }

    // Filter to a specific migration if a name was provided (--migration=users)
    const migrationName = typeof options.migration === 'string' ? options.migration : null;
    const filteredOperations = migrationName
      ? operations.filter((op) => op.name === migrationName)
      : operations;

    if (migrationName && filteredOperations.length === 0) {
      console.log(`    ${chalk.yellow('⚠')} ${chalk.yellow(`Migration "${chalk.cyan(migrationName)}" not found. Available: ${chalk.cyan(operations.map((op) => op.name).join(', '))}`)}`);

      return { skip: true, reason: `migration "${migrationName}" not found` };
    }

    // Log skipped migrations
    if (migrationName) {
      for (const op of operations.filter((o) => o.name !== migrationName)) {
        console.log(`    ${chalk.dim(`⊘ ${op.name}: skipped (--migration=${migrationName})`)}`);
      }
    }

    // Firestore gates apply only to the migrations that actually touch it —
    // a `local: true` migration works on the brand's own files, so it runs on
    // a brand with no backend at all
    const needsFirestore = filteredOperations.some((op) => !op.local);

    if (needsFirestore && !hasTargetOfType(context.brandConfig, 'backend')) {
      return { skip: true, reason: 'no backend target' };
    }

    // Skip for shared Firebase projects — migrations iterate whole collections,
    // so the owning brand's run covers the project; per-shared-brand runs would
    // just repeat the same migration against the same Firestore
    if (needsFirestore && context.brandConfig.cloud?.shared === true) {
      return { skip: true, reason: 'shared Firebase project (owning brand runs migrations)' };
    }

    if (!needsFirestore) {
      return { operations: filteredOperations };
    }

    if (!jetpack.exists(join(context.brandRoot, SERVICE_ACCOUNT_REL))) {
      return { skip: true, reason: `no service account at ${SERVICE_ACCOUNT_REL} (run the cloud service first)` };
    }

    const serviceAccount = loadServiceAccount(SERVICE_ACCOUNT_REL, context.brandRoot);
    return { operations: filteredOperations, authAdmin: createAuthAdmin(serviceAccount), firestore: new FirestoreREST(serviceAccount) };
  },
});
