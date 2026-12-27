/**
 * Test: where the backend's setup checks look for the ways in: the Firebase key,
 * at the target's root or in the brand's `.omega/secrets/`, the place `omega manage`
 * saves it at, and the sign-in of the `firebase` program. Offline: the brand is a
 * temp dir holding a throwaway JSON file, and `firebase` a stand-in that is signed out.
 *
 * Run (from packages/backend): npm test -- test/commands/deploy/secrets-paths.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const ServiceAccountTest = require('../../../dist/cli/commands/setup-tests/service-account.js');
const ProjectIdConsistencyTest = require('../../../dist/cli/commands/setup-tests/project-id-consistency.js');
const FirebaseAuthTest = require('../../../dist/cli/commands/setup-tests/firebase-auth.js');
const { writeJson } = require('../../../dist/vendor/devkit/write-json.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/backend/test');

const BRAND_KEY = path.join('.omega', 'secrets', 'service-account.json');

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
    writeJson(path.join(root, BRAND_KEY), { project_id: 'fixture-project' });
  }

  return { root, targetDir };
}

describe('Backend secrets paths', () => {
  test('the-service-account-check-reads-the-brand-s-key-in-its-secrets-folder', async () => {
    const { root, targetDir } = seedBrand();
    const check = new ServiceAccountTest({ main: { firebaseProjectPath: targetDir } });

    assert.strictEqual(check.resolveSaPath(), path.join(root, BRAND_KEY));
  });

  test('the-project-id-check-reads-the-brand-root-key-through-the-same-resolver', async () => {
    // No key at the target root, one at the brand's secrets home: the
    // project-id check reads the same file the service-account check does.
    const { targetDir } = seedBrand();
    const check = new ProjectIdConsistencyTest({ main: { firebaseProjectPath: targetDir } });
    const sources = check.getProjectIdSources();

    assert.strictEqual(sources.serviceAccount.exists, true, 'the brand-root key is found');
    assert.strictEqual(sources.serviceAccount.projectId, 'fixture-project', 'and its project id is the one read');
  });

  test('with-no-key-anywhere-the-write-default-is-the-target-root', async () => {
    // Nothing to read, so the check names where its fix would write.
    const { targetDir } = seedBrand({ withKey: false });
    const check = new ServiceAccountTest({ main: { firebaseProjectPath: targetDir } });
    const sources = new ProjectIdConsistencyTest({ main: { firebaseProjectPath: targetDir } }).getProjectIdSources();

    assert.strictEqual(check.resolveSaPath(), path.join(targetDir, 'service-account.json'), 'the target-root path is the write default');
    assert.deepStrictEqual(sources.serviceAccount, { exists: false, projectId: null }, 'the project-id check reads nothing');
  });

  test('a-computer-signed-out-of-firebase-is-told-the-command-that-signs-in', async () => {
    const bin = mkTmp('omega-signed-out-');
    fs.writeFileSync(path.join(bin, 'firebase'), '#!/bin/sh\necho "Error: Failed to authenticate" >&2\nexit 1\n', { mode: 0o755 });
    const check = new FirebaseAuthTest({ main: { env: ownEnv({ PATH: [bin, process.env.PATH].join(path.delimiter) }) } });

    assert.strictEqual(await check.run(), 'warn');
    assert.ok(check.getWarning().join('\n').includes('firebase login'), check.getWarning().join('\n'));
  });
});
