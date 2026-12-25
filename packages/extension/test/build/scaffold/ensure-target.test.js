// ensure-target + deploy-precheck: the local half runs on every verb and is
// idempotent, the network half is a deploy precheck with one opt-out flag.
// The fixture is a real consumer manifest that already satisfies the peer
// dependencies, so nothing installs: a satisfied target installing nothing is
// exactly what makes ensureTarget safe on every verb.

const path = require('path');
const jetpack = require('fs-jetpack');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const build = require(path.join(SRC, 'build.js'));
const { ensureTarget } = require(path.join(SRC, 'commands', 'lib', 'ensure-target.js'));
const { deployPrecheck } = require(path.join(SRC, 'commands', 'lib', 'deploy-precheck.js'));
const cli = require(path.join(SRC, 'cli.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, withOrigin } = require('@omega.js/extension/test');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');
const { startRegistry } = require('../../../dist/vendor/devkit/test/loopback-registry.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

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

  return { target, configPath: path.join(root, 'config', 'omega.json5') };
}

// The line the framework check prints, whatever the registry answered.
const FRESHNESS = `Checking if ${package.name} is up to date`;

/**
 * A satisfied target with two store keys to publish, checked out from its brand's own
 * repo, and the env of a laptop with no registry to reach, whose `gh`, `npm` and `sfw` are stand-ins.
 * @param {object} [answers] - What that `gh` answers, as `recordTools` takes it
 * @returns {{projectDir: string, env: object, ran: function(): string[], logger: object, lines: string[]}}
 *   `ran`, each call of a stand-in so far, and `lines`, all that `logger` was told
 */
function deployable(answers = {}) {
  const { env: { PATH }, ran } = recordTools({ gh: answers, npm: {}, sfw: {} });
  const { target: projectDir, configPath } = stageBrand(`{
    brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' },
    repo: { provider: 'github', owner: 'acme' },
    targets: { extension: { type: 'extension' } },
  }`);
  const root = path.dirname(path.dirname(configPath));
  const at = (name) => path.join(root, name);
  jetpack.write(at('package.json'), '{ "name": "staged-brand", "private": true }');
  jetpack.write(at(ENV_FILE), 'CHROME_CLIENT_ID="chrome-id"\nCHROME_CLIENT_SECRET="chrome-fixture"\n');
  withOrigin(root, 'git@github.com:acme/staged-brand-omega.git');

  const lines = [];
  const note = (line) => lines.push(line);
  return {
    projectDir,
    env: {
      ...ownEnv(CI_FLAGS),
      HOME: at('home'),
      OMEGA_HOME: at('home/.omega'),
      PATH,
      // A port fetch itself refuses, so nothing is ever asked
      npm_config_registry: 'http://127.0.0.1:1/',
    },
    ran,
    logger: { log: note, warn: note, error: note },
    lines,
  };
}

describe('ensure-target: the local half every verb runs', () => {
  test('writes on a fresh target, no-op on the rerun', async () => {
    const tmp = stageConsumer();

    const first = await ensureTarget({ projectDir: tmp });

    assert.strictEqual(first.written.length > 0, true);
    assert.strictEqual(first.changed.some((line) => line.startsWith('package.json')), true);
    // No `.env` scaffolds: a target .env is a human-only override; keys live
    // in the brand root .env.
    assert.strictEqual(jetpack.exists(path.join(tmp, ENV_FILE)), false);

    const manifest = jetpack.read(path.join(tmp, 'package.json'), 'json');
    assert.strictEqual(manifest.private, true);
    // There is no `omega setup`, so no synced script calls it
    assert.strictEqual(JSON.stringify(manifest.scripts).includes('omega setup'), false);

    // Pass two syncs one file: the firefox id pin reads the config the fresh
    // scaffold just wrote (copied verbatim, then re-emitted in the
    // defaults-merge's normalized form). Both converge on pass three.
    const second = await ensureTarget({ projectDir: tmp });
    assert.deepStrictEqual(second.written, []);
    assert.deepStrictEqual(second.changed, ['config/omega.json5']);

    const third = await ensureTarget({ projectDir: tmp });
    assert.deepStrictEqual(third, { written: [], merged: [], changed: [] });
  });

  test('a project used alone gets the root .nvmrc and devEngines, and no engines', async () => {
    const tmp = stageConsumer();
    await ensureTarget({ projectDir: tmp });

    assert.strictEqual(jetpack.read(path.join(tmp, '.nvmrc')).trim(), 'v24');
    const manifest = jetpack.read(path.join(tmp, 'package.json'), 'json');
    assert.deepStrictEqual(manifest.devEngines, { runtime: { name: 'node', version: '^24' } });
    assert.strictEqual('engines' in manifest, false);
  });

  // The brand root's two files cover every target: one inside it could name another Node.
  test('a brand target gets no .nvmrc, no engines and no devEngines', async () => {
    const { target } = stageBrand("{ brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' }, targets: { extension: { type: 'extension' } } }\n");
    await ensureTarget({ projectDir: target });

    assert.strictEqual(jetpack.exists(path.join(target, '.nvmrc')), false);
    const manifest = jetpack.read(path.join(target, 'package.json'), 'json');
    assert.deepStrictEqual(Object.keys(manifest).filter((key) => /engines/i.test(key)), []);
  });

  test('refuses a workspace root, loudly, without writing a single file', async () => {
    // A workspace root must never get a whole extension target scaffolded into
    // it (src/, hooks/, workflows, rewritten root scripts). Parity with the
    // same case in @omega.js/desktop's suite.
    const tmp = stageConsumer();
    const manifestPath = path.join(tmp, 'package.json');
    const manifest = jetpack.read(manifestPath, 'json');
    manifest.workspaces = ['packages/*'];
    jetpack.write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const before = jetpack.read(manifestPath);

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
  });

  test('pins the DERIVED firefox add-on id into the brand config, once', async () => {
    // The id is ours, not AMO's: the store adopts whatever gecko id the
    // packaged manifest carries. So the local scaffold writes the derived
    // value into the brand config before anything packages or publishes,
    // and the runner (a throwaway checkout of the mirror) never writes.
    const { target, configPath } = stageBrand(`{\n  brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' },\n  targets: { extension: { type: 'extension' } },\n}\n`);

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
  });

  test('a DECLARED firefox listing id is left alone, byte for byte', async () => {
    const source = `{\n  brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' },\n  targets: { extension: { type: 'extension', listings: { firefox: { id: 'addon@declared.example.com' } } } },\n}\n`;
    const { target, configPath } = stageBrand(source);

    const lines = [];
    await ensureTarget({ projectDir: target, log: (line) => lines.push(line) });

    assert.strictEqual(jetpack.read(configPath), source);
    assert.strictEqual(lines.some((line) => line.includes('Pinned')), false);
  });

  test('deploy precheck: --no-secrets runs no step, a bare deploy checks the framework, then publishes the secrets', { skip: NO_RECORDED_TOOLS }, async () => {
    const { projectDir, env, ran, logger, lines } = deployable();

    const skipped = await deployPrecheck({ projectDir, options: { secrets: false }, logger, env });
    assert.deepStrictEqual(skipped, { skipped: 'opt-out' });
    assert.deepStrictEqual(ran(), []);
    assert.strictEqual(lines.some((line) => line.includes(FRESHNESS)), false);

    const result = await deployPrecheck({ projectDir, options: {}, logger, env });
    assert.deepStrictEqual(result, { ran: ['framework-freshness', 'push-secrets'] });
    assert.strictEqual(lines.some((line) => line.includes(FRESHNESS)), true);
    assert.deepStrictEqual(ran(), [
      'gh api user',
      'gh secret set CHROME_CLIENT_ID --repo acme/staged-brand-omega',
      'gh secret set CHROME_CLIENT_SECRET --repo acme/staged-brand-omega',
    ]);
  });

  test('deploy precheck: a dry run over an omega that is behind installs nothing, and a line names the version a real one would install', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const registry = await startRegistry({ [package.name]: { latest: '1.1.0', versions: ['1.0.0', '1.1.0'] } });
    t.after(() => registry.close());
    const { projectDir, env, ran, logger, lines } = deployable();
    jetpack.write(path.join(projectDir, 'package.json'), `{ "name": "staged-app", "devDependencies": { "${package.name}": "1.0.0" } }`);

    await deployPrecheck({ projectDir, options: {}, logger, dryRun: true, env: { ...env, npm_config_registry: registry.url } });

    assert.deepStrictEqual(ran().filter((call) => !call.startsWith('gh ')), []);
    assert.match(lines.join('\n'), /would.*1\.1\.0/i);
  });

  // The dispatched publish reads what push-secrets sends, so that step alone is FATAL.
  test('deploy precheck: a failed framework check only warns, a signed-out gh stops the deploy', { skip: NO_RECORDED_TOOLS }, async () => {
    const { projectDir, env, ran, logger, lines } = deployable({ 'api user': { status: 1 } });
    // A manifest that names no framework has no version to check
    jetpack.write(path.join(projectDir, 'package.json'), '{ "name": "staged-app" }');

    await assert.rejects(deployPrecheck({ projectDir, options: {}, logger, env }), { message: /^push-secrets failed during the deploy precheck: GitHub CLI is not authenticated/ });
    assert.strictEqual(lines.some((line) => line.startsWith('framework-freshness failed during the deploy precheck (non-fatal)')), true);
    assert.deepStrictEqual(ran(), ['gh api user']);
  });

  test('deploy precheck: one refused secret stops the deploy, naming the key and gh\'s reason', { skip: NO_RECORDED_TOOLS }, async () => {
    const { projectDir, env, logger } = deployable({ 'secret set CHROME_CLIENT_ID': { status: 1, stderr: 'HTTP 403: no access' } });

    await assert.rejects(deployPrecheck({ projectDir, options: {}, logger, env }), { message: 'push-secrets failed during the deploy precheck: CHROME_CLIENT_ID: HTTP 403: no access' });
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
