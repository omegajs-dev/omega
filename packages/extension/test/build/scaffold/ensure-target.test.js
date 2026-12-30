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
const { NO_REGISTRY } = require('../../../dist/vendor/devkit/test/loopback-registry.js');
const { omegaOut } = require('../../../dist/vendor/devkit/test/omega-out.js');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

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

/**
 * A satisfied target with two store keys to publish, checked out from its brand's own
 * repo, and the env of a laptop with no registry to reach, whose `gh`, `npu`, `sfw` and `npm` are stand-ins.
 * @param {object} [answers] - What that `gh` answers, as `recordTools` takes it
 * @returns {{projectDir: string, env: object, ran: function(): string[], installs: function(): string[], logger: object, lines: string[]}}
 *   `ran`, each `gh` call so far, `installs`, each install started so far, and `lines`, all that `logger` was told
 */
function deployable(answers = {}) {
  const { env: { PATH }, ran } = recordTools({ gh: answers, ...INSTALL_TOOLS });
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
      ...NO_REGISTRY,
    },
    ran: () => ran().filter((command) => command.startsWith('gh ')),
    installs: () => ran().filter((command) => command.includes(' install')),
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

  test('a script that calls a function by its raw address is named with its line, and the scaffold goes on', async () => {
    const tmp = stageConsumer();
    const script = path.join('src', 'essays.js');
    jetpack.write(path.join(tmp, script), "\nfetch('https://us-central1-acme.cloudfunctions.net/essays');\n");
    const warnings = [];

    const { written } = await ensureTarget({ projectDir: tmp, warn: (line) => warnings.push(line) });

    assert.ok(warnings.some((line) => line.includes(`${script}:2: `)), `no warning names the call: ${warnings.join(' | ')}`);
    assert.ok(written.length > 0, 'the defaults tree is written');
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

  test('deploy precheck: --no-secrets runs no step, a bare deploy looks for a newer omega, publishes the secrets, then looks for old ones', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { projectDir, env, ran, logger } = deployable();
    Object.assign(env, (await omegaOut(t, projectDir, package.name, { installed: '1.0.0', latest: '1.0.0' })).setting);

    const skipped = await deployPrecheck({ projectDir, options: { secrets: false }, logger, env });
    assert.deepStrictEqual(skipped, { skipped: 'opt-out' });
    assert.deepStrictEqual(ran(), []);

    const result = await deployPrecheck({ projectDir, options: {}, logger, env });
    assert.deepStrictEqual(result, { ran: ['omega-release', 'push-secrets', 'stale-secrets'] });
    assert.deepStrictEqual(ran().filter((call) => !call.startsWith('gh secret list ')), [
      'gh api user',
      'gh secret set CHROME_CLIENT_ID --repo acme/staged-brand-omega',
      'gh secret set CHROME_CLIENT_SECRET --repo acme/staged-brand-omega',
    ]);
  });

  test('deploy precheck: a real deploy of an extension that is behind says so, installs nothing and leaves package.json byte for byte as it was', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { projectDir, env, installs, logger, lines } = deployable();
    Object.assign(env, (await omegaOut(t, projectDir, package.name, { installed: '1.0.0', latest: '1.1.0' })).setting);
    const manifest = path.join(projectDir, 'package.json');
    const before = jetpack.read(manifest);

    await deployPrecheck({ projectDir, options: {}, logger, env });

    assert.deepStrictEqual(installs(), []);
    assert.strictEqual(jetpack.read(manifest), before);
    assert.strictEqual(lines.some((line) => line.includes('omega 1.1.0 is out, and this target has 1.0.0')), true, lines.join('\n'));
  });

  // The dispatched publish reads what push-secrets sends, so that step alone is FATAL.
  test('deploy precheck: a registry that does not answer only warns, a signed-out gh stops the deploy', { skip: NO_RECORDED_TOOLS }, async () => {
    const { projectDir, env, ran, logger, lines } = deployable({ 'api user': { status: 1 } });

    await assert.rejects(deployPrecheck({ projectDir, options: {}, logger, env }), { message: /^push-secrets failed during the deploy precheck: GitHub CLI is not authenticated/ });
    assert.strictEqual(lines.some((line) => line.startsWith('omega-release failed during the deploy precheck (non-fatal)')), true, lines.join('\n'));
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
