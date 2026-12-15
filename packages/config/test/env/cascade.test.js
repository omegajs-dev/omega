/**
 * .env cascade tests for @omega.js/config: chain resolution (local/brand/
 * company, the last through the brand's `company: { id }` and the machine
 * registry), precedence (shell > local > brand > company), and loading
 * tolerances (missing files, a company that is not on this machine).
 *
 * Every case loads into an env object of its own, its shell: `ownEnv` with the
 * names it reads cleared or set. A fixture that names a company points that
 * env's OMEGA_HOME at its own temp home, so no test reads or writes the
 * developer's real registry.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, changedEnvNames, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { loadEnv, reloadEnv, resolveEnvChain, loadEnvChain, loadEnvRoots, composeTargetEnv, artifactEnvValues, ENV_ENVIRONMENTS, envEnvironment } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

// A fixture whose company is on this machine: the tree, a machine home of its
// own, and the registry line the parent brand's own run would have written,
// which ownHome records. The company layer resolves from that line.
function companyFixture(name, files) {
  const root = writeTree(files, `omega-config-${name}-`);
  const parent = { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' };
  return { root, home: mkTmp('omega-env-home-'), parent };
}

// ─── deliverAs delivery ───

// The GA4 stream secrets are the schema's only `deliverAs` family: a brand
// holds one per stream (GOOGLE_ANALYTICS_SECRET_<TARGET>), a target only ever
// reads GOOGLE_ANALYTICS_SECRET. The backend gets the rename through
// composeTargetEnv's dist/.env; every other target gets it through loadEnv.

const GA_KEYS = ['GOOGLE_ANALYTICS_SECRET', 'GOOGLE_ANALYTICS_SECRET_EXTENSION', 'GOOGLE_ANALYTICS_SECRET_BACKEND'];

// ─── reloadEnv: a delivered name inherits its SOURCE key's ownership ───

// In the env a case starts from, so the source name is shell-owned there, as a real
// `export GOOGLE_ANALYTICS_SECRET_WEB=...` would make it. Delivery CONSUMES the source key.
const WEB_SOURCE_KEY = 'GOOGLE_ANALYTICS_SECRET_WEB';
const webShell = () => ({ ...ownEnv(GA_KEYS), [WEB_SOURCE_KEY]: 'shell-web-stream' });

describe('env', () => {
  // ─── Whose env it is ───
  test('loadEnv: two env objects and two brands, each holds its own brand\'s keys and its own environment\'s overlay', () => {
    const root = writeTree({
      'one/config/omega.json5': `{ brand: { id: 'one' } }`,
      'one/.env': 'ENVT18_ONE=one\nENVT18_SHARED=one\n',
      'one/.env.production': 'ENVT18_SHARED=one-production\n',
      'two/config/omega.json5': `{ brand: { id: 'two' } }`,
      'two/.env': 'ENVT18_TWO=two\nENVT18_SHARED=two\n',
      'two/.env.development': 'ENVT18_SHARED=two-development\n',
    }, 'omega-config-env-two-brands-');
    const before = { ...process.env };
    const one = ownEnv({ OMEGA_ENVIRONMENT: 'production' });
    const two = ownEnv({ OMEGA_ENVIRONMENT: 'development' });

    loadEnv(path.join(root, 'one'), { env: one });
    loadEnv(path.join(root, 'two'), { env: two });

    const held = (env) => ({ one: env.ENVT18_ONE, two: env.ENVT18_TWO, shared: env.ENVT18_SHARED });
    assert.deepStrictEqual(held(one), { one: 'one', two: undefined, shared: 'one-production' });
    assert.deepStrictEqual(held(two), { one: undefined, two: 'two', shared: 'two-development' });
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('loadEnv: with no env, the process is what it loads into', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVT20_X=brand\n',
    }, 'omega-config-env-process-');

    loadEnv(path.join(root, 'brand'));

    assert.strictEqual(process.env.ENVT20_X, 'brand');
  });

  // ─── Full cascade ───
  test('local in a brand with a company: shell > local .env > brand .env > company .env', () => {
    const { root, env } = ownHome(companyFixture('env-full', {
      'parent/config/omega.json5': `{ brand: { id: 'acme-co', name: 'Acme Co' }, company: { id: 'self' } }`,
      'parent/company/.env': 'ENVT1_B=company\nENVT1_C=company\nENVT1_S=company\n',
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'brand/.env': 'ENVT1_A=brand\nENVT1_B=brand\nENVT1_S=brand\n',
      'brand/targets/site/.env': 'ENVT1_A=local\nENVT1_S=local\n',
    }), { ENVT1_S: 'shell' });

    const brandRoot = path.join(root, 'brand');
    const companyRoot = path.join(root, 'parent', 'company');

    const { chain, loaded } = loadEnv(path.join(brandRoot, 'targets', 'site'), { env });

    assert.deepStrictEqual(chain, {
      local: path.join(brandRoot, 'targets', 'site', '.env'),
      brand: path.join(brandRoot, '.env'),
      company: path.join(companyRoot, '.env'),
    });
    assert.deepStrictEqual(loaded, [chain.local, chain.brand, chain.company]);

    assert.strictEqual(env.ENVT1_A, 'local');    // local beats brand
    assert.strictEqual(env.ENVT1_B, 'brand');    // brand beats company
    assert.strictEqual(env.ENVT1_C, 'company');  // company fills the gaps
    assert.strictEqual(env.ENVT1_S, 'shell');    // shell beats every file
  });

  test('backend functions dir: functions/.env is the local layer, brand discovered through the functions/ normalization', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVT2_X=brand\nENVT2_Y=brand\n',
      'brand/targets/backend/functions/.env': 'ENVT2_X=functions\n',
    }, 'omega-config-env-functions-');
    const env = ownEnv();

    const functionsDir = path.join(root, 'brand', 'targets', 'backend', 'functions');
    const { chain, loaded } = loadEnv(functionsDir, { env });

    assert.strictEqual(chain.local, path.join(functionsDir, '.env'));
    assert.strictEqual(chain.brand, path.join(root, 'brand', '.env'));
    assert.strictEqual(chain.company, null);
    assert.strictEqual(loaded.length, 2);

    assert.strictEqual(env.ENVT2_X, 'functions');
    assert.strictEqual(env.ENVT2_Y, 'brand');
  });

  test('backend dist dir: dist/.env is the local layer, brand discovered through the dist/ normalization', () => {
    // `omega test` resolves the cascade from the staged dist/ (the runner's
    // functions dir for the run). Without the dist/ normalization the walk looks
    // for targets/ one level too low, so the brand layer comes back null and the
    // run dies on a missing secret that sits at the brand root.
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVT2D_X=brand\nENVT2D_Y=brand\n',
      'brand/targets/backend/dist/.env': 'ENVT2D_X=dist\n',
    }, 'omega-config-env-dist-');
    const env = ownEnv();

    const distDir = path.join(root, 'brand', 'targets', 'backend', 'dist');
    const { chain, loaded } = loadEnv(distDir, { env });

    assert.strictEqual(chain.local, path.join(distDir, '.env'));
    assert.strictEqual(chain.brand, path.join(root, 'brand', '.env'));
    assert.strictEqual(chain.company, null);
    assert.strictEqual(loaded.length, 2);

    assert.strictEqual(env.ENVT2D_X, 'dist');
    assert.strictEqual(env.ENVT2D_Y, 'brand');
  });

  // ─── Partial chains ───
  test('standalone project: local .env only; a project with no .env at all loads nothing and never throws', () => {
    const root = writeTree({
      'proj/.env': 'ENVT3_X=local\n',
      'bare/README.md': 'no env here',
    }, 'omega-config-env-standalone-');
    const env = ownEnv();

    const project = loadEnv(path.join(root, 'proj'), { env });
    assert.strictEqual(project.chain.brand, null);
    assert.strictEqual(project.chain.company, null);
    assert.deepStrictEqual(project.loaded, [path.join(root, 'proj', '.env')]);
    assert.strictEqual(env.ENVT3_X, 'local');

    const bare = loadEnv(path.join(root, 'bare'), { env: ownEnv() });
    assert.deepStrictEqual(bare.loaded, []);
  });

  test('brand root as startDir (the manager shape): its own .env is the local layer, its company.id supplies the company layer', () => {
    const { root, env } = ownHome(companyFixture('env-brand-root', {
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/.env': 'ENVT4_B=company\nENVT4_C=company\n',
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'brand/.env': 'ENVT4_B=brand\n',
    }));

    const brandRoot = path.join(root, 'brand');
    const companyRoot = path.join(root, 'parent', 'company');

    const { chain } = loadEnv(brandRoot, { env });

    assert.strictEqual(chain.local, path.join(brandRoot, '.env'));
    assert.strictEqual(chain.brand, null);
    assert.strictEqual(chain.company, path.join(companyRoot, '.env'));

    assert.strictEqual(env.ENVT4_B, 'brand');
    assert.strictEqual(env.ENVT4_C, 'company');
  });

  // ─── Company tolerances ───
  test('a company that is not on this machine: no company layer, the rest loads', () => {
    const { env } = ownHome({ home: mkTmp('omega-env-home-') });
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'ghost-env-co' } }`,
      'brand/targets/site/.env': 'ENVT5_X=local\n',
    }, 'omega-config-env-company-missing-');

    const { chain, loaded } = loadEnv(path.join(root, 'brand', 'targets', 'site'), { env });

    assert.strictEqual(chain.company, null);
    assert.deepStrictEqual(loaded, [chain.local]);
    assert.strictEqual(env.ENVT5_X, 'local');
  });

  // The fixture holds no parent/ folder, so the registry line's root is gone.
  test('a registry line pointing at a vanished root: no company layer, loading is silent', () => {
    const { root, env } = ownHome(companyFixture('env-vanished', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'brand/targets/site/.env': 'ENVT5B_X=local\n',
    }));

    const { chain, loaded } = loadEnv(path.join(root, 'brand', 'targets', 'site'), { env });

    assert.strictEqual(chain.company, null);
    assert.deepStrictEqual(loaded, [chain.local]);
    assert.strictEqual(env.ENVT5B_X, 'local');
  });

  // ─── loadEnvChain directly ───
  test('loadEnvChain: explicit paths load strongest-first, nulls and missing files skip, shell still wins', () => {
    const root = writeTree({
      'one/.env': 'ENVT6_X=one\nENVT6_S=one\n',
      'two/.env': 'ENVT6_X=two\nENVT6_Y=two\n',
    }, 'omega-config-env-chain-');
    const env = ownEnv({ ENVT6_S: 'shell' });

    const loaded = loadEnvChain([
      path.join(root, 'one', '.env'),
      null,
      path.join(root, 'missing', '.env'),
      path.join(root, 'two', '.env'),
    ], { env });

    assert.deepStrictEqual(loaded, [path.join(root, 'one', '.env'), path.join(root, 'two', '.env')]);
    assert.strictEqual(env.ENVT6_X, 'one');   // first file wins
    assert.strictEqual(env.ENVT6_Y, 'two');   // later files fill gaps
    assert.strictEqual(env.ENVT6_S, 'shell'); // shell beats all files
  });

  // ─── loadEnvRoots: the known-layers loader (the manager's walks) ───
  test('loadEnvRoots: each root contributes .env + its named overlay, strongest root first', () => {
    const root = writeTree({
      'brand/.env': 'ENVT16_X=brand\nENVT16_Y=brand\n',
      'brand/.env.production': 'ENVT16_X=brand-production\n',
      'brand/.env.development': 'ENVT16_X=brand-development\n',
      'company/.env': 'ENVT16_X=company\nENVT16_Y=company\nENVT16_Z=company\n',
      'company/.env.production': 'ENVT16_Z=company-production\n',
    }, 'omega-config-env-roots-');
    const env = ownEnv();

    const loaded = loadEnvRoots(
      [path.join(root, 'brand'), null, path.join(root, 'company')],
      { environment: 'production', env },
    );

    assert.deepStrictEqual(loaded, [
      path.join(root, 'brand', '.env.production'),
      path.join(root, 'brand', '.env'),
      path.join(root, 'company', '.env.production'),
      path.join(root, 'company', '.env'),
    ]);
    assert.strictEqual(env.ENVT16_X, 'brand-production'); // the strongest root's overlay
    assert.strictEqual(env.ENVT16_Y, 'brand');            // its base still beats the company layer
    assert.strictEqual(env.ENVT16_Z, 'company-production'); // a gap the company overlay fills
  });

  // ─── resolveEnvChain is read-only ───
  test('resolveEnvChain resolves paths without touching the env', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVT7_X=brand\n',
      'brand/targets/site/.env': 'ENVT7_X=local\n',
    }, 'omega-config-env-resolve-only-');
    const env = ownEnv();

    const chain = resolveEnvChain(path.join(root, 'brand', 'targets', 'site'), { env });

    assert.strictEqual(chain.brand, path.join(root, 'brand', '.env'));
    assert.strictEqual(env.ENVT7_X, undefined);
  });

  // ─── Empty file-layer values never claim a key ───
  test('empty local-layer values (KEY= / KEY="") never shadow the brand layer; shell empties still win', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVT9_A=brand-real\nENVT9_B=brand-real\nENVT9_S=brand-real\n',
      'brand/targets/site/.env': 'ENVT9_A=\nENVT9_B=""\nENVT9_S=""\nENVT9_ONLY=""\n',
    }, 'omega-config-env-empty-');
    const env = ownEnv({ ENVT9_S: '' });

    loadEnv(path.join(root, 'brand', 'targets', 'site'), { env });

    assert.strictEqual(env.ENVT9_A, 'brand-real', 'unquoted-empty local line must not shadow the brand value');
    assert.strictEqual(env.ENVT9_B, 'brand-real', 'quoted-empty local line must not shadow the brand value');
    assert.strictEqual(env.ENVT9_S, '', 'a deliberately empty SHELL var still beats every file');
    assert.strictEqual(env.ENVT9_ONLY, undefined, 'empty in every layer = key stays unset');
  });

  // ─── composeTargetEnv: the dist/.env composition ───
  test('composeTargetEnv: the schema filters the company + brand layers by target', () => {
    const { root, env } = ownHome(companyFixture('env-compose-filter', {
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/.env': 'ANTHROPIC_API_KEY=company-anthropic\n',
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'brand/.env': 'GH_TOKEN=brand-gh\nCHROME_CLIENT_ID=brand-chrome-client\nANTHROPIC_API_KEY=brand-anthropic\nACME_WEBHOOK_KEY=brand-custom\n',
    }));
    const brandRoot = path.join(root, 'brand');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(brandRoot, 'targets', 'backend'),
      target: 'backend',
      env,
    });

    assert.strictEqual(values.GH_TOKEN, 'brand-gh', 'a key the schema names for backend is delivered');
    assert.strictEqual(sources.GH_TOKEN, 'brand');
    assert.strictEqual(values.ANTHROPIC_API_KEY, 'brand-anthropic', 'the brand layer beats the company layer');
    assert.strictEqual(sources.ANTHROPIC_API_KEY, 'brand');
    assert.strictEqual(values.CHROME_CLIENT_ID, undefined, 'a key the schema names for the extension only never reaches the backend');
    // the filter is on DECLARED keys only. A key the schema does not know
    // is the consumer's own, has no target of its own to be filtered by, and
    // rides down to every target (a consumer who wants one on a single target
    // puts it in that target's own .env, which already passes unfiltered).
    assert.strictEqual(values.ACME_WEBHOOK_KEY, 'brand-custom', "a key the schema does not know is the consumer's own and rides down");
    assert.strictEqual(sources.ACME_WEBHOOK_KEY, 'brand');
  });

  test('composeTargetEnv: a custom brand-root key reaches every target, from the base .env and the overlay', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ACME_WEBHOOK_KEY=base-custom\nACME_PARTNER_ID=base-partner\nCSC_KEY_PASSWORD=desktop-only\n',
      'brand/.env.production': 'ACME_WEBHOOK_KEY=production-custom\n',
    }, 'omega-config-env-compose-custom-');

    for (const [target, dir] of [['backend', 'backend'], ['web', 'website'], ['desktop', 'desktop'], ['extension', 'extension']]) {
      const { values, sources } = composeTargetEnv({
        targetDir: path.join(root, 'brand', 'targets', dir),
        target,
        environment: 'production',
      });

      assert.strictEqual(values.ACME_WEBHOOK_KEY, 'production-custom', `${target}: the production overlay wins for a custom key too`);
      assert.strictEqual(values.ACME_PARTNER_ID, 'base-partner', `${target}: a custom key set only in the base .env still composes`);
      assert.strictEqual(sources.ACME_WEBHOOK_KEY, 'brand');
    }

    // And the declared half is untouched: a key the schema targets at desktop
    // stays there.
    const web = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'website'),
      target: 'web',
      environment: 'production',
    });

    assert.strictEqual(web.values.CSC_KEY_PASSWORD, undefined, 'a DECLARED key is still filtered by the target it names');
  });

  test('composeTargetEnv: the company layer fills the gaps the brand layer leaves', () => {
    const { root, env } = ownHome(companyFixture('env-compose-company', {
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/.env': 'ANTHROPIC_API_KEY=company-anthropic\nCHROME_CLIENT_ID=company-chrome-client\n',
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'brand/.env': 'GH_TOKEN=brand-gh\n',
    }));
    const brandRoot = path.join(root, 'brand');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(brandRoot, 'targets', 'backend'),
      target: 'backend',
      env,
    });

    assert.strictEqual(values.ANTHROPIC_API_KEY, 'company-anthropic');
    assert.strictEqual(sources.ANTHROPIC_API_KEY, 'company');
    assert.strictEqual(values.CHROME_CLIENT_ID, undefined, 'the company layer is filtered by the same schema');
  });

  test('composeTargetEnv: the target layer wins per key, and an empty value never claims one', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'GH_TOKEN=brand-gh\nOPENAI_API_KEY=brand-openai\n',
      'brand/targets/backend/.env': 'GH_TOKEN=target-gh\nOPENAI_API_KEY=""\n',
    }, 'omega-config-env-compose-override-');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
    });

    assert.strictEqual(values.GH_TOKEN, 'target-gh', "the target's own .env is the per-key override");
    assert.strictEqual(sources.GH_TOKEN, 'target');
    assert.strictEqual(values.OPENAI_API_KEY, 'brand-openai', 'an empty target value never claims the key');
    assert.strictEqual(sources.OPENAI_API_KEY, 'brand');
  });

  test('composeTargetEnv: the target layer passes through unfiltered — placement IS the targeting', (t) => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'SOME_BESPOKE_KEY=brand-value\n',
      'brand/targets/backend/.env': 'SOME_BESPOKE_KEY=target-value\nCHROME_CLIENT_ID=target-chrome-client\n',
    }, 'omega-config-env-compose-passthrough-');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
    });

    assert.strictEqual(values.SOME_BESPOKE_KEY, 'target-value', 'a key the schema does not know still passes through');
    assert.strictEqual(sources.SOME_BESPOKE_KEY, 'target');
    assert.strictEqual(values.CHROME_CLIENT_ID, 'target-chrome-client', 'an extension-named key placed in the backend .env by hand is delivered');
  });

  test('composeTargetEnv: a pattern entry composes (CONNECTIONS_<PROVIDER>_CLIENT_*)', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'CONNECTIONS_GOOGLE_CLIENT_ID=brand-client-id\nCONNECTIONS_GOOGLE_CLIENT_SECRET=brand-client-secret\n',
    }, 'omega-config-env-compose-pattern-');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
    });

    assert.strictEqual(values.CONNECTIONS_GOOGLE_CLIENT_ID, 'brand-client-id');
    assert.strictEqual(values.CONNECTIONS_GOOGLE_CLIENT_SECRET, 'brand-client-secret');
    assert.strictEqual(sources.CONNECTIONS_GOOGLE_CLIENT_ID, 'brand');
  });

  test('composeTargetEnv: deliverAs renames the per-target GA4 secret on delivery', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'GOOGLE_ANALYTICS_SECRET_BACKEND=backend-stream\nGOOGLE_ANALYTICS_SECRET_WEB=web-stream\n',
    }, 'omega-config-env-compose-deliver-as-');

    const backend = composeTargetEnv({ targetDir: path.join(root, 'brand', 'targets', 'backend'), target: 'backend' });

    assert.strictEqual(backend.values.GOOGLE_ANALYTICS_SECRET, 'backend-stream', "the backend's stream secret arrives under the runtime name");
    assert.strictEqual(backend.sources.GOOGLE_ANALYTICS_SECRET, 'brand');
    assert.strictEqual(backend.values.GOOGLE_ANALYTICS_SECRET_BACKEND, undefined, 'the brand-level name never ships');
    assert.strictEqual(backend.values.GOOGLE_ANALYTICS_SECRET_WEB, undefined, "another target's stream secret never ships");

    const web = composeTargetEnv({ targetDir: path.join(root, 'brand', 'targets', 'website'), target: 'web' });
    assert.strictEqual(web.values.GOOGLE_ANALYTICS_SECRET, 'web-stream', 'each target gets its own stream secret');
  });

  test('composeTargetEnv: a runtime-group key in the brand root never composes', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'CLAUDE_CODE_OAUTH_TOKEN=brand-token\nGOOGLE_ANALYTICS_SECRET=brand-secret\n',
    }, 'omega-config-env-compose-runtime-');

    const { values } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
    });

    assert.strictEqual(values.CLAUDE_CODE_OAUTH_TOKEN, undefined, 'the runtime group is resolved some other way, never composed');
    assert.strictEqual(values.GOOGLE_ANALYTICS_SECRET, undefined, 'the runtime name is delivered by deliverAs, never from a brand key of the same name');
  });

  test('composeTargetEnv: no .env anywhere composes nothing and never throws', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
    }, 'omega-config-env-compose-empty-');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
    });

    assert.deepStrictEqual(values, {});
    assert.deepStrictEqual(sources, {});
  });

  test('loadEnv with a target: the brand-level GA4 secret lands under the runtime name', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'GOOGLE_ANALYTICS_SECRET_EXTENSION=ext-stream\n',
    }, 'omega-config-env-deliver-load-');
    const env = ownEnv(GA_KEYS);

    loadEnv(path.join(root, 'brand', 'targets', 'extension'), { target: 'extension', env });

    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, 'ext-stream', 'the extension reads the one runtime name');
    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET_EXTENSION, undefined, 'the brand-level name is consumed by the rename');
  });

  test('loadEnv with a target: a value already under the delivered name wins', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'GOOGLE_ANALYTICS_SECRET_EXTENSION=ext-stream\n',
    }, 'omega-config-env-deliver-explicit-');
    const env = { ...ownEnv(GA_KEYS), GOOGLE_ANALYTICS_SECRET: 'shell-secret' };

    loadEnv(path.join(root, 'brand', 'targets', 'extension'), { target: 'extension', env });

    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, 'shell-secret', 'an explicit answer is never overridden');
  });

  test('loadEnv without a target: nothing is renamed', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'GOOGLE_ANALYTICS_SECRET_EXTENSION=ext-stream\n',
    }, 'omega-config-env-deliver-none-');
    const env = ownEnv(GA_KEYS);

    loadEnv(path.join(root, 'brand', 'targets', 'extension'), { env });

    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET_EXTENSION, 'ext-stream', 'the cascade still loads the brand-level name');
    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, undefined, 'no target, no rename');
  });

  test('composeTargetEnv: the target layer renames too, and overrides the brand', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'GOOGLE_ANALYTICS_SECRET_BACKEND=brand-stream\n',
      'brand/targets/backend/.env': 'GOOGLE_ANALYTICS_SECRET_BACKEND=target-stream\n',
    }, 'omega-config-env-deliver-target-layer-');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
    });

    assert.strictEqual(values.GOOGLE_ANALYTICS_SECRET, 'target-stream', "the target's own answer wins");
    assert.strictEqual(sources.GOOGLE_ANALYTICS_SECRET, 'target');
    assert.strictEqual(values.GOOGLE_ANALYTICS_SECRET_BACKEND, undefined, 'one key ships, under the delivered name');
  });

  test('reloadEnv: an edited file value lands, and a key the env object started with is untouched', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVT19_FILE=old\nENVT19_SHELL=old\n',
    }, 'omega-config-env-reload-own-');
    const brandRoot = path.join(root, 'brand');

    // A second object took both keys from the file: what it holds is no fact about the first
    const other = ownEnv();
    loadEnv(brandRoot, { env: other });

    const env = ownEnv({ ENVT19_SHELL: 'shell' });
    loadEnv(brandRoot, { env });
    assert.strictEqual(env.ENVT19_FILE, 'old', 'the key came from the file, or the case proves nothing');

    fs.writeFileSync(path.join(brandRoot, '.env'), 'ENVT19_FILE=new\nENVT19_SHELL=new\n');
    reloadEnv(brandRoot, { env });

    assert.strictEqual(env.ENVT19_FILE, 'new');
    assert.strictEqual(env.ENVT19_SHELL, 'shell');
    assert.strictEqual(other.ENVT19_FILE, 'old', 'the other object keeps what it loaded');
  });

  test('reloadEnv: a shell-set source key keeps the delivered name, with no file declaring it', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVT17_X=brand\n',
    }, 'omega-config-env-deliver-reload-shell-');
    const env = webShell();
    const websiteDir = path.join(root, 'brand', 'targets', 'website');

    loadEnv(websiteDir, { target: 'web', env });
    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, 'shell-web-stream', 'the boot load delivers the shell value, or the case proves nothing');

    reloadEnv(websiteDir, { target: 'web', env });

    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, 'shell-web-stream', "a delivered name inherits its source key's SHELL ownership: a reload never drops it");
  });

  test('reloadEnv: a shell-set source key still beats the file that declares the same name', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': `${WEB_SOURCE_KEY}=file-web-stream\n`,
    }, 'omega-config-env-deliver-reload-shell-vs-file-');
    const env = webShell();
    const websiteDir = path.join(root, 'brand', 'targets', 'website');

    loadEnv(websiteDir, { target: 'web', env });
    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, 'shell-web-stream', 'the shell beats the file at boot, or the case proves nothing');

    reloadEnv(websiteDir, { target: 'web', env });

    assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, 'shell-web-stream', 'the reload re-reads the file, and the shell keeps winning');
  });

  // ─── Environment overlays ───
  // `.env.<environment>` overlays the `.env` beside it, the widespread standard.
  // The environment names are exactly what envEnvironment() returns — one
  // vocabulary with the runtime's own (`development` | `testing` | `production`).
  test('envEnvironment(): one vocabulary, the named input wins, then production, else development, and no signal is production', () => {
    // The resolver's answer on an env of exactly <env>.
    const only = (env) => envEnvironment({ env });

    // The one input wins outright: the ambient answer is the PRODUCER of
    // OMEGA_ENVIRONMENT, so once a lane has named one, the sniff never contradicts it.
    assert.strictEqual(only({ OMEGA_ENVIRONMENT: 'development', ENVIRONMENT: 'production' }), 'development', 'the named input wins over every sniff');
    assert.strictEqual(only({ OMEGA_ENVIRONMENT: 'testing', ENVIRONMENT: 'production' }), 'testing', 'a test run is named by the one input, and it wins over every sniff');
    assert.strictEqual(only({ OMEGA_ENVIRONMENT: 'staging' }), 'production', 'a fourth word is not an input, so the sniff answers');

    // The retired test-mode flag names nothing: the remaining sniffs answer.
    assert.strictEqual(only({ OMEGA_TEST_MODE: 'true', ENVIRONMENT: 'production' }), 'production', 'the retired flag is not a testing signal');
    assert.strictEqual(only({ OMEGA_TEST_MODE: 'true', FUNCTIONS_EMULATOR: 'true' }), 'development', 'the retired flag yields to the development signals');
    assert.strictEqual(only({ OMEGA_TEST_MODE: 'true' }), 'production', 'the retired flag alone is no signal, so production');

    assert.strictEqual(only({ ENVIRONMENT: 'production' }), 'production');
    assert.strictEqual(only({ ENVIRONMENT: 'development' }), 'development');
    assert.strictEqual(only({ FUNCTIONS_EMULATOR: 'true' }), 'development');
    assert.strictEqual(only({}), 'production', 'no signal is production — a deployed function carries none');

    // The list every overlay suffix and every scaffolded file is spelled from
    assert.deepStrictEqual(ENV_ENVIRONMENTS, ['development', 'testing', 'production']);
    for (const vars of [{ ENVIRONMENT: 'development' }, { ENVIRONMENT: 'production' }, { OMEGA_ENVIRONMENT: 'testing' }]) {
      assert.ok(ENV_ENVIRONMENTS.includes(only(vars)), 'the resolver can only ever answer a name from the list');
    }
  });

  test('loadEnv: .env.<environment> overlays the .env beside it, at every layer', () => {
    const { root, env } = ownHome(companyFixture('env-overlay-load', {
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/.env': 'ENVO1_C=company\nENVO1_B=company\nENVO1_L=company\n',
      'parent/company/.env.development': 'ENVO1_C=company-dev\n',
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'brand/.env': 'ENVO1_B=brand\nENVO1_L=brand\n',
      'brand/.env.development': 'ENVO1_B=brand-dev\n',
      'brand/targets/site/.env': 'ENVO1_L=local\n',
      'brand/targets/site/.env.development': 'ENVO1_L=local-dev\n',
    }));

    const brandRoot = path.join(root, 'brand');

    const { loaded } = loadEnv(path.join(brandRoot, 'targets', 'site'), { environment: 'development', env });

    assert.strictEqual(env.ENVO1_L, 'local-dev', "the local layer's overlay beats its own base");
    assert.strictEqual(env.ENVO1_B, 'brand-dev', 'a brand overlay beats the brand base, and still loses to a stronger layer');
    assert.strictEqual(env.ENVO1_C, 'company-dev');
    assert.deepStrictEqual(loaded, [
      path.join(brandRoot, 'targets', 'site', '.env.development'),
      path.join(brandRoot, 'targets', 'site', '.env'),
      path.join(brandRoot, '.env.development'),
      path.join(brandRoot, '.env'),
      path.join(root, 'parent', 'company', '.env.development'),
      path.join(root, 'parent', 'company', '.env'),
    ], 'each layer contributes its overlay first, then its base');
  });

  test('loadEnv: only the RUNNING environment overlays, another environment file is never read', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVO2_K=base\n',
      'brand/.env.production': 'ENVO2_K=production\n',
      'brand/.env.testing': 'ENVO2_K=testing\n',
    }, 'omega-config-env-overlay-other-');
    const env = ownEnv();

    const { loaded } = loadEnv(path.join(root, 'brand', 'targets', 'site'), { environment: 'development', env });

    assert.strictEqual(env.ENVO2_K, 'base', "a development run never reads another environment's file");
    assert.deepStrictEqual(loaded, [path.join(root, 'brand', '.env')]);
  });

  test('loadEnv: no overlay file leaves the chain exactly as it was', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'ENVO3_K=base\n',
    }, 'omega-config-env-overlay-absent-');
    const env = ownEnv();

    const { chain, loaded } = loadEnv(path.join(root, 'brand', 'targets', 'site'), { environment: 'development', env });

    assert.deepStrictEqual(loaded, [path.join(root, 'brand', '.env')], 'a missing overlay skips silently');
    assert.deepStrictEqual(chain, {
      local: path.join(root, 'brand', 'targets', 'site', '.env'),
      brand: path.join(root, 'brand', '.env'),
      company: null,
    }, 'the chain shape is the three base layers, unchanged');
    assert.strictEqual(env.ENVO3_K, 'base');
  });

  test('composeTargetEnv: the environment overlay overrides the base within each layer', () => {
    const { root, env } = ownHome(companyFixture('env-overlay-compose', {
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/.env': 'GH_TOKEN=company\nOMEGA_ADMIN_KEY=company\n',
      'parent/company/.env.testing': 'GH_TOKEN=company-testing\n',
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'brand/.env': 'OMEGA_ADMIN_KEY=brand\nOMEGA_WEBHOOK_KEY=brand\n',
      'brand/.env.testing': 'OMEGA_ADMIN_KEY=brand-testing\n',
      'brand/targets/backend/.env': 'OMEGA_WEBHOOK_KEY=target\n',
      'brand/targets/backend/.env.testing': 'OMEGA_WEBHOOK_KEY=target-testing\n',
    }));
    const brandRoot = path.join(root, 'brand');

    const { values, sources } = composeTargetEnv({
      targetDir: path.join(brandRoot, 'targets', 'backend'),
      target: 'backend',
      environment: 'testing',
      env,
    });

    assert.strictEqual(values.GH_TOKEN, 'company-testing');
    assert.strictEqual(sources.GH_TOKEN, 'company', 'an overlay is its layer, not a layer of its own');
    assert.strictEqual(values.OMEGA_ADMIN_KEY, 'brand-testing', "the brand's overlay beats the brand base and the company layer");
    assert.strictEqual(values.OMEGA_WEBHOOK_KEY, 'target-testing');
    assert.strictEqual(sources.OMEGA_WEBHOOK_KEY, 'target');
  });

  test("composeTargetEnv: another environment's overlay never rides the artifact", () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'OMEGA_ADMIN_KEY=base\n',
      'brand/.env.development': 'OMEGA_ADMIN_KEY=development\n',
      'brand/.env.production': 'OMEGA_ADMIN_KEY=production\n',
    }, 'omega-config-env-overlay-compose-other-');

    const deployed = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
      environment: 'production',
    });
    assert.strictEqual(deployed.values.OMEGA_ADMIN_KEY, 'production', 'a deploy composes base + production');

    const local = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
      environment: 'development',
    });
    assert.strictEqual(local.values.OMEGA_ADMIN_KEY, 'development', 'the emulator composes base + development');
  });

  test('composeTargetEnv: the schema still filters an overlay — an unclaimed key never rides down', (t) => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'OMEGA_ADMIN_KEY=base\n',
      'brand/.env.development': 'OMEGA_ADMIN_KEY=dev\nCSC_KEY_PASSWORD=desktop-only\n',
    }, 'omega-config-env-overlay-compose-filter-');

    const { values } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
      environment: 'development',
    });

    assert.strictEqual(values.OMEGA_ADMIN_KEY, 'dev');
    assert.strictEqual(values.CSC_KEY_PASSWORD, undefined, 'an overlay is filtered by the schema exactly like the base');
  });

  test('composeTargetEnv: the backend composes the license key for the PUBLISHER, and the artifact never carries it', () => {
    const root = writeTree({
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
      'brand/.env': 'OMEGA_LICENSE_KEY=omg_live_fixture\nOMEGA_ADMIN_KEY=admin\n',
    }, 'omega-config-env-compose-license-');

    const { values } = composeTargetEnv({
      targetDir: path.join(root, 'brand', 'targets', 'backend'),
      target: 'backend',
      environment: 'production',
    });

    // The precheck publishes this value as the repo secret the composed workflow
    // injects, so the runner's `omega deploy --direct` can run the license check
    // where the deploy now runs. That is the ONLY reason it composes at all.
    assert.strictEqual(values.OMEGA_LICENSE_KEY, 'omg_live_fixture');

    // The .env the functions upload ships with is the narrower set: a `ci`
    // delivery is a runner-env key, never an artifact line.
    const shipped = artifactEnvValues('backend', values);
    assert.strictEqual(shipped.OMEGA_LICENSE_KEY, undefined, 'a shipped .env never carries the license key');
    assert.strictEqual(shipped.OMEGA_ADMIN_KEY, 'admin', 'every `env` delivery still rides');
  });
});
