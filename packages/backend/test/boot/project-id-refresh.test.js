/**
 * Project-id consistency — the shared-context refresh contract.
 *
 * self.projectId is snapshotted from .firebaserc at setup boot; when the
 * consistency fix rewrites .firebaserc FROM config (demo → real swap), it must
 * ALSO refresh self.projectId/projectUrl/firebaseRC — otherwise every later
 * check's isDemoProject gate keeps demo semantics for the rest of the run
 * (caught live on omegajs-playground: check 39 skipped real campaign seeding
 * because self still said demo-omega).
 */

const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const ProjectIdConsistencyTest = require('../../dist/cli/commands/setup-tests/project-id-consistency.js');
require('../../dist/vendor/devkit/test/temp-home.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

function stage(configProjectId, firebasercProjectId) {
  const tmp = mkTmp('backend-pid-');

  jetpack.write(path.join(tmp, 'config', 'omega.json5'), [
    '{',
    '  brand: { id: "pid-brand", name: "PID Brand" },',
    `  cloud: { provider: "firebase", config: { projectId: "${configProjectId}" } },`,
    '  targets: { backend: { type: "backend" } },',
    '}',
  ].join('\n'));
  jetpack.write(path.join(tmp, '.firebaserc'), `${JSON.stringify({ projects: { default: firebasercProjectId } }, null, 2)}\n`);
  jetpack.dir(path.join(tmp, 'functions'));

  return tmp;
}

describe('Project-id consistency: fix refreshes the shared setup context', () => {
  test('demo-to-real-swap-refreshes-self-projectid', async () => {
    const tmp = stage('real-project-abc', 'demo-stale');
    const self = {
      firebaseProjectPath: tmp,
      projectId: 'demo-stale',
      projectUrl: 'https://console.firebase.google.com/project/demo-stale',
      firebaseRC: { projects: { default: 'demo-stale' } },
    };

    const check = new ProjectIdConsistencyTest({ main: self });
    assert.strictEqual(await check.run(), false, 'mismatch detected');

    await check.fix();

    // The derived artifact follows config…
    const firebaserc = JSON.parse(jetpack.read(path.join(tmp, '.firebaserc')));
    assert.strictEqual(firebaserc.projects.default, 'real-project-abc', '.firebaserc rewritten from config');

    // …and the SHARED context follows too: later checks must see truth
    assert.strictEqual(self.projectId, 'real-project-abc', 'self.projectId refreshed');
    assert.strictEqual(self.firebaseRC.projects.default, 'real-project-abc', 'self.firebaseRC refreshed');
    assert.ok(self.projectUrl.includes('real-project-abc'), 'self.projectUrl refreshed');
    assert.strictEqual(check.isDemoProject, false, 'demo gate now reads the real id');

    assert.strictEqual(await check.run(), true, 'idempotent: rerun passes');
    jetpack.remove(tmp);
  });
});
