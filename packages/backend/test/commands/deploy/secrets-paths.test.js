/**
 * Test: the backend's readers of the brand secrets folder resolve the devkit
 * path. `.omega/secrets/service-account.json` has ONE spelling,
 * `SERVICE_ACCOUNT_REL` in @omega.js/devkit/service-account, so a rename moves
 * the writer and the setup check that reads the key together. Offline: the
 * brand is a temp dir holding a throwaway JSON file.
 *
 * Run (from packages/backend): npm test -- test/commands/deploy/secrets-paths.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const ServiceAccountTest = require('../../../dist/cli/commands/setup-tests/service-account.js');
const ProjectIdConsistencyTest = require('../../../dist/cli/commands/setup-tests/project-id-consistency.js');
const { SERVICE_ACCOUNT_REL } = require('../../../dist/vendor/devkit/service-account.js');
const { writeJson } = require('../../../dist/vendor/devkit/write-json.js');
require('../../../dist/vendor/devkit/test/temp-home.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

/** A brand root with a backend target under it, and (unless `withKey` is false) the minted key in its ONE home. */
function seedBrand({ withKey = true } = {}) {
  const root = fs.realpathSync(mkTmp('omega-secrets-paths-'));
  const targetDir = path.join(root, 'targets', 'backend');

  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    targets: { backend: { type: 'backend' } },
  }));
  jetpack.dir(targetDir);
  if (withKey) {
    writeJson(path.join(root, SERVICE_ACCOUNT_REL), { project_id: 'fixture-project' });
  }

  return { root, targetDir };
}

describe('Backend secrets paths', () => {
  test('the-service-account-check-reads-the-devkit-path', async () => {
    const { root, targetDir } = seedBrand();
    const check = new ServiceAccountTest({ main: { firebaseProjectPath: targetDir } });

    assert.strictEqual(check.resolveSaPath(), path.join(root, SERVICE_ACCOUNT_REL));

    jetpack.remove(root);
  });

  test('the-project-id-check-reads-the-brand-root-key-through-the-same-resolver', async () => {
    // No key at the target root, one at the brand's secrets home: the
    // project-id check reads the same file the service-account check does.
    const { root, targetDir } = seedBrand();
    const check = new ProjectIdConsistencyTest({ main: { firebaseProjectPath: targetDir } });

    try {
      const sources = check.getProjectIdSources();

      assert.strictEqual(sources.serviceAccount.exists, true, 'the brand-root key is found');
      assert.strictEqual(sources.serviceAccount.projectId, 'fixture-project', 'and its project id is the one read');
    } finally {
      jetpack.remove(root);
    }
  });

  test('with-no-key-anywhere-the-write-default-is-the-target-root', async () => {
    // Nothing to read, so the check names where its fix would write.
    const { root, targetDir } = seedBrand({ withKey: false });
    const check = new ServiceAccountTest({ main: { firebaseProjectPath: targetDir } });
    const sources = new ProjectIdConsistencyTest({ main: { firebaseProjectPath: targetDir } }).getProjectIdSources();

    try {
      assert.strictEqual(check.resolveSaPath(), path.join(targetDir, 'service-account.json'), 'the target-root path is the write default');
      assert.deepStrictEqual(sources.serviceAccount, { exists: false, projectId: null }, 'the project-id check reads nothing');
    } finally {
      jetpack.remove(root);
    }
  });
});
