// ensure-target + deploy-precheck: the local half runs on every verb and is
// idempotent, the network half is a deploy precheck with one opt-out flag.
// The fixture is a real consumer manifest that already satisfies the peer
// dependencies, so nothing installs: a satisfied target installing nothing is
// exactly what makes ensureTarget safe on every verb.

require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');

const SRC = path.join(__dirname, '..', '..', 'dist');
const build = require(path.join(SRC, 'build.js'));
const { ensureTarget } = require(path.join(SRC, 'commands', 'lib', 'ensure-target.js'));
const { deployPrecheck } = require(path.join(SRC, 'commands', 'lib', 'deploy-precheck.js'));
const cli = require(path.join(SRC, 'cli.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/extension/test');
const { ENV_FILE } = require('../../dist/vendor/devkit/env-file.js');

const package = build.getPackage('main');

// The manifest of a consumer whose peer deps are already satisfied (the steady
// state, where ensurePeerDependencies installs nothing).
function consumerManifest() {
  const devDependencies = { [package.name]: `^${package.version}` };
  for (const [name, ver] of Object.entries(package.peerDependencies || {})) {
    devDependencies[name] = ver;
  }
  return `${JSON.stringify({ name: 'staged-app', version: '1.0.0', devDependencies }, null, 2)}\n`;
}

function stageConsumer() {
  const tmp = mkTmp('extension-ensure-');
  jetpack.write(path.join(tmp, 'package.json'), consumerManifest());
  return tmp;
}

// A BRAND tree: the target under targets/<name>, the config at the brand root.
// That is the shape findBrandRoot resolves, and the one the firefox id is
// pinned into.
function stageBrand(config) {
  const root = mkTmp('extension-ensure-brand-');
  const target = path.join(root, 'targets', 'extension');

  jetpack.write(path.join(root, 'config', 'omega.json5'), config);
  jetpack.write(path.join(target, 'package.json'), consumerManifest());

  return { root, target, configPath: path.join(root, 'config', 'omega.json5') };
}

describe('ensure-target: the local half every verb runs (#675)', () => {
  test('writes on a fresh target, no-op on the rerun', async () => {
    const tmp = stageConsumer();

    try {
      const first = await ensureTarget({ projectDir: tmp });

      assert.strictEqual(first.written.length > 0, true);
      assert.strictEqual(first.changed.some((line) => line.startsWith('package.json')), true);
      // No `.env` scaffolds: a target .env is a human-only override; keys live
      // in the brand root .env.
      assert.strictEqual(jetpack.exists(path.join(tmp, ENV_FILE)), false);

      const manifest = jetpack.read(path.join(tmp, 'package.json'), 'json');
      assert.strictEqual(manifest.private, true);
      // The synced scripts never mention the retired command
      assert.strictEqual(JSON.stringify(manifest.scripts).includes('omega setup'), false);

      // Pass two syncs one file: the firefox id pin reads the config the fresh
      // scaffold just wrote (copied verbatim, then re-emitted in the
      // defaults-merge's normalized form). Both converge on pass three.
      const second = await ensureTarget({ projectDir: tmp });
      assert.deepStrictEqual(second.written, []);
      assert.deepStrictEqual(second.changed, ['config/omega.json5']);

      const third = await ensureTarget({ projectDir: tmp });
      assert.deepStrictEqual(third, { written: [], merged: [], changed: [] });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('refuses a workspace root, loudly, without writing a single file (#699)', async () => {
    // A workspace root must never get a whole extension target scaffolded into
    // it (src/, hooks/, workflows, rewritten root scripts). Parity with the
    // same case in @omega.js/desktop's suite.
    const tmp = stageConsumer();
    const manifestPath = path.join(tmp, 'package.json');
    const manifest = jetpack.read(manifestPath, 'json');
    manifest.workspaces = ['packages/*'];
    jetpack.write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const before = jetpack.read(manifestPath);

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
      assert.strictEqual(refusal.message.includes(tmp), true);

      // Nothing scaffolded, and the manifest is byte-identical.
      assert.deepStrictEqual(jetpack.list(tmp), ['package.json']);
      assert.strictEqual(jetpack.read(manifestPath), before);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('pins the DERIVED firefox add-on id into the brand config, once (#893)', async () => {
    // The id is ours, not AMO's: the store adopts whatever gecko id the
    // packaged manifest carries. So the local scaffold writes the derived
    // value into the brand config before anything packages or publishes,
    // and the runner (a throwaway checkout of the mirror) never writes.
    const { root, target, configPath } = stageBrand(`{\n  brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' },\n  targets: { extension: { type: 'extension' } },\n}\n`);

    try {
      const lines = [];
      const first = await ensureTarget({ projectDir: target, log: (line) => lines.push(line) });

      const written = jetpack.read(configPath);
      assert.ok(written.includes('listings'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('listings')}`);
      assert.ok(written.includes('extension@staged.example.com'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('extension@staged.example.com')}`);
      // The brand's own file is EDITED, never rewritten: every other key survives
      assert.ok(written.includes("name: 'Staged'"), `expected ${JSON.stringify(written)} to include ${JSON.stringify("name: 'Staged'")}`);

      assert.strictEqual(first.changed.some((line) => line.includes('config/omega.json5')), true);
      assert.strictEqual(lines.some((line) => line.includes('Pinned targets.extension.listings.firefox.id = extension@staged.example.com')), true);

      // The rerun reads its own pin and changes nothing at all.
      const rerunLines = [];
      const second = await ensureTarget({ projectDir: target, log: (line) => rerunLines.push(line) });

      assert.strictEqual(jetpack.read(configPath), written);
      assert.strictEqual(second.changed.some((line) => line.includes('config/omega.json5')), false);
      assert.strictEqual(rerunLines.some((line) => line.includes('Pinned')), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a DECLARED firefox listing id is left alone, byte for byte (#893)', async () => {
    const source = `{\n  brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' },\n  targets: { extension: { type: 'extension', listings: { firefox: { id: 'addon@declared.example.com' } } } },\n}\n`;
    const { root, target, configPath } = stageBrand(source);

    try {
      const lines = [];
      await ensureTarget({ projectDir: target, log: (line) => lines.push(line) });

      assert.strictEqual(jetpack.read(configPath), source);
      assert.strictEqual(lines.some((line) => line.includes('Pinned')), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('deploy precheck: --no-secrets skips every step, bare deploy runs it', async () => {
    const quiet = { log() {}, warn() {}, error() {} };
    const ran = [];
    const steps = [{ name: 'framework-freshness', run: () => { ran.push('framework-freshness'); } }];

    const skipped = await deployPrecheck({ projectDir: '/tmp/x', options: { secrets: false }, logger: quiet, steps });
    assert.deepStrictEqual(skipped, { skipped: 'opt-out' });
    assert.deepStrictEqual(ran, []);

    const result = await deployPrecheck({ projectDir: '/tmp/x', options: {}, logger: quiet, steps });
    assert.deepStrictEqual(ran, ['framework-freshness']);
    assert.deepStrictEqual(result.ran, ran);
  });

  test('cli: no `setup` command, a bare invocation resolves to help, and no `migrate` command', () => {
    const { commandsDir, aliases, defaultCommand } = cli.config;

    assert.strictEqual(defaultCommand, 'help');
    assert.strictEqual('setup' in aliases, false);
    assert.strictEqual(jetpack.exists(path.join(commandsDir, 'setup.js')), false);

    // The hook-layout move is a leg of the brand root's `omega migrate`,
    // reached through the `./migrate` entry, never a command of this CLI.
    assert.strictEqual('migrate' in aliases, false);
    assert.strictEqual(jetpack.exists(path.join(commandsDir, 'migrate.js')), false);
  });
});
