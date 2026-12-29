/**
 * The dispatch lane's hand-off: the verb gives devkit's ONE `dispatchAndFollow`
 * the address, the folder and the snapshot of this deploy, and its failure is the
 * verb's exit code. What that function does with them is pinned in devkit's
 * `test/commands/deploy/dispatch.test.js`. A config the check refuses stops every
 * lane ahead of all of it.
 *
 * Offline by construction: that function, the scaffold and the precheck are stubs. The
 * case of a newer omega runs the real precheck, over stand-in tools and a registry on
 * this machine.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, ownEnv, captureConsole, withOrigin, assertStubsLoaded,
} = require('@omega.js/web/test');

const DEPLOY = require.resolve('../../../dist/commands/deploy.js');

const devkitDispatch = require('../../../dist/vendor/devkit/deploy-dispatch.js');
const attachLogFile = require('../../../dist/vendor/devkit/attach-log-file.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');
const { omegaOut } = require('../../../dist/vendor/devkit/test/omega-out.js');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const ensureTargetLib = require('../../../dist/commands/lib/ensure-target.js');
const deployPrecheckLib = require('../../../dist/commands/lib/deploy-precheck.js');

// What the config check says of a target entry whose one fault is a key nobody declares.
const BAD = { notAKey: true };
const REFUSED = /^config\/omega\.json5 is invalid:\n {2}1\. config\.notAKey is not a key the schema declares/;

/**
 * A web target inside a brand that names its repo. A build started here fails: its
 * `omega` is a stand-in, so a lane that builds never reaches a real one.
 *
 * @param {object} [web] - More keys of the target's entry.
 * @param {object} [production] - More keys of it in the production overlay.
 * @returns {string} The target's folder.
 */
function stageBrand(web = {}, production) {
  const brandRoot = mkTmp('web-dispatch-');
  const targetDir = path.join(brandRoot, 'targets', 'web');
  const build = path.join(targetDir, 'node_modules', '.bin', 'omega');

  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
    repo: { provider: 'github', owner: 'Acme-Org' },
    targets: { web: { type: 'web', ...web } },
  }));
  if (production) fs.writeFileSync(path.join(brandRoot, 'config', 'omega.production.json5'), JSON.stringify({ targets: { web: production } }));
  fs.writeFileSync(path.join(brandRoot, 'package.json'), '{"name":"acme-brand","version":"0.0.0"}');
  fs.mkdirSync(path.dirname(build), { recursive: true });
  fs.writeFileSync(build, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(targetDir, 'package.json'), '{"name":"acme-website","version":"0.0.0","private":true}');

  return targetDir;
}

/**
 * Run the verb from a staged target with the hand-off and every step before it
 * swapped out. The verb DESTRUCTURES its imports at load, so it is dropped
 * from the cache and re-required inside the patch.
 *
 * @param {Function} dispatch - What `dispatchAndFollow` does for this run.
 * @param {object} [options] - Extra verb options for this run (the fan-out's `--snapshot`, an `env` of its own).
 * @param {string} [targetDir] - The staged target (default: a brand with nothing wrong in it).
 * @param {Function} [precheck] - What the precheck does for this run (default: nothing).
 * @returns {Promise<{ handed: object[], ran: string[], error: Error|null, targetDir: string }>} The run's record:
 *   what the function was handed, and each stubbed step that ran, in order.
 */
async function runDeploy(dispatch, options = {}, targetDir = stageBrand(), precheck = async () => {}) {
  const handed = [];
  const ran = [];
  const patched = [
    [devkitDispatch, 'dispatchAndFollow', async (args) => {
      ran.push('dispatch');
      handed.push(args);
      return dispatch(args);
    }],
    [ensureTargetLib, 'ensureTarget', () => { ran.push('scaffold'); }],
    [deployPrecheckLib, 'deployPrecheck', async (args) => {
      ran.push('secrets');
      return precheck(args);
    }],
  ];

  assertStubsLoaded(DEPLOY, patched.map(([module]) => module));

  const restore = patched.map(([module, key]) => [module, key, module[key]]);
  for (const [module, key, value] of patched) module[key] = value;

  const previousCwd = process.cwd();
  process.chdir(targetDir);
  delete require.cache[DEPLOY];
  const restoreTee = attachLogFile.mark();

  let error = null;
  try {
    // The tee declines under a runner; the cases read logs/deploy.log on every machine.
    await require(DEPLOY)({ env: ownEnv(CI_FLAGS), ...options });
  } catch (e) {
    error = e;
  } finally {
    // The verb tees this process' writers: hand them back before the next test
    // prints through a fixture that is about to be gone.
    restoreTee();
    process.chdir(previousCwd);
    for (const [module, key, value] of restore) module[key] = value;
    delete require.cache[DEPLOY];
  }

  return { handed, ran, error, targetDir };
}

/** A hand-off that ends well. */
const ends = async () => ({ dispatched: true, conclusion: 'success' });

describe('deploy-dispatch', () => {
  // The repo is the one the brand's config names, never the website repo this
  // target publishes to, and the workflow is the per-target name the scaffold
  // composed at the brand root. `--snapshot` is the brand root's word to the verb.
  test('deploy: the hand-off carries the brand\'s repo, the composed workflow, the target\'s folder and type, and the snapshot', async () => {
    const { handed, ran, error, targetDir } = await runDeploy(ends, { snapshot: 'abc1234567890' });

    assert.strictEqual(error, null, error && error.message);
    assert.deepStrictEqual(ran, ['scaffold', 'secrets', 'dispatch']);
    const [{ type, owner, repo, workflow, dir, snapshot }] = handed;
    assert.deepStrictEqual({ type, owner, repo, workflow, dir: fs.realpathSync(dir), snapshot }, {
      type: 'web', owner: 'Acme-Org', repo: 'acme-omega', workflow: 'web-build.yml', dir: fs.realpathSync(targetDir), snapshot: 'abc1234567890',
    });
    // And the whole verb went to the target's own deploy log.
    assert.ok(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), 'the verb tees logs/deploy.log');
  });

  test('deploy: a hand-off that throws is the verb throwing, so a red run exits 1', async () => {
    const red = new Error('web-build.yml concluded failure: https://github.com/Acme-Org/acme-omega/actions/runs/7');

    const { error } = await runDeploy(async () => { throw red; });

    assert.strictEqual(error, red);
  });

  test('deploy: a website that is behind says so, installs nothing and is dispatched all the same', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { env: { PATH }, ran: started } = recordTools({ gh: {}, ...INSTALL_TOOLS });
    const targetDir = stageBrand();
    const brandRoot = path.join(targetDir, '..', '..');
    const { setting } = await omegaOut(t, targetDir, '@omega.js/web', { installed: '0.57.0', latest: '0.58.0' });
    fs.writeFileSync(path.join(brandRoot, ENV_FILE), 'MY_KEY="fixture"\n');
    withOrigin(brandRoot, 'git@github.com:Acme-Org/acme-omega.git');
    const lines = captureConsole(t, ['log', 'warn']);

    const { ran, error } = await runDeploy(ends, {
      env: { ...ownEnv(CI_FLAGS), ...setting, PATH },
    }, targetDir, deployPrecheckLib.deployPrecheck);

    assert.strictEqual(error, null, error && error.message);
    assert.deepStrictEqual(ran, ['scaffold', 'secrets', 'dispatch']);
    const line = 'omega 0.58.0 is out, and this target has 0.57.0, which is what this deploy sends out.';
    assert.strictEqual(lines.filter((said) => said.includes(line)).length, 1, lines.join('\n'));
    assert.deepStrictEqual(started().filter((command) => command.includes(' install')), []);
  });

  // The secrets reach the brand's repo in the precheck, so a config read after it is read too late
  for (const [lane, options] of [['bare', {}], ['--dry-run', { dryRun: true }], ['--direct', { direct: true }], ['--local', { local: true }]]) {
    test(`deploy (${lane}): a config the check refuses stops it first: nothing scaffolded, sent, built or dispatched`, async () => {
      const { ran, error } = await runDeploy(ends, options, stageBrand(BAD));

      assert.match(String(error && error.message), REFUSED);
      assert.deepStrictEqual(ran, []);
    });
  }

  // The kinds of files with one address are test/pages/routing/document-addresses.test.js's
  for (const [lane, options] of [['bare', {}], ['--dry-run', { dryRun: true }], ['--direct', { direct: true }], ['--local', { local: true }]]) {
    test(`deploy (${lane}): two posts of one address stop it by name: no key sent, nothing built or dispatched`, async () => {
      const targetDir = stageBrand();
      const posts = ['2026/guest/2026-01-10-one-title.md', '2026/tech/2026-01-12-one-title.md'].map((file) => path.join('_posts', file));
      for (const file of posts) {
        fs.mkdirSync(path.dirname(path.join(targetDir, 'src', file)), { recursive: true });
        fs.writeFileSync(path.join(targetDir, 'src', file), '---\npost:\n  title: "One title"\n---\n\nIts words.\n');
      }
      const { ran, error } = await runDeploy(ends, options, targetDir);

      assert.match(String(error && error.message), /Permalink collision at \/blog\/one-title/);
      assert.deepStrictEqual(posts.filter((file) => !error.message.includes(file)), [], error.message);
      assert.deepStrictEqual(ran, ['scaffold']);
    });
  }

  test('deploy: a bad line in the production overlay alone stops it the same way', async () => {
    const { ran, error } = await runDeploy(ends, {}, stageBrand({}, BAD));

    assert.match(String(error && error.message), REFUSED);
    assert.deepStrictEqual(ran, []);
  });
});
