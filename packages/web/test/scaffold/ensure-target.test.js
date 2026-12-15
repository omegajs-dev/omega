/**
 * ensure-target + deploy-precheck, the two halves of setting a target up: the
 * local half runs on every verb and is idempotent, the network half is a deploy
 * precheck with one opt-out flag.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, withOrigin } = require('@omega.js/web/test');

const { ensureTarget, PROJECT_SCRIPTS } = require('../../dist/commands/lib/ensure-target.js');
const { verbScripts } = require('../../dist/vendor/devkit/verb-scripts.js');
const { CI_FLAGS } = require('../../dist/vendor/devkit/ci.js');
const { ENV_FILE } = require('../../dist/vendor/devkit/env-file.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../dist/vendor/devkit/test/recorded-tools.js');
const { deployPrecheck } = require('../../dist/commands/lib/deploy-precheck.js');
const Main = require('../../dist/cli.js');
const { webTarget } = require('../lib/web-target.js');

const quiet = { log() {}, warn() {}, error() {} };

function tmpConsumer() {
  return mkTmp('omega-ensure-');
}

/**
 * A target with two secrets to publish, checked out from its brand's own repo, and the env
 * of a laptop whose `gh` is the stand-in.
 * @param {object} [answers] - What that `gh` answers, as `recordTools` takes it
 * @returns {{projectDir: string, env: object, ran: function(): string[]}} `ran`, each `gh` call so far
 */
function deployable(answers = {}) {
  const { env: { PATH }, ran } = recordTools({ gh: answers });
  const projectDir = webTarget({
    'config/omega.json5': `{
      brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
      repo: { provider: 'github', owner: 'acme' },
      targets: { web: { type: 'web' } },
    }`,
    [ENV_FILE]: 'MY_KEY="fixture"\nMY_OTHER_KEY="second"\n',
  }, 'omega-precheck-');
  withOrigin(projectDir, 'git@github.com:acme/fixture-omega.git');

  const HOME = path.join(projectDir, 'home');
  return { projectDir, env: { ...ownEnv(CI_FLAGS), HOME, OMEGA_HOME: path.join(HOME, '.omega'), PATH }, ran };
}

describe('ensure-target', () => {
  test('ensureTarget: the verb scripts derive from the verb table, `start` among them', () => {
    const root = tmpConsumer();
    ensureTarget({ projectDir: root });

    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const derived = verbScripts('@omega.js/web');
    for (const [verb, command] of Object.entries(derived)) {
      assert.strictEqual(scripts[verb], command, `${verb} is scaffolded as its bare verb`);
    }
    assert.strictEqual(scripts.start, 'omega dev', 'the dev row derives npm\'s start');

    // No verb script is typed by hand: the manifest declares only what the table cannot derive
    const declared = require('../../package.json').projectScripts || {};
    assert.deepStrictEqual(Object.keys(declared).filter((key) => key in derived), []);
  });

  test('ensureTarget: writes on a fresh target, no-op on the rerun', () => {
    const root = tmpConsumer();

    const first = ensureTarget({ projectDir: root });
    assert.ok(first.written.length > 0, 'a fresh target gets the defaults tree');
    assert.ok(first.changed.some((line) => line.startsWith('package.json')), 'package.json is synced');
    assert.ok(fs.existsSync(path.join(root, '.github/workflows/build.yml')), 'CI workflow scaffolded');

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.deepStrictEqual(Object.fromEntries(Object.keys(PROJECT_SCRIPTS).map((key) => [key, manifest.scripts[key]])), PROJECT_SCRIPTS, 'the omega verb scripts are synced');
    assert.ok(!('setup' in manifest.scripts), 'no `setup` script: the verbs run ensureTarget themselves');
    // Every OMEGA target states its license: npm's own word for
    // closed-source commercial code, seeded only when the manifest states none
    assert.strictEqual(manifest.license, 'UNLICENSED');

    // The rerun adds nothing and syncs nothing. (One caveat, pre-existing and
    // named in `merged`: the omega.json5 seed is written verbatim on the fresh
    // pass and re-stringified by its JSON5 defaults-merge on the next one, so it
    // converges on pass three. Everything else is stable from pass two.)
    const second = ensureTarget({ projectDir: root });
    assert.deepStrictEqual(second.written, [], 'a converged target writes nothing new');
    assert.deepStrictEqual(second.changed, [], 'a converged target syncs no manifest');

    const third = ensureTarget({ projectDir: root });
    assert.deepStrictEqual(third, { written: [], merged: [], changed: [] }, 'a converged target is a total no-op');
  });

  test('ensureTarget: the AGENTS.md builder\'s warnings reach the verb, as a converged old template shows', () => {
    const root = tmpConsumer();
    fs.writeFileSync(path.join(root, 'AGENTS.md'),
      '# ========== Default Values ==========\nframework guidance\n\n# ========== Custom Values ==========\nOur deploy needs the VPN up.\n');
    const warnings = [];

    ensureTarget({ projectDir: root, warn: (line) => warnings.push(line) });
    assert.ok(warnings.some((line) => line.includes('Converged AGENTS.md')), 'a web verb prints the convergence');
    assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /VPN/, 'the notes stay');
  });

  test('ensureTarget: refuses a workspace root, loudly, without writing a single file', () => {
    // The accident: `omega deploy` at a workspace root scaffolded a whole website
    // target into it (src/, workflows, rewritten root scripts) before failing
    // anyway. Parity with the same case in @omega.js/desktop's suite.
    const root = tmpConsumer();
    const manifestPath = path.join(root, 'package.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify({ name: 'acme', private: true, workspaces: ['targets/*'] }, null, 2)}\n`);
    const before = fs.readFileSync(manifestPath, 'utf8');

    assert.throws(() => ensureTarget({ projectDir: root }), (error) => {
      assert.match(error.message, /refusing to scaffold into/);
      assert.match(error.message, /declares "workspaces"/);
      assert.ok(error.message.includes(root), `names the directory: ${error.message}`);
      return true;
    });

    assert.deepStrictEqual(fs.readdirSync(root), ['package.json'], 'nothing was scaffolded');
    assert.strictEqual(fs.readFileSync(manifestPath, 'utf8'), before, 'the manifest is byte-identical');
  });

  test('deploy precheck: --no-secrets runs no step, a bare deploy publishes the secrets', { skip: NO_RECORDED_TOOLS }, async () => {
    const { projectDir, env, ran } = deployable();

    const skipped = await deployPrecheck({ projectDir, options: { secrets: false }, logger: quiet, env });
    assert.deepStrictEqual(skipped, { skipped: 'opt-out' });
    assert.deepStrictEqual(ran(), [], '--no-secrets publishes nothing');

    const result = await deployPrecheck({ projectDir, options: {}, logger: quiet, env });
    assert.deepStrictEqual(result, { ran: ['push-secrets'] });
    assert.deepStrictEqual(ran(), ['gh api user', 'gh secret set MY_KEY --repo acme/fixture-omega', 'gh secret set MY_OTHER_KEY --repo acme/fixture-omega']);
  });

  // FATAL on all four frameworks: the runner builds with what this step sends,
  // so a refused or half publish stops the deploy before its dispatch.
  test('deploy precheck: a signed-out gh and one refused secret each stop the deploy', { skip: NO_RECORDED_TOOLS }, async () => {
    const signedOut = deployable({ 'api user': { status: 1 } });
    await assert.rejects(deployPrecheck({ ...signedOut, options: {}, logger: quiet }), { message: /^push-secrets failed during the deploy precheck: GitHub CLI is not authenticated/ });
    assert.deepStrictEqual(signedOut.ran(), ['gh api user'], 'nothing was sent');

    const half = deployable({ 'secret set MY_KEY': { status: 1, stderr: 'HTTP 403: no access' } });
    await assert.rejects(deployPrecheck({ ...half, options: {}, logger: quiet }), { message: 'push-secrets failed during the deploy precheck: MY_KEY: HTTP 403: no access' });
  });

  test('cli: no `setup` command, and a bare invocation resolves to help', () => {
    const { commandsDir, aliases, defaultCommand } = Main.config;

    assert.strictEqual(defaultCommand, 'help', 'bare `omega` prints help');
    assert.ok(!('setup' in aliases), 'the setup alias is gone');
    assert.ok(!fs.existsSync(path.join(commandsDir, 'setup.js')), 'commands/setup.js is deleted');
  });
});
