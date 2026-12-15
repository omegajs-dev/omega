/**
 * Directory service: the brand PUSHES its own entry into the PARENT project's
 * Firestore `brands` collection. The framework owes the fresh ENTRY and nothing
 * else: the hub that reads it is brand code.
 *
 * Opt-in, since the parent makes that collection world-readable. A brand with no
 * `company.id` has no directory to push into, and a demo-* brand must never
 * reach a live project. DIRECTORY_SERVICE_ACCOUNT, a path to the PARENT
 * project's service-account JSON, names the target project
 * (docs/manager/directory.md).
 */
const { isDemoProject } = require('@omega.js/config');

const { createServiceRunner } = require('../../lib/service-runner.js');
const { FirestoreREST, loadServiceAccount } = require('../../lib/firestore-rest.js');

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  setup: async (context) => {
    const { brandConfig } = context;

    if (brandConfig.directory?.enabled !== true) {
      return { skip: true, reason: 'directory.enabled is not true (the brand does not participate in a directory)' };
    }

    if (!brandConfig.company?.id) {
      return { skip: true, reason: 'the brand names no company: there is no parent directory to push into' };
    }

    const projectId = brandConfig.cloud?.config?.projectId;
    if (isDemoProject(projectId)) {
      return { skip: true, reason: `${projectId} is a demo-* (emulator-only) project — no live directory to push into` };
    }

    const { env = process.env } = context.options || {};
    const envPath = env.DIRECTORY_SERVICE_ACCOUNT;
    if (!envPath) {
      return { skip: true, reason: 'no DIRECTORY_SERVICE_ACCOUNT configured (path to the parent project\'s service-account JSON, set it in the brand .env)' };
    }

    return { db: new FirestoreREST(loadServiceAccount(envPath, context.brandRoot)) };
  },
});
