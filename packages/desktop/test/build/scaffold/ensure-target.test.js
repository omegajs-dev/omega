// ensure-target + deploy-precheck: the local half runs on every verb and is idempotent,
// the network half is a deploy precheck with one opt-out flag. The fixture is a real
// consumer manifest that already satisfies the peer dependencies, so nothing installs:
// a satisfied target installing nothing is what makes ensureTarget safe on every verb.

const path = require('path');
const jetpack = require('fs-jetpack');

const { SRC, inProject } = require('../../lib/_in-project.js');
const build = require(path.join(SRC, 'build.js'));
const { ensureTarget } = require(path.join(SRC, 'commands', 'lib', 'ensure-target.js'));
const cli = require(path.join(SRC, 'cli.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, withOrigin } = require('@omega.js/desktop/test');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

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

// The line the framework check prints, whatever the registry answered.
const FRESHNESS = `Checking if ${package.name} is up to date`;

/**
 * A satisfied target of a brand checked out from its own repo, and its precheck run on
 * a laptop with no registry to reach, whose `gh` is the stand-in. The certificate is a
 * URL, so the signing check asks no keychain.
 * @param {object} [answers] - What that `gh` answers, as `recordTools` takes it
 * @param {object} [vars] - More vars of that laptop's env
 * @returns {{projectDir: string, precheck: function(object=): Promise<object>, ran: function(): string[], lines: string[]}}
 *   `precheck(options)`, the precheck run in the target, `ran`, each `gh` call so far, and `lines`, all it logged
 */
function deployable(answers = {}, vars = {}) {
  const { env: { PATH }, ran } = recordTools({ gh: answers });
  const root = mkTmp('desktop-precheck-');
  const at = (name) => path.join(root, name);
  const projectDir = stageConsumer(at('targets/desktop'));
  jetpack.write(at('package.json'), '{ "name": "staged-brand", "private": true }');
  jetpack.write(at('config/omega.json5'), `{
    brand: { id: 'staged-brand', name: 'Staged', url: 'https://staged.example.com' },
    repo: { provider: 'github', owner: 'acme' },
    platforms: { windows: { formats: { nsis: false } }, linux: { formats: { snap: false } } },
    targets: { desktop: { type: 'desktop' } },
  }`);
  jetpack.write(at(ENV_FILE), 'MY_KEY="fixture"\nMY_OTHER_KEY="second"\n');
  withOrigin(root, 'git@github.com:acme/staged-brand-omega.git');

  const env = {
    ...ownEnv([...CI_FLAGS, 'APPLE_API_KEY', 'GITHUB_TOKEN']),
    HOME: at('home'),
    OMEGA_HOME: at('home/.omega'),
    PATH,
    // A port fetch itself refuses, so nothing is ever asked
    npm_config_registry: 'http://127.0.0.1:1/',
    GH_TOKEN: 'fixture',
    CSC_LINK: 'https://staged.example.com/dev-id.p12',
    CSC_KEY_PASSWORD: 'fixture',
    ...vars,
  };
  const lines = [];
  const note = (line) => lines.push(line);
  const logger = { log: note, warn: note, error: note };
  return {
    projectDir,
    precheck: (options = {}) => inProject(projectDir, ({ deployPrecheck }) => deployPrecheck({ projectDir, options, logger, env }), 'commands/lib/deploy-precheck.js', { env }),
    ran,
    lines,
  };
}

describe('ensure-target: the local half every verb runs', () => {
  test('writes on a fresh target, no-op on the rerun', async () => {
    const tmp = stageConsumer();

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
    // There is no `omega setup`, so no synced script calls it
    const scripts = JSON.stringify(manifest.scripts);
    assert.ok(!scripts.includes('omega setup'), `expected ${JSON.stringify(scripts)} not to include ${JSON.stringify('omega setup')}`);

    // The rerun adds nothing and syncs nothing.
    const second = await ensureTarget({ projectDir: tmp });
    assert.deepStrictEqual(second, { written: [], merged: [], changed: [] });
  });

  test('refuses a workspace root, loudly, leaving its AGENTS.md and .gitignore byte-identical', async () => {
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
  });

  test('deploy precheck: --no-secrets runs no step, a bare deploy runs the four in order', { skip: NO_RECORDED_TOOLS }, async () => {
    const { precheck, ran, lines } = deployable();

    assert.deepStrictEqual(await precheck({ secrets: false }), { skipped: 'opt-out' });
    assert.deepStrictEqual(ran(), []);
    assert.strictEqual(lines.some((line) => line.includes(FRESHNESS)), false);

    assert.deepStrictEqual(await precheck(), { ran: ['framework-freshness', 'validate-certs', 'provision-repos', 'push-secrets'] });
    assert.strictEqual(lines.some((line) => line.includes(FRESHNESS)), true);
    assert.deepStrictEqual(ran().map((call) => call.split(' ').slice(0, 4).join(' ')), [
      'gh api repos/acme/staged-brand-releases',
      'gh repo create acme/staged-brand-releases',
      'gh api user',
      'gh secret set MY_KEY',
      'gh secret set MY_OTHER_KEY',
    ]);
  });

  test('deploy precheck: a failed framework check and a refused releases repo only warn', { skip: NO_RECORDED_TOOLS }, async () => {
    const { projectDir, precheck, lines } = deployable({ 'repo create': { status: 1, stderr: 'HTTP 403: no access' } });
    // A manifest that names no framework has no version to check
    jetpack.write(path.join(projectDir, 'package.json'), '{ "name": "staged-app" }');

    assert.deepStrictEqual(await precheck(), { ran: ['validate-certs', 'provision-repos', 'push-secrets'] });
    assert.strictEqual(lines.some((line) => line.startsWith('framework-freshness failed during the deploy precheck (non-fatal)')), true);
    assert.strictEqual(lines.some((line) => line.startsWith('provision-repos: ✗ acme/staged-brand-releases')), true);
  });

  // Both SIGNING steps stop the deploy instead of narrating it: the runner would
  // sign with what they let through.
  test('deploy precheck: a signing certificate that is not there stops the deploy before any gh call', async (t) => {
    // The certificate is read on the mac leg alone, whatever machine this is
    t.mock.property(process, 'platform', 'darwin');
    const { precheck, ran } = deployable({}, { CSC_LINK: 'config/certs/missing.p12' });

    await assert.rejects(precheck(), { message: /^validate-certs failed during the deploy precheck: / });
    assert.deepStrictEqual(ran(), []);
  });

  test('deploy precheck: a signed-out gh and one refused secret each stop the deploy', { skip: NO_RECORDED_TOOLS }, async () => {
    const signedOut = deployable({ 'api user': { status: 1 } });
    await assert.rejects(signedOut.precheck(), { message: /^push-secrets failed during the deploy precheck: GitHub CLI is not authenticated/ });
    assert.strictEqual(signedOut.ran().at(-1), 'gh api user');

    const half = deployable({ 'secret set MY_KEY': { status: 1, stderr: 'HTTP 403: no access' } });
    await assert.rejects(half.precheck(), { message: 'push-secrets failed during the deploy precheck: MY_KEY: HTTP 403: no access' });
  });

  test('cli: no `setup` command, and a bare invocation resolves to help', () => {
    const { commandsDir, aliases, defaultCommand } = cli.config;

    assert.strictEqual(defaultCommand, 'help');
    assert.strictEqual('setup' in aliases, false);
    assert.strictEqual(jetpack.exists(path.join(commandsDir, 'setup.js')), false);
  });
});
