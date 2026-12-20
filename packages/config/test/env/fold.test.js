/**
 * The ONE .env fold: the running process (loadEnv) and the artifact
 * (composeTargetEnv) read the same levels by the same rule. The more specific
 * file wins whichever name it states a key under, and a named target filters
 * the shared levels to its own keys in both.
 *
 * Every case loads into an env object of its own, with every name its fixture
 * holds cleared from the shell, so the developer's machine env never answers.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');

const { loadEnv, reloadEnv, composeTargetEnv } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

const GA = 'GOOGLE_ANALYTICS_SECRET';
const GA_WEB = 'GOOGLE_ANALYTICS_SECRET_WEB';

// A brand under a company on this machine: the tree, its own machine home, and
// the parent's registry line, with <cleared> names absent from the shell.
function brandWithCompany(name, files, cleared, vars = {}) {
  const root = writeTree({
    'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
    'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
    ...files,
  }, `omega-config-fold-${name}-`);
  const parent = { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' };
  const shell = { ...Object.fromEntries(cleared.map((key) => [key, undefined])), ...vars };

  return { ...ownHome({ home: mkTmp('omega-fold-home-'), parent }, shell), brandRoot: path.join(root, 'brand') };
}

describe('env-fold', () => {
  test('a brand per-target secret beats a company plain one, in the process as in the artifact', () => {
    const { brandRoot, env } = brandWithCompany('company-plain', {
      'parent/company/.env': `${GA}="company"\n`,
      'brand/.env': `${GA_WEB}="brand"\n`,
    }, [GA, GA_WEB]);
    const targetDir = path.join(brandRoot, 'targets', 'website');

    loadEnv(targetDir, { target: 'web', environment: 'production', env });
    const composed = composeTargetEnv({ targetDir, target: 'web', environment: 'production', env });

    assert.strictEqual(env[GA], 'brand');
    assert.strictEqual(composed.values[GA], 'brand');
  });

  test("a target overlay's per-target secret beats its own base's plain one", () => {
    const { brandRoot, env } = brandWithCompany('overlay', {
      'brand/targets/website/.env': `${GA}="base"\n`,
      'brand/targets/website/.env.development': `${GA_WEB}="overlay"\n`,
    }, [GA, GA_WEB]);
    const targetDir = path.join(brandRoot, 'targets', 'website');

    loadEnv(targetDir, { target: 'web', environment: 'development', env });
    const composed = composeTargetEnv({ targetDir, target: 'web', environment: 'development', env });

    assert.strictEqual(env[GA], 'overlay');
    assert.strictEqual(composed.values[GA], 'overlay');
  });

  test("a shell per-target secret beats a file's plain one, and a reload keeps it", () => {
    const { brandRoot, env } = brandWithCompany('shell', {
      'brand/targets/website/.env': `${GA}="file"\n`,
    }, [GA], { [GA_WEB]: 'shell' });
    const targetDir = path.join(brandRoot, 'targets', 'website');

    loadEnv(targetDir, { target: 'web', environment: 'production', env });
    assert.strictEqual(env[GA], 'shell');
    assert.strictEqual(env[GA_WEB], undefined, 'the source name is consumed by the rename');

    reloadEnv(targetDir, { target: 'web', environment: 'production', env });
    assert.strictEqual(env[GA], 'shell');
  });

  test('one file holding both names: the runtime name is its answer, and the source name never ships', () => {
    const { brandRoot, env } = brandWithCompany('both-names', {
      'brand/targets/website/.env': `${GA}="runtime"\n${GA_WEB}="stream"\n`,
    }, [GA, GA_WEB]);
    const targetDir = path.join(brandRoot, 'targets', 'website');

    loadEnv(targetDir, { target: 'web', environment: 'production', env });
    const composed = composeTargetEnv({ targetDir, target: 'web', environment: 'production', env });

    assert.strictEqual(env[GA], 'runtime');
    assert.strictEqual(composed.values[GA], 'runtime');
    assert.strictEqual(env[GA_WEB], undefined);
    assert.strictEqual(composed.values[GA_WEB], undefined);
  });

  test("a targeted load holds only its target's declared keys from the shared levels, and its own level whole", () => {
    const names = ['CHROME_CLIENT_ID', 'ACME_CUSTOM', 'CSC_KEY_PASSWORD'];
    const files = {
      'brand/.env': 'CHROME_CLIENT_ID="x"\nACME_CUSTOM="y"\n',
      'brand/targets/website/.env': 'CSC_KEY_PASSWORD="z"\n',
    };
    const targeted = brandWithCompany('filter', files, names);
    const targetDir = path.join(targeted.brandRoot, 'targets', 'website');

    loadEnv(targetDir, { target: 'web', environment: 'production', env: targeted.env });

    assert.strictEqual(targeted.env.CHROME_CLIENT_ID, undefined, "another target's declared key stays home");
    assert.strictEqual(targeted.env.ACME_CUSTOM, 'y', 'an undeclared key reaches every target');
    assert.strictEqual(targeted.env.CSC_KEY_PASSWORD, 'z', "the target's own level is never filtered");

    const whole = brandWithCompany('no-filter', files, names);
    loadEnv(path.join(whole.brandRoot, 'targets', 'website'), { environment: 'production', env: whole.env });

    assert.strictEqual(whole.env.CHROME_CLIENT_ID, 'x', 'no target, no filter');
  });

  test("with no shell, each target's process holds exactly what its artifact is composed from", () => {
    const targetDirs = { web: 'website', desktop: 'desktop', extension: 'extension', backend: 'backend' };
    const files = {
      'parent/company/.env': 'GH_TOKEN="company-gh"\nSTRIPE_SECRET_KEY="company-stripe"\nPARITY_CUSTOM="company-custom"\nOMEGA_FONTAWESOME_ROOT="company-fa"\n',
      'parent/company/.env.production': 'CHROME_CLIENT_ID="company-chrome"\nGH_TOKEN="company-gh-production"\n',
      'brand/.env': [
        '# SENDGRID_API_KEY=""',
        'OMEGA_FONTAWESOME_ROOT=""',
        'APPLE_TEAM_ID="brand-apple"',
        `${GA}="brand-runtime"`,
        `${GA_WEB}="brand-web"`,
        'GOOGLE_ANALYTICS_SECRET_EXTENSION="brand-extension"',
        'CLAUDE_CODE_OAUTH_TOKEN="brand-claude"',
        '',
      ].join('\n'),
      'brand/.env.production': 'PARITY_CUSTOM="brand-custom-production"\nCLOUDFLARE_TOKEN="brand-cloudflare"\n',
    };
    for (const [target, dir] of Object.entries(targetDirs)) {
      files[`brand/targets/${dir}/.env`] = `PARITY_OWN="${target}-own"\nCSC_KEY_PASSWORD="${target}-csc"\n`;
      files[`brand/targets/${dir}/.env.production`] = `PARITY_OWN="${target}-own-production"\n`;
    }
    const names = [
      'GH_TOKEN', 'STRIPE_SECRET_KEY', 'PARITY_CUSTOM', 'OMEGA_FONTAWESOME_ROOT', 'CHROME_CLIENT_ID', 'SENDGRID_API_KEY',
      'APPLE_TEAM_ID', GA, GA_WEB, 'GOOGLE_ANALYTICS_SECRET_EXTENSION', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLOUDFLARE_TOKEN',
      'PARITY_OWN', 'CSC_KEY_PASSWORD',
    ];

    for (const [target, dir] of Object.entries(targetDirs)) {
      const { brandRoot, env } = brandWithCompany(`parity-${target}`, files, names);
      const targetDir = path.join(brandRoot, 'targets', dir);
      const before = new Set(Object.keys(env));

      loadEnv(targetDir, { target, environment: 'production', env });
      const loaded = Object.fromEntries(Object.keys(env).filter((key) => !before.has(key)).map((key) => [key, env[key]]));

      assert.deepStrictEqual(loaded, composeTargetEnv({ targetDir, target, environment: 'production', env }).values, target);
    }
  });

  test("the manager's shape: a brand root reads its own overlay, its base, then the company's two", () => {
    const { brandRoot, env } = brandWithCompany('brand-root', {
      'brand/.env': 'FOLD7_X="brand"\nFOLD7_Y="brand"\n',
      'brand/.env.production': 'FOLD7_X="brand-production"\n',
      'brand/.env.development': 'FOLD7_X="brand-development"\n',
      'parent/company/.env': 'FOLD7_X="company"\nFOLD7_Y="company"\nFOLD7_Z="company"\nFOLD7_W="company"\n',
      'parent/company/.env.production': 'FOLD7_Z="company-production"\n',
    }, ['FOLD7_X', 'FOLD7_Y', 'FOLD7_Z', 'FOLD7_W']);
    const companyRoot = path.join(path.dirname(brandRoot), 'parent', 'company');

    const { loaded } = loadEnv(brandRoot, { environment: 'production', env });

    assert.deepStrictEqual(loaded, [
      path.join(brandRoot, '.env.production'),
      path.join(brandRoot, '.env'),
      path.join(companyRoot, '.env.production'),
      path.join(companyRoot, '.env'),
    ]);
    assert.strictEqual(env.FOLD7_X, 'brand-production', 'the brand overlay beats the brand base');
    assert.strictEqual(env.FOLD7_Y, 'brand', 'the brand base beats the company overlay');
    assert.strictEqual(env.FOLD7_Z, 'company-production', 'the company overlay beats the company base');
    assert.strictEqual(env.FOLD7_W, 'company');
  });
});
