/**
 * The project id a target answers: the config's, else its Firebase key's, else the one
 * .firebaserc names. The consistency check keeps them the same, and a fix that rewrites
 * .firebaserc must also refresh the shared context's projectId, projectUrl and
 * firebaseRC, or every later check of the run still reads the demo project.
 */

const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const ProjectIdConsistencyTest = require('../../dist/cli/commands/setup-tests/project-id-consistency.js');
const DeployCommand = require('../../dist/cli/commands/deploy.js');
const LogsCommand = require('../../dist/cli/commands/logs.js');
const { resolveProjectId } = require('../../dist/cli/utils/project-id.js');
const assert = require('node:assert/strict');
const { loadConfig } = require('../../dist/vendor/config/index.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../dist/vendor/devkit/test/recorded-tools.js');
const { ensureTargetOffline } = require('../lib/_ensure-target-offline.js');
const { describe, test, mkTmp, ownEnv, writeTree, captureConsole } = require('@omega.js/backend/test');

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

  test('a-missing-firebaserc-fails-the-check-and-its-fix-writes-one', async () => {
    const tmp = stage('real-project-abc', 'demo-stale');
    jetpack.remove(path.join(tmp, '.firebaserc'));
    const check = new ProjectIdConsistencyTest({ main: { firebaseProjectPath: tmp } });

    assert.strictEqual(await check.run(), false);
    await check.fix();

    assert.strictEqual(jetpack.read(path.join(tmp, '.firebaserc'), 'json').projects.default, 'real-project-abc');
    assert.strictEqual(await check.run(), true);
  });
});

describe('Project-id consistency: a brand target with no config file of its own', () => {
  test('an-id-only-firebaserc-holds-lands-in-the-brand-file', async () => {
    const root = writeTree({
      'config/omega.json5': "{ brand: { id: 'pid-brand', name: 'PID Brand' }, cloud: { provider: 'firebase' }, targets: { backend: { type: 'backend' } } }",
      'targets/backend/.firebaserc': '{ "projects": { "default": "real-project-abc" } }',
    }, 'backend-pid-brand-');
    const target = path.join(root, 'targets', 'backend');
    const check = new ProjectIdConsistencyTest({ main: { firebaseProjectPath: target } });
    // The staged copy of functions/ is another suite's
    check.restage = () => {};

    assert.strictEqual(await check.run(), false);
    await check.fix();

    assert.strictEqual(loadConfig(target, 'backend').config.cloud.config.projectId, 'real-project-abc');
    assert.strictEqual(jetpack.exists(path.join(target, 'config')), false, 'the target gains no file of its own');
    assert.strictEqual(await check.run(), true);
  });
});

describe('The project of a brand that holds its Firebase key', { skip: NO_RECORDED_TOOLS }, () => {
  /** The target of a brand with a made-up key in its secrets folder, its config holding this `cloud.config`. */
  function targetWithKey(cloudConfig) {
    const root = writeTree({
      'config/omega.json5': JSON.stringify({
        brand: { id: 'pid-brand', name: 'PID Brand' },
        cloud: { provider: 'firebase', config: cloudConfig },
        targets: { backend: { type: 'backend' } },
      }),
      '.omega/secrets/service-account.json': '{ "project_id": "key-project" }',
      'targets/backend/package.json': '{ "name": "pid-brand-backend", "version": "0.0.0" }',
    }, 'backend-pid-key-');

    return path.join(root, 'targets', 'backend');
  }

  /** The project each reader of a new target answers: a command that opens a Firebase client, `logs`, and the scaffold. */
  async function projectsOf(t, target) {
    captureConsole(t);
    const { env, calls } = recordTools({ gcloud: { 'logging read': { stdout: '[]' } } });

    const opened = resolveProjectId(target, { env });
    await new LogsCommand({ firebaseProjectPath: target, argv: { _: ['logs:read'] }, options: {}, env }).execute();
    await ensureTargetOffline({ projectDir: target });

    return {
      opened,
      logs: calls()[0].args.find((arg) => arg.startsWith('--project=')),
      firebaserc: jetpack.read(path.join(target, '.firebaserc'), 'json').projects.default,
    };
  }

  test('is-the-key-s-own-when-the-config-names-none', async (t) => {
    assert.deepStrictEqual(await projectsOf(t, targetWithKey({})), { opened: 'key-project', logs: '--project=key-project', firebaserc: 'key-project' });
  });

  test('is-the-key-s-own-for-the-check-too-over-an-older-firebaserc', async (t) => {
    captureConsole(t);
    const target = targetWithKey({});
    const written = (file) => jetpack.read(path.join(target, file), 'json');
    jetpack.write(path.join(target, '.firebaserc'), '{ "projects": { "default": "demo-project" } }');
    const check = new ProjectIdConsistencyTest({ main: { firebaseProjectPath: target, projectId: 'demo-project' } });
    // The staged copy of functions/ is another suite's
    check.restage = () => {};

    assert.strictEqual(await check.run(), false);
    await check.fix();

    assert.strictEqual(loadConfig(target, 'backend').config.cloud.config.projectId, 'key-project');
    assert.strictEqual(written('.firebaserc').projects.default, 'key-project');
    assert.strictEqual(written('service-account.json'), undefined, 'no made-up key stands before the brand\'s own');
    assert.strictEqual(await check.run(), true);
  });

  test('is-the-config-s-when-it-names-one', async (t) => {
    const target = targetWithKey({ projectId: 'config-project' });

    assert.deepStrictEqual(await projectsOf(t, target), { opened: 'config-project', logs: '--project=config-project', firebaserc: 'config-project' });
  });
});

describe('A .firebaserc with a comment still names the project', () => {
  /** A folder with no config, its .firebaserc commented as the Firebase CLI allows. */
  function commented() {
    return writeTree({ '.firebaserc': '{\n  // the one project of this brand\n  "projects": { "default": "acme-prod" }\n}\n' }, 'backend-firebaserc-');
  }
  const env = ownEnv(['GCLOUD_PROJECT']);

  test('for-the-commands-that-open-a-firebase-client', () => {
    assert.strictEqual(resolveProjectId(commented(), { env }), 'acme-prod');
  });

  test('for-the-deploy', async () => {
    const command = new DeployCommand({ firebaseProjectPath: commented(), argv: { _: [] }, options: {}, env });

    assert.strictEqual(await command.getProjectId(), 'acme-prod');
  });
});
