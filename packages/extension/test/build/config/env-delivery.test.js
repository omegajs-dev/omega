// The env schema is the ONE declaration of how a key reaches the extension: the
// publish workflow's secrets block, the build's bake list, and `omega deploy`'s
// secrets step all read `delivery: { extension: … }` and nothing else.
// Offline by construction: the scaffold writes into a temp dir, the `gh` boundary
// is injected, and a checkout is a real `git init` with a real `origin` in that
// temp dir (the origin gate reads it): no network, no remote.

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const { publishSecretKeys, bakeKeys, renderSecretsBlock, WORKFLOW_OWNED_KEYS } = require('../../../dist/vendor/config/env-delivery.js');
const { loadEnv } = require('../../../dist/vendor/config/index.js');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const { scaffoldDefaults } = require(path.join(SRC, 'gulp', 'tasks', 'defaults.js'));
// The bake seam is the BUNDLE's: the snapshot is baked into every emitted
// bundle, so the schema's bake list and its guard live with it.
const bundleTask = require(path.join(SRC, 'gulp', 'tasks', 'bundle.js'));
const { publishTargetSecrets } = require('../../../dist/vendor/devkit/target-secrets.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/extension/test');
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');

const quiet = { log() {}, warn() {}, error() {} };

// The env of a publish on a laptop with no key exported. It names the scratch home:
// a publish loads the brand's config, which writes the machine registry there.
const laptop = () => ({ OMEGA_HOME: process.env.OMEGA_HOME });

/** A temp target dir, optionally with a local-level .env. */
function tmpTarget(env) {
  const tmp = mkTmp('extension-env-delivery-');
  if (env !== undefined) fs.writeFileSync(path.join(tmp, ENV_FILE), env);
  return tmp;
}

/**
 * Declare the brand's owner, the publish precondition. Secrets belong to the
 * SOURCE repo, which derives as `<brand.id>-omega` under it.
 */
function declareRepo(dir, owner) {
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'omega.json5'), [
    '{',
    "  brand: { id: 'my-brand', name: 'My Brand', url: 'https://my.brand' },",
    `  repo: { provider: 'github', owner: '${owner}' },`,
    '  targets: { extension: { type: "extension" } },',
    '}',
  ].join('\n'));
}

/**
 * A real checkout AT `dir` (a standalone target is its own brand root): `git
 * init`, plus an `origin` when one is given. The publisher's origin gate reads
 * the brand root's own `.git` and remote, so a fixture is a repo, never a
 * stubbed answer. Re-running it on the same dir re-inits harmlessly and adds
 * the origin the first call left out.
 *
 * @param {string} dir - The directory to make a checkout.
 * @param {string} [remote] - The `origin` url; omitted, the checkout has none.
 * @returns {void}
 */
function checkout(dir, remote) {
  execFileSync('git', ['-C', dir, 'init', '-q']);
  if (remote) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote]);
}

describe('env delivery: the workflow block, the bake list, and the secrets publish from ONE schema', () => {
  test('the publish workflow renders the schema block: every CI key, no token left', () => {
    const tmp = tmpTarget();

    scaffoldDefaults({ outputDir: tmp });
    const workflow = fs.readFileSync(path.join(tmp, '.github', 'workflows', 'publish.yml'), 'utf8');

    assert.strictEqual(workflow.includes('{{ githubSecrets }}'), false);
    for (const key of publishSecretKeys('extension').filter((k) => !WORKFLOW_OWNED_KEYS.includes(k))) {
      const line = `  ${key}: \${{ secrets.${key} }}`;
      assert.strictEqual(workflow.split('\n').filter((own) => own === line).length, 1, `one line for ${key}`);
    }

    // A dispatched CI run has no `.env`, so the Measurement Protocol secret
    // only reaches the build through this block; without it every published
    // extension would bake an empty secret and send no events, silently.
    // The repo holds one per target, and this run gets the extension's alone.
    assert.deepStrictEqual([...workflow.matchAll(/secrets\.(\w*ANALYTICS\w*)/g)].map(([, key]) => key), ['GOOGLE_ANALYTICS_SECRET_EXTENSION']);

    // GH_TOKEN is the BRAND's cross-repo token (workflow-owned, so the rendered
    // block never restates it), never the run-scoped `secrets.GITHUB_TOKEN`:
    // the publish uploads its zips to `<brand.id>-releases`, a repo this run does not own.
    assert.ok(workflow.includes('GH_TOKEN: ${{ secrets.GH_TOKEN }}'), `expected ${JSON.stringify(workflow)} to include ${JSON.stringify('GH_TOKEN: ${{ secrets.GH_TOKEN }}')}`);
    assert.strictEqual(workflow.includes('GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}'), false);
  });

  test('the rendered block is the config renderer\'s, byte for byte', () => {
    const tmp = tmpTarget();

    scaffoldDefaults({ outputDir: tmp });
    const workflow = fs.readFileSync(path.join(tmp, '.github', 'workflows', 'publish.yml'), 'utf8');

    const block = `  ${renderSecretsBlock('extension', { indent: '  ' })}\n`;
    assert.ok(workflow.includes(block), `expected ${JSON.stringify(workflow)} to include ${JSON.stringify(block)}`);
  });

  test('the build bakes exactly the schema\'s bake list, valued from the build env', () => {
    // The key set is the schema's, so a new baked key is one schema entry.
    assert.deepStrictEqual(bundleTask.BAKED_KEYS, bakeKeys('extension'));
    assert.deepStrictEqual(bundleTask.BAKED_KEYS, ['GOOGLE_ANALYTICS_SECRET']);

    assert.strictEqual(bundleTask.readBakedEnv(ownEnv({ GOOGLE_ANALYTICS_SECRET: 'fixture-mp-secret' })).GOOGLE_ANALYTICS_SECRET, 'fixture-mp-secret');

    // Absent is the empty string, never undefined: the baked snapshot is
    // JSON and a missing key would read as "no analytics config at all".
    assert.strictEqual(bundleTask.readBakedEnv(ownEnv(['GOOGLE_ANALYTICS_SECRET'])).GOOGLE_ANALYTICS_SECRET, '');
  });

  test('the bake REFUSES a configured stream with no secret in build mode, warns in development', () => {
    // A CI publish runs with no `.env`, so a brand with a GA4 stream id and no
    // Measurement Protocol secret would bake an empty string and ship an
    // extension that sends no events, silently, forever.
    const configured = { analytics: { providers: { google: { id: 'G-FIXTURE' } } } };
    let thrown = null;
    try {
      bundleTask.readBakedEnv({}, { config: configured, build: true, logger: quiet });
    } catch (e) {
      thrown = e;
    }

    assert.strictEqual(thrown === null, false);
    // The BRAND-level key a human sets, and the config path that owes it.
    assert.ok(thrown.message.includes('GOOGLE_ANALYTICS_SECRET_EXTENSION'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('GOOGLE_ANALYTICS_SECRET_EXTENSION')}`);
    assert.ok(thrown.message.includes('analytics.providers.google.id'), `expected ${JSON.stringify(thrown.message)} to include ${JSON.stringify('analytics.providers.google.id')}`);

    // Development warns and keeps going: a half-configured brand is a
    // normal step on the way to a configured one.
    const said = [];
    const loud = { log() {}, warn: (m) => said.push(m), error() {} };
    const baked = bundleTask.readBakedEnv({}, { config: configured, build: false, logger: loud });
    assert.strictEqual(baked.GOOGLE_ANALYTICS_SECRET, '');
    assert.ok(said.join('\n').includes('GOOGLE_ANALYTICS_SECRET_EXTENSION'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('GOOGLE_ANALYTICS_SECRET_EXTENSION')}`);

    // The secret under its DELIVERED name is the value the build holds.
    assert.strictEqual(bundleTask.readBakedEnv({ GOOGLE_ANALYTICS_SECRET: 'shh' }, { config: configured, build: true, logger: quiet }).GOOGLE_ANALYTICS_SECRET, 'shh');

    // No stream configured, nothing owed.
    assert.strictEqual(bundleTask.readBakedEnv({}, { config: {}, build: true, logger: quiet }).GOOGLE_ANALYTICS_SECRET, '');
  });

  test('a runner that holds the Analytics secret under its .env name, with no .env there, builds the extension with it', () => {
    const env = ownEnv({ GOOGLE_ANALYTICS_SECRET_EXTENSION: 'runner-stream', GOOGLE_ANALYTICS_SECRET: undefined });

    // The load every extension verb opens with
    loadEnv(tmpTarget(), { target: 'extension', env });

    const baked = bundleTask.readBakedEnv(env, { config: { analytics: { providers: { google: { id: 'G-FIXTURE' } } } }, build: true, logger: quiet });
    assert.strictEqual(baked.GOOGLE_ANALYTICS_SECRET, 'runner-stream');
  });

  test('the secrets publish sends the schema set, valued from the composed env, on stdin', () => {
    const tmp = tmpTarget('CHROME_CLIENT_ID=chrome-id\nGH_TOKEN=brand-token\nGOOGLE_ANALYTICS_SECRET_EXTENSION=mp-secret\nMY_CUSTOM_THING=custom\n');
    declareRepo(tmp, 'acme');
    checkout(tmp, 'git@github.com:acme/my-brand-omega.git');
    const gh = [];

    const result = publishTargetSecrets({
      targetDir: tmp,
      target: 'extension',
      logger: quiet,
      env: laptop(),
      execFn: (file, args, options) => { gh.push({ file, args, input: (options || {}).input }); return ''; },
    });

    // GOOGLE_ANALYTICS_SECRET_EXTENSION is sent under its `.env` name; a key the
    // schema never declared is the CONSUMER's own and travels too. GH_TOKEN is the
    // extension's OWN delivery: the publish uploads its zips to `<brand.id>-releases`,
    // so this push arms the repo with the brand token itself.
    assert.deepStrictEqual(result.published, ['CHROME_CLIENT_ID', 'GH_TOKEN', 'GOOGLE_ANALYTICS_SECRET_EXTENSION', 'MY_CUSTOM_THING']);
    assert.deepStrictEqual(gh.map((c) => c.args.join(' ')), [
      '--version',
      'api user',
      'secret set CHROME_CLIENT_ID --repo acme/my-brand-omega',
      'secret set GH_TOKEN --repo acme/my-brand-omega',
      'secret set GOOGLE_ANALYTICS_SECRET_EXTENSION --repo acme/my-brand-omega',
      'secret set MY_CUSTOM_THING --repo acme/my-brand-omega',
    ]);
    assert.deepStrictEqual(gh.slice(2).map((c) => c.input), ['chrome-id', 'brand-token', 'mp-secret', 'custom']);
  });

  test('the secrets publish skips LOUDLY on CI, an empty cascade and no remote, and REFUSES a stranger\'s repo', async () => {
    const noGh = () => { throw new Error('gh must not run'); };
    const messages = [];
    const loud = { log: (m) => messages.push(m), warn: (m) => messages.push(m), error: (m) => messages.push(m) };

    // A key the schema DECLARES for another target: nothing composes here.
    const empty = tmpTarget('OMEGA_ADMIN_KEY=backend-only\n');
    declareRepo(empty, 'acme');

    assert.deepStrictEqual(publishTargetSecrets({ targetDir: empty, target: 'extension', logger: loud, env: { ...laptop(), CI: 'true' }, execFn: noGh }), { skipped: 'ci' });

    assert.deepStrictEqual(publishTargetSecrets({ targetDir: empty, target: 'extension', logger: loud, env: laptop(), execFn: noGh }), { skipped: 'no-secrets' });

    const keyed = tmpTarget('CHROME_CLIENT_ID=chrome-id\n');
    declareRepo(keyed, 'acme');
    // A checkout nobody has pushed yet: no origin at all.
    checkout(keyed);
    assert.deepStrictEqual(publishTargetSecrets({
      targetDir: keyed,
      target: 'extension',
      logger: loud,
      env: laptop(),
      execFn: noGh,
    }), { skipped: 'no-remote' });

    // The enclosing checkout is not the brand's repo: never arm a stranger's
    // Actions with this brand's store credentials. It REFUSES on the one drift
    // line, and gh never runs.
    checkout(keyed, 'git@github.com:omegajs-dev/omega.git');
    await assert.rejects(async () => publishTargetSecrets({
      targetDir: keyed,
      target: 'extension',
      logger: loud,
      env: laptop(),
      execFn: noGh,
    }), { message: /origin is omegajs-dev\/omega but config derives acme\/my-brand-omega: fix repo\.owner in config\/omega\.json5 or move the repo/ });

    const said = messages.join('\n');
    assert.ok(said.includes('CI already has the repo secrets'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('CI already has the repo secrets')}`);
    assert.ok(said.includes('no keys composed for this target'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('no keys composed for this target')}`);
    assert.ok(said.includes('no GitHub remote'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('no GitHub remote')}`);
  });
});
