// ensure-target + deploy-precheck: the local half runs on every verb and is idempotent,
// the network half is a deploy precheck with one opt-out flag. The fixture is a real
// consumer manifest that already satisfies the peer dependencies, so nothing installs:
// a satisfied target installing nothing is what makes ensureTarget safe on every verb.

const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');

const SRC = path.join(__dirname, '..', '..', 'dist');
const build = require(path.join(SRC, 'build.js'));
const { ensureTarget } = require(path.join(SRC, 'commands', 'lib', 'ensure-target.js'));
const { deployPrecheck } = require(path.join(SRC, 'commands', 'lib', 'deploy-precheck.js'));
const cli = require(path.join(SRC, 'cli.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../dist/vendor/devkit/env-file.js');

const package = build.getPackage('main');

// A consumer whose peer deps are already satisfied: the steady state.
function stageConsumer(dir) {
  const tmp = dir || mkTmp('desktop-ensure-');
  const devDependencies = { [package.name]: `^${package.version}` };
  for (const [name, ver] of Object.entries(package.peerDependencies || {})) {
    devDependencies[name] = ver;
  }
  jetpack.write(path.join(tmp, 'package.json'), `${JSON.stringify({ name: 'staged-app', version: '1.0.0', devDependencies }, null, 2)}\n`);
  return tmp;
}

describe('ensure-target: the local half every verb runs (#675)', () => {
  test('writes on a fresh target, no-op on the rerun', async () => {
    const tmp = stageConsumer();

    try {
      const first = await ensureTarget({ projectDir: tmp });

      assert.strictEqual(first.written.length > 0, true);
      assert.strictEqual(first.changed.some((line) => line.startsWith('package.json')), true);
      assert.ok(jetpack.exists(path.join(tmp, '.nvmrc')));
      // No `.env` scaffolds: a target .env is a human-only override; keys live
      // in the brand root .env.
      assert.strictEqual(jetpack.exists(path.join(tmp, ENV_FILE)), false);

      const manifest = jetpack.read(path.join(tmp, 'package.json'), 'json');
      assert.strictEqual(manifest.main, 'dist/main.bundle.js');
      assert.strictEqual(manifest.private, true);
      // The synced scripts never mention the retired command
      const scripts = JSON.stringify(manifest.scripts);
      assert.ok(!scripts.includes('omega setup'), `expected ${JSON.stringify(scripts)} not to include ${JSON.stringify('omega setup')}`);

      // The rerun adds nothing and syncs nothing.
      const second = await ensureTarget({ projectDir: tmp });
      assert.deepStrictEqual(second, { written: [], merged: [], changed: [] });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('refuses a workspace root, loudly, leaving its AGENTS.md and .gitignore byte-identical (#699, #973)', async () => {
    // The accident it guards: `omega deploy` at a workspace root scaffolding a whole
    // desktop target into it (gulpfile, src/, hooks/, workflows, rewritten root
    // scripts) before failing anyway.
    const tmp = stageConsumer();
    const manifestPath = path.join(tmp, 'package.json');
    const manifest = jetpack.read(manifestPath, 'json');
    manifest.workspaces = ['packages/*'];
    jetpack.write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const before = jetpack.read(manifestPath);
    // A root's hand-authored AGENTS.md and .gitignore are what the marker
    // merge rewrites in place: `#` headings and blank lines are its comments.
    const agentsDoc = '# Monorepo\n\n## HARD RULES\n\n1. Rule one.\n';
    const ignoreFile = '# Dependencies\nnode_modules/\n\n# Scratch\n.temp/\n';
    jetpack.write(path.join(tmp, 'AGENTS.md'), agentsDoc);
    jetpack.write(path.join(tmp, '.gitignore'), ignoreFile);

    try {
      let refusal = null;
      try {
        await ensureTarget({ projectDir: tmp });
      } catch (e) {
        refusal = e;
      }

      assert.ok(refusal);
      assert.match(refusal.message, /refusing to scaffold into/);
      assert.match(refusal.message, /declares "workspaces"/);
      assert.ok(refusal.message.includes(tmp), `expected ${JSON.stringify(refusal.message)} to include ${JSON.stringify(tmp)}`);

      // Nothing scaffolded, and every root file is byte-identical.
      assert.deepStrictEqual(jetpack.list(tmp).sort(), ['.gitignore', 'AGENTS.md', 'package.json']);
      assert.strictEqual(jetpack.read(manifestPath), before);
      assert.strictEqual(jetpack.read(path.join(tmp, 'AGENTS.md')), agentsDoc);
      assert.strictEqual(jetpack.read(path.join(tmp, '.gitignore')), ignoreFile);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('deploy precheck: --no-secrets skips every step, bare deploy runs them in order', async () => {
    const quiet = { log() {}, warn() {}, error() {} };
    const ran = [];
    const steps = ['framework-freshness', 'validate-certs', 'provision-repos', 'push-secrets']
      .map((name) => ({ name, run: () => { ran.push(name); } }));

    const skipped = await deployPrecheck({ projectDir: '/tmp/x', options: { secrets: false }, logger: quiet, steps });
    assert.deepStrictEqual(skipped, { skipped: 'opt-out' });
    assert.deepStrictEqual(ran, []);

    const result = await deployPrecheck({ projectDir: '/tmp/x', options: {}, logger: quiet, steps });
    assert.deepStrictEqual(ran, ['framework-freshness', 'validate-certs', 'provision-repos', 'push-secrets']);
    assert.deepStrictEqual(result.ran, ran);
  });

  // Both SIGNING rungs stop the deploy instead of narrating it: a
  // refused or half secret publish hands CI a set it cannot sign with.
  test('deploy precheck: validate-certs and push-secrets are FATAL (#891)', () => {
    const { STEPS } = require(path.join(SRC, 'commands', 'lib', 'deploy-precheck.js'));

    assert.deepStrictEqual(STEPS.map((step) => step.name), ['framework-freshness', 'validate-certs', 'provision-repos', 'push-secrets']);
    assert.deepStrictEqual(STEPS.filter((step) => step.fatal === true).map((step) => step.name), ['validate-certs', 'push-secrets']);
  });

  test('cli: no `setup` command, and a bare invocation resolves to help', () => {
    const { commandsDir, aliases, defaultCommand } = cli.config;

    assert.strictEqual(defaultCommand, 'help');
    assert.strictEqual('setup' in aliases, false);
    assert.strictEqual(jetpack.exists(path.join(commandsDir, 'setup.js')), false);
  });
});
