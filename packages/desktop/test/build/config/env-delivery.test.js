// The env schema is the ONE declaration of how a key reaches the desktop app: the build
// workflow's env block, the bundle task's bake, and the deploy precheck's secrets
// publish all read `delivery: { desktop: … }` and nothing else. Offline: ensureTarget
// scaffolds into a satisfied temp consumer, and the composed env comes from a temp brand.

const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');

const { publishSecretKeys, bakeKeys, renderSecretsBlock, WORKFLOW_OWNED_KEYS } = require('../../../dist/vendor/config/env-delivery.js');
const { composeTargetEnv, recordBrand } = require('../../../dist/vendor/config/index.js');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const { loadDesktopEnv } = require(path.join(SRC, 'utils', 'load-env.js'));
const build = require(path.join(SRC, 'build.js'));
const { ensureTarget } = require(path.join(SRC, 'commands', 'lib', 'ensure-target.js'));
const bundleTask = require(path.join(SRC, 'gulp', 'tasks', 'bundle.js'));
const { collectTargetSecrets } = require('../../../dist/vendor/devkit/target-secrets.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, writeTree } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');

const package = build.getPackage('main');

/** A consumer whose peer deps are already satisfied: the steady state. */
function stageConsumer() {
  const tmp = mkTmp('desktop-env-delivery-');
  const devDependencies = { [package.name]: `^${package.version}` };
  for (const [name, ver] of Object.entries(package.peerDependencies || {})) {
    devDependencies[name] = ver;
  }
  jetpack.write(path.join(tmp, 'package.json'), `${JSON.stringify({ name: 'staged-app', version: '1.0.0', devDependencies }, null, 2)}\n`);
  return tmp;
}

/** A brand root with a targets/desktop target under it: answers the target's folder. */
function tmpBrand(brandEnv) {
  const brand = mkTmp('desktop-brand-');
  jetpack.write(path.join(brand, 'config', 'omega.json5'), '{ brand: { id: "b" } }');
  if (brandEnv !== undefined) fs.writeFileSync(path.join(brand, ENV_FILE), brandEnv);

  const target = path.join(brand, 'targets', 'desktop');
  fs.mkdirSync(target, { recursive: true });

  return target;
}

describe('env delivery: the workflow block, the bake list, and the secrets publish from ONE schema', () => {
  test('the build workflow renders the schema block: every CI key, no hand list, no token left', async () => {
    const tmp = stageConsumer();

    await ensureTarget({ projectDir: tmp });
    const workflow = jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml'));

    assert.ok(!workflow.includes('{{ githubSecrets }}'), `expected ${JSON.stringify(workflow)} not to include ${JSON.stringify('{{ githubSecrets }}')}`);
    const block = `  ${renderSecretsBlock('desktop', { indent: '  ' })}\n`;
    assert.ok(workflow.includes(block), `expected ${JSON.stringify(workflow)} to include ${JSON.stringify(block)}`);

    for (const key of publishSecretKeys('desktop').filter((k) => !WORKFLOW_OWNED_KEYS.includes(k))) {
      // Once each: the workflow-level env is the ONE place a secret is
      // named, so a job or step never restates one.
      assert.strictEqual(workflow.split(`${key}: \${{ secrets.${key} }}`).length - 1, 1);
    }

    // The repo holds one Analytics secret per target, and this run gets the app's alone.
    assert.deepStrictEqual([...workflow.matchAll(/secrets\.(\w*ANALYTICS\w*)/g)].map(([, key]) => key), ['GOOGLE_ANALYTICS_SECRET_DESKTOP']);

    // The two DELIBERATE step-level overrides: the mac signing assets are
    // decoded to files, so those two names are paths there. Each is gated on
    // its secret existing: an empty secret reads as UNSET after the sanitize
    // pass, so a brand with no cert builds unsigned.
    assert.ok(workflow.includes("CSC_LINK:         ${{ secrets.CSC_LINK != '' && 'config/certs/dev-id.p12' || '' }}"), `expected ${JSON.stringify(workflow)} to include ${JSON.stringify("CSC_LINK:         ${{ secrets.CSC_LINK != '' && 'config/certs/dev-id.p12' || '' }}")}`);
    assert.ok(workflow.includes("APPLE_API_KEY:    ${{ secrets.APPLE_API_KEY != '' && 'config/certs/AuthKey.p8' || '' }}"), `expected ${JSON.stringify(workflow)} to include ${JSON.stringify("APPLE_API_KEY:    ${{ secrets.APPLE_API_KEY != '' && 'config/certs/AuthKey.p8' || '' }}")}`);
  });

  test('the bundle bake is exactly the schema\'s bake list, valued from the build env', () => {
    assert.deepStrictEqual(bundleTask.BAKED_KEYS, bakeKeys('desktop'));
    assert.deepStrictEqual(bundleTask.BAKED_KEYS, ['GOOGLE_ANALYTICS_SECRET']);

    // A key with a value is replaced in the bundle; an unset one leaves the
    // `process.env` reference intact, so local dev still reads it live.
    assert.deepStrictEqual(bundleTask.bakeDefinitions({ GOOGLE_ANALYTICS_SECRET: 'fixture-mp-secret' }), { 'process.env.GOOGLE_ANALYTICS_SECRET': '"fixture-mp-secret"' });
    assert.deepStrictEqual(bundleTask.bakeDefinitions({}), {});

    // A key the schema does NOT bake never reaches a shipped artifact.
    assert.deepStrictEqual(bundleTask.bakeDefinitions({ CSC_KEY_PASSWORD: 'nope' }), {});
  });

  test('the bake REFUSES a configured stream with no secret in build mode, warns in development', () => {
    // A packaged app ships no `.env` and a CI runner has none either, so a
    // GA4 stream id with no Measurement Protocol secret would bundle no
    // replacement at all and ship an app that sends no events, silently.
    const configured = { analytics: { providers: { google: { id: 'G-FIXTURE' } } } };
    const quiet = { log() {}, warn() {}, error() {} };
    let thrown = null;
    try {
      bundleTask.bakeDefinitions({}, { config: configured, mode: { build: true }, logger: quiet });
    } catch (e) {
      thrown = e;
    }

    assert.strictEqual(thrown === null, false);
    // The BRAND-level key a human sets, and the config path that owes it.
    assert.ok(thrown.message.includes('GOOGLE_ANALYTICS_SECRET_DESKTOP'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('GOOGLE_ANALYTICS_SECRET_DESKTOP')}`);
    assert.ok(thrown.message.includes('analytics.providers.google.id'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('analytics.providers.google.id')}`);

    // A publish run is a build for this purpose.
    let onPublish = null;
    try {
      bundleTask.bakeDefinitions({}, { config: configured, mode: { publish: true }, logger: quiet });
    } catch (e) {
      onPublish = e;
    }
    assert.strictEqual(onPublish === null, false);

    // Development warns and keeps going: a half-configured brand is a
    // normal step on the way to a configured one.
    const said = [];
    const loud = { log() {}, warn: (m) => said.push(m), error() {} };
    assert.deepStrictEqual(bundleTask.bakeDefinitions({}, { config: configured, mode: { build: false, publish: false }, logger: loud }), {});
    assert.ok(said.join('\n').includes('GOOGLE_ANALYTICS_SECRET_DESKTOP'), `expected ${JSON.stringify(said.join('\n'))} to include ${JSON.stringify('GOOGLE_ANALYTICS_SECRET_DESKTOP')}`);

    // The secret under its DELIVERED name settles the rule and bakes.
    assert.deepStrictEqual(bundleTask.bakeDefinitions({ GOOGLE_ANALYTICS_SECRET: 'shh' }, { config: configured, mode: { build: true }, logger: quiet }), { 'process.env.GOOGLE_ANALYTICS_SECRET': '"shh"' });

    // No stream configured, nothing owed.
    assert.deepStrictEqual(bundleTask.bakeDefinitions({}, { config: {}, mode: { build: true }, logger: quiet }), {});
  });

  test('a runner that holds the Analytics secret under its .env name, with no .env there, builds the app with it', () => {
    const env = ownEnv({ GOOGLE_ANALYTICS_SECRET_DESKTOP: 'runner-stream', GOOGLE_ANALYTICS_SECRET: undefined });

    loadDesktopEnv(tmpBrand(), { env });

    assert.deepStrictEqual(bundleTask.bakeDefinitions(env, {
      config: { analytics: { providers: { google: { id: 'G-FIXTURE' } } } },
      mode: { build: true },
      logger: { log() {}, warn() {}, error() {} },
    }), { 'process.env.GOOGLE_ANALYTICS_SECRET': '"runner-stream"' });
  });

  test('a path the company\'s .env types for a signing file reaches a desktop command as the company\'s file, in full', () => {
    const typed = {
      CSC_LINK: '.omega/certificates/apple/other.p12',
      CSC_INSTALLER_LINK: '.omega/certificates/apple/installer.p12',
      APPLE_API_KEY: '.omega/certificates/apple/other.p8',
    };
    const root = writeTree({
      'parent/config/omega.json5': "{ brand: { id: 'acme-co' }, company: { id: 'self' } }",
      [`parent/company/${ENV_FILE}`]: Object.entries(typed).map(([key, file]) => `${key}="${file}"\n`).join(''),
      ...Object.fromEntries(Object.values(typed).map((file) => [`parent/company/${file}`, 'signing-bytes'])),
      'brand/config/omega.json5': "{ brand: { id: 'acme' }, company: { id: 'acme-co' } }",
      'brand/targets/desktop/package.json': '{ "name": "acme-desktop" }',
    }, 'desktop-company-');
    const env = { ...ownEnv([...Object.keys(typed), 'CSC_KEY_PASSWORD', 'APPLE_API_KEY_ID']), OMEGA_HOME: path.join(root, 'home') };
    recordBrand({ id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' }, { env });

    loadDesktopEnv(path.join(root, 'brand', 'targets', 'desktop'), { env });

    for (const [key, file] of Object.entries(typed)) {
      assert.strictEqual(env[key], path.join(root, 'parent', 'company', file));
    }
  });

  test('the secrets publish sends the schema DELIVERY set: a key CI never reads stays home', () => {
    const target = tmpBrand([
      'GH_TOKEN=brand-token',
      'APPLE_TEAM_ID=BRANDTEAM',
      'GOOGLE_ANALYTICS_SECRET_DESKTOP=desktop-stream',
      'OMEGA_ADMIN_KEY=backend-only',
      'MY_CUSTOM_THING=custom',
      '',
    ].join('\n'));

    const values = composeTargetEnv({ targetDir: target, target: 'desktop', environment: 'production' }).values;
    const keys = Object.keys(collectTargetSecrets({ targetDir: target, target: 'desktop' }));

    // OMEGA_ADMIN_KEY is the backend's and stays home; MY_CUSTOM_THING is
    // a key the schema never declared, so it is the CONSUMER's own and
    // travels to every target.
    assert.deepStrictEqual(keys.sort(), ['APPLE_TEAM_ID', 'GH_TOKEN', 'GOOGLE_ANALYTICS_SECRET_DESKTOP', 'MY_CUSTOM_THING']);
    assert.strictEqual(keys.every((key) => publishSecretKeys('desktop', { values }).includes(key)), true);
  });
});
