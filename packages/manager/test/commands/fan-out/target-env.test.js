/**
 * The env a target's script starts with, whichever brand-root verb runs it: the shell
 * alone for a script that runs omega (its CLI folds the cascade), the shell with the
 * target's folded cascade for any other. Real fixture brands on disk, made-up values.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/devkit/test');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const jetpack = require('fs-jetpack');

const { composeTargetEnv, recordBrand } = require('@omega.js/config');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../../lib/machine-floor.js');

const { discoverTargets } = require('../../../src/lib/brand.js');
const { targetEnv } = require('../../../src/lib/target-env.js');

const GA = 'GOOGLE_ANALYTICS_SECRET';
const NAMES = [GA, `${GA}_BACKEND`, 'CHROME_CLIENT_ID', 'BRAND_PROBE'];

/**
 * A brand whose company states the plain secret and whose own `.env` states the backend's:
 * a custom target, a web target on the framework's scripts, and a custom-mode backend on its own.
 * @returns {{ shell: object, entry: function(string): object }} The terminal's env, and a target by name
 */
function stageBrand() {
  const root = mkTmp('mgr-target-env-');
  const parentRoot = mkTmp('mgr-target-env-company-');
  const scripts = { start: 'node server.js', build: 'node build.js', test: 'node --test', deploy: 'node publish.js' };
  const files = {
    'config/omega.json5': `{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' }, company: { id: 'fold-co' }, targets: { api: { type: 'custom' }, web: { type: 'web' }, backend: { type: 'backend', projectType: 'custom' } } }`,
    '.env': `${GA}_BACKEND="brand-made-up"\nCHROME_CLIENT_ID="chrome-made-up"\nBRAND_PROBE="base"\n`,
    '.env.development': 'BRAND_PROBE="development"\n',
    '.env.testing': 'BRAND_PROBE="testing"\n',
    '.env.production': 'BRAND_PROBE="production"\n',
    'targets/api/package.json': { name: 'api', scripts },
    'targets/web/package.json': { name: 'web', dependencies: { '@omega.js/web': '*' }, scripts: { start: 'omega dev', build: 'omega build', deploy: 'omega deploy' } },
    'targets/backend/package.json': { name: 'backend', dependencies: { '@omega.js/backend': '*' }, scripts },
  };
  for (const [file, contents] of Object.entries(files)) jetpack.write(path.join(root, file), contents);
  jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), "{ brand: { id: 'fold-co' }, company: { id: 'self' } }");
  jetpack.write(path.join(parentRoot, 'company', '.env'), `${GA}="company-made-up"\n`);

  const shell = ownEnv({ OMEGA_HOME: mkTmp('mgr-target-env-home-'), OMEGA_ENVIRONMENT: undefined, ...Object.fromEntries(NAMES.map((name) => [name, undefined])) });
  recordBrand({ id: 'fold-co', root: parentRoot, name: 'Fold Co', url: 'https://fold-co.test' }, { env: shell });

  return { shell, entry: (name) => discoverTargets(root).find((each) => each.name === name) };
}

/** The probed names an env holds. */
const held = (env) => Object.fromEntries(NAMES.filter((name) => name in env).map((name) => [name, env[name]]));

describe('target-env', () => {
  test("a framework target's omega script starts from the shell alone", () => {
    const { shell, entry } = stageBrand();

    assert.deepStrictEqual(held(targetEnv(entry('web'), 'dev', { shell })), {});
    assert.deepStrictEqual(held(targetEnv(entry('web'), 'deploy', { shell })), {});
  });

  test('a custom target gets every brand and company key under its own name, unfiltered', () => {
    const { shell, entry } = stageBrand();

    assert.deepStrictEqual(held(targetEnv(entry('api'), 'deploy', { shell })), {
      [GA]: 'company-made-up', [`${GA}_BACKEND`]: 'brand-made-up', CHROME_CLIENT_ID: 'chrome-made-up', BRAND_PROBE: 'production',
    });
  });

  test("a framework target on the brand's own script holds what its artifact is composed from", () => {
    const { shell, entry } = stageBrand();
    const backend = entry('backend');

    const { values } = composeTargetEnv({ targetDir: backend.path, target: 'backend', environment: 'production', env: shell });
    assert.deepStrictEqual(held(targetEnv(backend, 'deploy', { shell })), held(values));
    assert.strictEqual(values[GA], 'brand-made-up', "the brand's backend secret beats the company's plain one");
  });

  test('the overlay is the one the verb runs for', () => {
    const { shell, entry } = stageBrand();
    const probe = (verb) => targetEnv(entry('api'), verb, { shell }).BRAND_PROBE;

    assert.deepStrictEqual(['dev', 'test', 'build', 'deploy'].map(probe), ['development', 'testing', 'production', 'production']);
  });

  test('a custom target and a framework target read the same overlay for one verb, in any terminal', () => {
    const { shell, entry } = stageBrand();
    const cli = path.join(path.dirname(require.resolve('@omega.js/web/cli')), 'cli.js');
    const boot = `require(${JSON.stringify(cli)}); process.stdout.write(process.env.BRAND_PROBE);`;
    const web = entry('web');

    for (const [signals, dev, build] of [
      [{ TERM_PROGRAM: 'vscode' }, 'development', 'production'],
      [{ TERM_PROGRAM: 'iTerm.app' }, 'development', 'production'],
      [{ TERM_PROGRAM: 'vscode', OMEGA_ENVIRONMENT: 'testing' }, 'testing', 'testing'],
    ]) {
      const terminal = { ...shell, ...signals };
      const custom = (verb) => targetEnv(entry('api'), verb, { shell: terminal }).BRAND_PROBE;
      const framework = (verb) => execFileSync(process.execPath, ['-e', boot, 'omega', verb], { cwd: web.path, env: targetEnv(web, verb, { shell: terminal }), encoding: 'utf8' });

      assert.deepStrictEqual(['dev', 'build'].map(custom), [dev, build]);
      assert.deepStrictEqual(['dev', 'build'].map(framework), [dev, build]);
    }
  });

  test('a shell value wins over every file, and the shell itself is never written to', () => {
    const { shell, entry } = stageBrand();
    shell.BRAND_PROBE = 'typed';
    const before = held(shell);

    assert.strictEqual(targetEnv(entry('api'), 'deploy', { shell }).BRAND_PROBE, 'typed');
    assert.deepStrictEqual(held(shell), before);
  });
});
