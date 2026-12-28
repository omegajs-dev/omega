/**
 * Unit tests for @omega.js/config's delivery renderer: the ONE place that says HOW a
 * declared env key reaches its consumer. The three deliveries ('env', 'ci', 'bake'):
 * docs/shared/config.md § The env schema.
 *
 * The fixture schema pins the renderer's RULES; the real-schema block pins the
 * inventory those rules produce per target.
 */
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  workflowSecretKeys, renderSecretsBlock, bakeKeys, publishSecretKeys,
  envFileKeys, renderEnvFileKeys, artifactEnvValues,
  WORKFLOW_OWNED_KEYS, DELIVERY_MODES, deliveredKeys, ENV_SCHEMA,
  composeTargetEnv, loadEnv,
} = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

// A miniature schema: one entry per rule the renderer applies.
const FIXTURE = [
  { name: 'BACKEND_ONLY',    owner: 't', targets: ['backend'],          group: 'backend-services', secret: true,  required: false, delivery: { backend: 'env' },              description: 'Read from the composed dist/.env.' },
  { name: 'BACKEND_RUNNER',  owner: 't', targets: ['backend'],          group: 'license',          secret: true,  required: false, delivery: { backend: 'ci' },               description: 'The deploy process reads it on the runner; the artifact never does.' },
  { name: 'GH_TOKEN',        owner: 't', targets: ['web'],              group: 'github',           secret: true,  required: false, delivery: { web: 'ci' },                   description: 'The workflow template declares this one itself.' },
  { name: 'WEB_CI',          owner: 't', targets: ['web'],              group: 'captcha',          secret: false, required: false, delivery: { web: 'ci' },                   description: 'Injected into the web build step.' },
  { name: 'MACHINE_PATH',    owner: 't', targets: ['web'],              group: 'fontawesome',      secret: false, required: false, delivery: { web: 'ci' }, machineLocal: true, description: 'A developer-machine path — never published.' },
  { name: 'STREAM_SECRET_WEB', owner: 't', targets: ['web'],            group: 'machine',          secret: true,  required: false, delivery: { web: 'ci' }, deliverAs: 'STREAM_SECRET', description: 'Sent under its `.env` name, read under the short one.' },
  { name: 'BAKED',           owner: 't', targets: ['extension'],        group: 'machine',          secret: true,  required: false, delivery: { extension: 'bake' }, publicAtRest: true, description: 'Written into the shipped artifact.' },
  { match: /^DYNAMIC_.+$/,   owner: 't', targets: ['backend'],          group: 'backend-services', secret: true,  required: false, delivery: { backend: 'env' },              description: 'A pattern family — no fixed name to render.' },
];

// The same bake, undeclared: a real credential one edit away from the artifact.
const UNSAFE_BAKE = [
  { name: 'API_SECRET', owner: 't', targets: ['extension'], group: 'machine', secret: true, required: false, delivery: { extension: 'bake' }, description: 'A credential nobody declared public-at-rest.' },
];

// ─── The composed half: match families and custom keys ───

// What a brand's production cascade actually holds: the OAuth family the schema
// knows only as a PATTERN, a key of the consumer's own the schema does not know
// at all, a machine-local path, and a key whose only delivery is local.
const COMPOSED = {
  CONNECTIONS_GITHUB_CLIENT_ID: 'x',
  CONNECTIONS_GITHUB_CLIENT_SECRET: 'x',
  ACME_WEBHOOK_KEY: 'x',
  OMEGA_FONTAWESOME_ROOT: 'x',
  OPENAI_API_KEY: 'x',
};

// ─── The keys `omega manage` alone reads, on the owner's machine ───

const COMPANY_ENV = { APPLE_KEYCHAIN_PASSWORD: 'keychain', MRLOGO_API_KEY: 'mrlogo', DIRECTORY_SERVICE_ACCOUNT: '.omega/secrets/directory.json' };
const BRAND_ENV = { LOGO_API_ID_TOKEN: 'id-token', OMEGA_ACCOUNT_PASSWORD__SUPPORT_ACME_TEST: 'pinned' };
const OWNER_KEYS = { ...COMPANY_ENV, ...BRAND_ENV };

/** A brand of a company, with a `.env` at each: the brand's also holds ACME_WEBHOOK_KEY, a key of its own. */
function stageOwnerKeys() {
  const envFile = (values) => Object.entries(values).map(([key, value]) => `${key}="${value}"\n`).join('');
  const root = writeTree({
    'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
    'parent/company/.env': envFile(COMPANY_ENV),
    'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
    'brand/.env': envFile({ ...BRAND_ENV, ACME_WEBHOOK_KEY: 'own' }),
  }, 'omega-config-owner-keys-');
  const { env } = ownHome({
    home: path.join(root, 'home'),
    parent: { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' },
  }, Object.fromEntries(Object.keys(OWNER_KEYS).map((key) => [key, undefined])));

  return { brandRoot: path.join(root, 'brand'), env };
}

describe('env-delivery', () => {
  test('DELIVERY_MODES: the three ways a key travels', () => {
    assert.deepStrictEqual(DELIVERY_MODES, ['env', 'ci', 'bake']);
  });

  test('workflowSecretKeys(): ci and bake, sorted, machine-local dropped', () => {
    // BACKEND_ONLY is 'env' (it never reaches a runner); MACHINE_PATH is a
    // developer-machine value; STREAM_SECRET_WEB keeps its `.env` name on GitHub
    assert.deepStrictEqual(workflowSecretKeys('web', { schema: FIXTURE }), [
      'GH_TOKEN',
      'STREAM_SECRET_WEB',
      'WEB_CI',
    ]);

    // bake IMPLIES ci — the workflow injects what the build bakes
    assert.deepStrictEqual(workflowSecretKeys('extension', { schema: FIXTURE }), ['BAKED']);

    // A target no entry names gets nothing
    assert.deepStrictEqual(workflowSecretKeys('desktop', { schema: FIXTURE }), []);
  });

  test('renderSecretsBlock(): sorted `KEY: ${{ secrets.KEY }}` lines at the token indent', () => {
    const block = renderSecretsBlock('web', { schema: FIXTURE });

    assert.strictEqual(block, [
      'STREAM_SECRET_WEB: ${{ secrets.STREAM_SECRET_WEB }}',
      'WEB_CI: ${{ secrets.WEB_CI }}',
    ].join('\n  '));

    // The template's own env: block already declares these — a repeated YAML
    // mapping key is invalid, so the generated block never restates them
    assert.ok(!block.includes('GH_TOKEN'), 'a workflow-owned key never renders');
    assert.deepStrictEqual(WORKFLOW_OWNED_KEYS, ['GH_TOKEN', 'CLOUDFLARE_TOKEN', 'NODE_VERSION', 'NODE_ENV']);
  });

  test('renderSecretsBlock(): the indent is the caller\'s, and an empty block is still valid YAML', () => {
    const indented = renderSecretsBlock('web', { schema: FIXTURE, indent: '      ' });
    assert.strictEqual(indented, [
      'STREAM_SECRET_WEB: ${{ secrets.STREAM_SECRET_WEB }}',
      'WEB_CI: ${{ secrets.WEB_CI }}',
    ].join('\n      '));

    const empty = renderSecretsBlock('desktop', { schema: FIXTURE });
    assert.match(empty, /^# /, 'nothing to inject renders one self-explaining comment line');
  });

  test('bakeKeys(): only what the build writes into the artifact', () => {
    assert.deepStrictEqual(bakeKeys('extension', { schema: FIXTURE }), ['BAKED']);
    assert.deepStrictEqual(bakeKeys('web', { schema: FIXTURE }), [], 'a ci key is not a bake');
  });

  test('a secret bake without publicAtRest THROWS — a credential never reaches an artifact', () => {
    const message = /API_SECRET.*publicAtRest/s;

    assert.throws(() => bakeKeys('extension', { schema: UNSAFE_BAKE }), { message: message });
    // bake implies ci, so the workflow lanes walk the same entry and refuse too
    assert.throws(() => workflowSecretKeys('extension', { schema: UNSAFE_BAKE }), { message: message });
    assert.throws(() => renderSecretsBlock('extension', { schema: UNSAFE_BAKE }), { message: message });
    assert.throws(() => publishSecretKeys('extension', { schema: UNSAFE_BAKE }), { message: message });

    // Another target's lists never walk it — the refusal is per target
    assert.deepStrictEqual(workflowSecretKeys('web', { schema: UNSAFE_BAKE }), []);
  });

  test('publishSecretKeys(): what push-secrets sends — the workflow set, workflow-owned keys included', () => {
    const published = publishSecretKeys('web', { schema: FIXTURE });

    assert.deepStrictEqual(published, workflowSecretKeys('web', { schema: FIXTURE }));
    assert.ok(published.includes('GH_TOKEN'), 'the repo secret must EXIST even though the block never restates it');
    assert.ok(!published.includes('MACHINE_PATH'), 'a machine-local value never leaves the machine');
  });

  // ─── The real inventory ───
  test('web: the build-step keys, and nothing the backend alone reads', () => {
    assert.deepStrictEqual(workflowSecretKeys('web'), [
      'CLOUDFLARE_TOKEN',
      'GH_TOKEN',
      'OMEGA_LICENSE_KEY',
    ]);

    const block = renderSecretsBlock('web');
    // The reCAPTCHA SITE key is config now: a public key the page renders
    // is not a secret, so no CI line delivers it and the build reads it from
    // captcha.providers.recaptcha.siteKey
    assert.ok(!block.includes('RECAPTCHA_SITE_KEY'), 'a public site key rides the config, never the secrets block');
    assert.ok(block.includes('OMEGA_LICENSE_KEY: ${{ secrets.OMEGA_LICENSE_KEY }}'));
    // the AI key is `env` on every target it names now, which is the
    // laptop's composed .env. Translation runs locally and CI reads the
    // committed cache, so no runner is ever handed the key.
    assert.ok(!block.includes('OPENAI_API_KEY'), 'an `env` delivery renders no workflow line');
    assert.ok(!block.includes('GH_TOKEN'), 'the template declares it itself');
    for (const backendOnly of ['STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'SENDGRID_API_KEY']) {
      assert.ok(!block.includes(backendOnly), `${backendOnly} is a backend runtime key — a static site build never sees it`);
    }
    assert.ok(!block.includes('OMEGA_FONTAWESOME_ROOT'), 'the machine-local Pro path never publishes');

    assert.deepStrictEqual(bakeKeys('web'), [], 'the web build bakes nothing — the client blob reads the runner env');
  });

  // A page reports through its own Google tag, so no run of the website has a use for it
  test('web: a filled Analytics secret is neither sent nor injected, under either of its names', () => {
    const values = { GOOGLE_ANALYTICS_SECRET: 'x', GOOGLE_ANALYTICS_SECRET_WEB: 'x' };

    assert.deepStrictEqual(publishSecretKeys('web', { values }), ['CLOUDFLARE_TOKEN', 'GH_TOKEN', 'OMEGA_LICENSE_KEY']);
    assert.strictEqual(renderSecretsBlock('web', { values }), 'OMEGA_LICENSE_KEY: ${{ secrets.OMEGA_LICENSE_KEY }}');
  });

  test('each target\'s run is handed the Analytics secret of its own stream, and no other target\'s', () => {
    // A composed env holds the secret under the short name, which is no key of the brand's own
    const values = { GOOGLE_ANALYTICS_SECRET: 'x' };
    const lines = (target) => renderSecretsBlock(target, { values }).split('\n').map((line) => line.trim()).filter((line) => line.includes('ANALYTICS'));

    assert.deepStrictEqual(lines('backend'), ['GOOGLE_ANALYTICS_SECRET_BACKEND: ${{ secrets.GOOGLE_ANALYTICS_SECRET_BACKEND }}']);
    assert.deepStrictEqual(lines('desktop'), ['GOOGLE_ANALYTICS_SECRET_DESKTOP: ${{ secrets.GOOGLE_ANALYTICS_SECRET_DESKTOP }}']);
    assert.deepStrictEqual(lines('extension'), ['GOOGLE_ANALYTICS_SECRET_EXTENSION: ${{ secrets.GOOGLE_ANALYTICS_SECRET_EXTENSION }}']);

    // The backend's workflow writes its .env from what the run holds, so both use one name
    assert.deepStrictEqual(envFileKeys('backend', { values }).filter((key) => key.includes('ANALYTICS')), ['GOOGLE_ANALYTICS_SECRET_BACKEND']);
  });

  /** The names GitHub holds one entry of the real schema under, whichever targets send it. */
  const sentAs = (entry) => [...new Set(Object.keys(entry.delivery || {}).flatMap((target) => publishSecretKeys(target, { schema: [entry] })))];

  // One repo holds the secrets of every target, so a shared name is one key written over another
  test('no two keys of the schema are sent to GitHub under one name', () => {
    const names = ENV_SCHEMA.flatMap(sentAs);

    assert.deepStrictEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
  });

  test('a key of the schema with one name is sent to GitHub under it', () => {
    const others = ENV_SCHEMA.filter(({ name, deliverAs }) => name && !deliverAs)
      .flatMap((entry) => sentAs(entry).filter((sent) => sent !== entry.name).map((sent) => `${entry.name}: ${sent}`));

    assert.deepStrictEqual(others, []);
  });

  test('a workflow-owned key is PUBLISHED and never re-rendered, so the workflow holds no duplicate mapping key', () => {
    // CLOUDFLARE_TOKEN is both halves at once: the publish lane pushes the repo
    // secret so the purge step's `if: env.CLOUDFLARE_TOKEN != ''` can be true,
    // and the template's own env: block already declares it. A generated line
    // for it would repeat a YAML mapping key and GitHub would refuse the file.
    assert.ok(publishSecretKeys('web').includes('CLOUDFLARE_TOKEN'), 'the purge gate needs the repo secret to exist');

    const block = renderSecretsBlock('web');
    for (const key of WORKFLOW_OWNED_KEYS) {
      assert.ok(!block.includes(`${key}:`), `${key} is the template's own — a second mapping key invalidates the workflow`);
    }
  });

  // the backend deploy runs on a RUNNER now, and a runner has no `.env`.
  // So the workflow carries every key delivered to backend and WRITES the target
  // .env from them, which makes the `env` deliveries part of its set.
  test('backend: the runner carries the env deliveries too, because the workflow writes the .env', () => {
    const keys = workflowSecretKeys('backend', { schema: FIXTURE });

    assert.deepStrictEqual(keys, ['BACKEND_ONLY', 'BACKEND_RUNNER'], 'an `env` key rides the runner so the workflow can write it, beside the runner-only `ci` keys');
    assert.deepStrictEqual(bakeKeys('backend', { schema: FIXTURE }), [], 'nothing bakes into a functions upload');

    // The other three targets are untouched: their artifacts carry no .env, so
    // an `env` delivery there would be a key nothing reads.
    assert.deepStrictEqual(workflowSecretKeys('web', { schema: FIXTURE }), ['GH_TOKEN', 'STREAM_SECRET_WEB', 'WEB_CI']);
    assert.deepStrictEqual(workflowSecretKeys('extension', { schema: FIXTURE }), ['BAKED']);
  });

  test('renderEnvFileKeys(): the KEY LIST the backend workflow writes its .env from, as JSON', () => {
    // The workflow's writer is a node one-liner that reads these names out of the
    // runner env and writes the file through serializeEnv, the same serializer
    // every other .env writeback rides: the shell never sees a value, so a value
    // carrying a quote, a backslash or a newline cannot corrupt the file.
    assert.strictEqual(renderEnvFileKeys('backend', { schema: FIXTURE }), '["BACKEND_ONLY"]');
    assert.deepStrictEqual(JSON.parse(renderEnvFileKeys('backend', { schema: FIXTURE })), envFileKeys('backend', { schema: FIXTURE }));

    // The key set is the SCHEMA's `env` deliveries. A `ci` key rides the runner
    // env (the deploy credential, the license key the deploy checks with) and is
    // never a line in the .env the artifact ships with.
    assert.deepStrictEqual(envFileKeys('backend', { schema: FIXTURE }), ['BACKEND_ONLY']);
    assert.deepStrictEqual(envFileKeys('web', { schema: FIXTURE }), [], 'no other target ships a .env');

    // A target that delivers nothing still renders valid JSON, so the one-liner
    // parses and writes an empty file rather than dying on a bare token.
    assert.strictEqual(renderEnvFileKeys('desktop', { schema: FIXTURE }), '[]');
  });

  test('artifactEnvValues(): the composed values minus every runner-only key', () => {
    // The composer (env.js) resolves a value for everything the schema delivers
    // to a target, because the secrets publisher needs `ci` values to publish.
    // The ARTIFACT's own .env is the narrower set: what the deployed code reads.
    const composed = { BACKEND_ONLY: 'kept', BACKEND_RUNNER: 'runner-only', DYNAMIC_THING: 'pattern-family' };

    assert.deepStrictEqual(artifactEnvValues('backend', composed, { schema: FIXTURE }), {
      BACKEND_ONLY: 'kept',
      DYNAMIC_THING: 'pattern-family',
    });

    assert.deepStrictEqual(composed.BACKEND_RUNNER, 'runner-only', 'it filters, it never mutates the composed map');
    assert.deepStrictEqual(artifactEnvValues('web', composed, { schema: FIXTURE }), composed, 'a target with no `ci` claim on these keys keeps them all');

    // Composed values hold a renamed key under its short name, so that is the name it is stripped by
    assert.deepStrictEqual(artifactEnvValues('web', { STREAM_SECRET: 'runner-only', OWN_KEY: 'kept' }, { schema: FIXTURE }), { OWN_KEY: 'kept' });
  });

  test('backend: the real inventory the workflow injects and writes', () => {
    const keys = workflowSecretKeys('backend');

    assert.ok(keys.includes('OMEGA_ADMIN_KEY'), 'the runtime keys ride the runner so the .env can be written');
    assert.ok(keys.includes('STRIPE_SECRET_KEY'));
    assert.ok(keys.includes('OMEGA_SERVICE_ACCOUNT_JSON'), 'the deploy credential the runner authenticates with');
    assert.ok(!keys.includes('CLOUDFLARE_TOKEN'), 'the token clears the website\'s cache, so only the website\'s run holds it');
    assert.deepStrictEqual(bakeKeys('backend'), []);

    // The .env the workflow writes carries the RUNTIME half only
    const envKeys = envFileKeys('backend');
    assert.ok(envKeys.includes('OMEGA_ADMIN_KEY'));
    assert.ok(!envKeys.includes('OMEGA_SERVICE_ACCOUNT_JSON'), 'the service account is a FILE, not a runtime env line');
    assert.ok(JSON.parse(renderEnvFileKeys('backend')).includes('OMEGA_ADMIN_KEY'));
  });

  test('the edge key goes to the backend\'s run and into the .env that run writes, and to no other target', () => {
    const values = { OMEGA_EDGE_KEY: 'made-up' };
    const targets = ['web', 'backend', 'desktop', 'extension'];
    const holding = (keysOf) => targets.filter((target) => keysOf(target, { values }).includes('OMEGA_EDGE_KEY'));

    assert.deepStrictEqual(holding(publishSecretKeys), ['backend'], 'the secrets a deploy sends to GitHub');
    assert.deepStrictEqual(holding(workflowSecretKeys), ['backend'], 'what the run holds');
    assert.deepStrictEqual(holding(envFileKeys), ['backend'], 'the .env the workflow writes');
    assert.deepStrictEqual(artifactEnvValues('backend', values), values, 'the .env the upload carries');
  });

  test('desktop: the signing + publishing set the build workflow injects', () => {
    const keys = workflowSecretKeys('desktop');

    // The static `${{ secrets.* }}` list in packages/desktop's build.yml, plus
    // the GA secret its webpack bake needs (the workflow never injected it)
    assert.deepStrictEqual(keys, [
      'APPLE_API_ISSUER',
      'APPLE_API_KEY',
      'APPLE_API_KEY_ID',
      'APPLE_TEAM_ID',
      'AZURE_CLIENT_ID',
      'AZURE_CLIENT_SECRET',
      'AZURE_TENANT_ID',
      'AZURE_TRUSTED_SIGNING_ENDPOINT',
      'CSC_INSTALLER_KEY_PASSWORD',
      'CSC_INSTALLER_LINK',
      'CSC_KEY_PASSWORD',
      'CSC_LINK',
      'DIGICERT_API_KEY',
      'DIGICERT_KEYPAIR_ALIAS',
      'GH_TOKEN',
      'GOOGLE_ANALYTICS_SECRET_DESKTOP',
      'OMEGA_LICENSE_KEY',
      'SIGNTOOL_PATH',
      'SNAPCRAFT_STORE_CREDENTIALS',
      'SSLCOM_CREDENTIAL_ID',
      'SSLCOM_PASSWORD',
      'SSLCOM_USERNAME',
      'WIN_CSC_KEY_PASSWORD',
      'WIN_EV_TOKEN_PATH',
      'WIN_TIMESTAMP_URL',
    ]);

    assert.deepStrictEqual(bakeKeys('desktop'), ['GOOGLE_ANALYTICS_SECRET'], 'a packaged app ships no .env');
  });

  test('extension: the three stores plus the baked Measurement Protocol secret', () => {
    // The store CREDENTIALS ride the runner env; the three listing IDS do not.
    // An item id is public by design (it is in the listing URL), so it
    // lives in config at targets.<name>.listings.<browser>.id and reaches a
    // dispatched run the way every other config value does: on the snapshot.
    assert.deepStrictEqual(workflowSecretKeys('extension'), [
      'CHROME_CLIENT_ID',
      'CHROME_CLIENT_SECRET',
      'CHROME_REFRESH_TOKEN',
      'EDGE_API_KEY',
      'EDGE_CLIENT_ID',
      'FIREFOX_API_KEY',
      'FIREFOX_API_SECRET',
      'GH_TOKEN',
      'GOOGLE_ANALYTICS_SECRET_EXTENSION',
      'OMEGA_LICENSE_KEY',
    ]);

    const block = renderSecretsBlock('extension');
    for (const id of ['CHROME_EXTENSION_ID', 'FIREFOX_EXTENSION_ID', 'EDGE_PRODUCT_ID']) {
      assert.ok(!block.includes(id), `${id} is a config value now, never a repo secret`);
    }

    // The extension is a declared GH_TOKEN consumer: its publish uploads
    // the built zips to `<brand.id>-releases`, a repo the run does not own, so
    // the extension's OWN push-secrets step has to deliver the brand token
    // instead of the lane depending on a sibling target having pushed it first.
    assert.ok(publishSecretKeys('extension').includes('GH_TOKEN'), 'the extension pushes the brand token as its own repo secret');

    assert.deepStrictEqual(bakeKeys('extension'), ['GOOGLE_ANALYTICS_SECRET'], 'build.json carries it into the packaged zip');
  });

  test('the license key rides the runner env and NEVER an artifact', () => {
    // The check runs where the build runs, so the three CI-built targets get it
    // injected — but a baked license key is a license key anyone who unpacks the
    // app can copy, so it appears in no bake list anywhere.
    for (const target of ['web', 'backend', 'desktop', 'extension']) {
      assert.ok(!bakeKeys(target).includes('OMEGA_LICENSE_KEY'), `${target} must never bake the license key`);
    }

    // All FOUR now: the backend's deploy runs on a runner too, and the
    // check runs inside `omega deploy --direct` there, so a keyless verdict would
    // be stamped into every CI-deployed backend without this delivery.
    for (const target of ['web', 'backend', 'desktop', 'extension']) {
      assert.ok(workflowSecretKeys(target).includes('OMEGA_LICENSE_KEY'), `${target} deploys on a runner, so the check needs it there`);
      assert.ok(publishSecretKeys(target).includes('OMEGA_LICENSE_KEY'), `${target}'s repo secret must exist for the workflow to read`);
    }

    // `ci`, never `env`: the runner env carries it for the verdict, and neither
    // .env-writing lane of the backend ever sees it, so the key can never land in
    // the .env the functions artifact ships with.
    assert.ok(!envFileKeys('backend').includes('OMEGA_LICENSE_KEY'), 'the workflow writes no line for it');
    assert.deepStrictEqual(artifactEnvValues('backend', { OMEGA_LICENSE_KEY: 'omg_live_key', OMEGA_ADMIN_KEY: 'admin' }), { OMEGA_ADMIN_KEY: 'admin' }, 'and the stage strips it out of the composed values');
  });

  test('backend: the composed set adds the CONNECTIONS family and the consumer\'s own key', () => {
    const keys = workflowSecretKeys('backend', { values: COMPOSED });

    assert.ok(keys.includes('CONNECTIONS_GITHUB_CLIENT_ID'), 'a match-family member travels under its own name');
    assert.ok(keys.includes('CONNECTIONS_GITHUB_CLIENT_SECRET'));
    assert.ok(keys.includes('ACME_WEBHOOK_KEY'), 'a key the schema does not know is the consumer\'s own and still reaches CI');
    assert.ok(!keys.includes('OMEGA_FONTAWESOME_ROOT'), 'a machine-local value never leaves the machine');

    const block = renderSecretsBlock('backend', { indent: '  ', values: COMPOSED });
    assert.ok(block.includes('CONNECTIONS_GITHUB_CLIENT_ID: ${{ secrets.CONNECTIONS_GITHUB_CLIENT_ID }}'));
    assert.ok(block.includes('CONNECTIONS_GITHUB_CLIENT_SECRET: ${{ secrets.CONNECTIONS_GITHUB_CLIENT_SECRET }}'));
    assert.ok(block.includes('ACME_WEBHOOK_KEY: ${{ secrets.ACME_WEBHOOK_KEY }}'));
    assert.ok(!block.includes('OMEGA_FONTAWESOME_ROOT'));

    // The two halves read ONE set: what the workflow injects is what its .env
    // writer names, so a deployed backend can never miss a key CI was handed.
    const envKeys = envFileKeys('backend', { values: COMPOSED });
    assert.ok(envKeys.includes('CONNECTIONS_GITHUB_CLIENT_ID'));
    assert.ok(envKeys.includes('CONNECTIONS_GITHUB_CLIENT_SECRET'));
    assert.ok(envKeys.includes('ACME_WEBHOOK_KEY'), 'backend delivers a custom key in its FILE mode');
    assert.ok(!envKeys.includes('OMEGA_FONTAWESOME_ROOT'));
    assert.deepStrictEqual(JSON.parse(renderEnvFileKeys('backend', { values: COMPOSED })), envKeys);
  });

  test('web: a custom key rides the runner env; a local-only and another target\'s family do not', () => {
    const keys = workflowSecretKeys('web', { values: COMPOSED });

    assert.ok(keys.includes('ACME_WEBHOOK_KEY'), 'every target carries the consumer\'s own key');
    assert.ok(!keys.includes('OPENAI_API_KEY'), 'an `env` delivery on web is the laptop\'s composed .env, never a runner');
    assert.ok(!keys.includes('CONNECTIONS_GITHUB_CLIENT_ID'), 'the OAuth family is delivered to backend only');
    assert.ok(!keys.includes('OMEGA_FONTAWESOME_ROOT'));

    const block = renderSecretsBlock('web', { values: COMPOSED });
    assert.ok(block.includes('ACME_WEBHOOK_KEY: ${{ secrets.ACME_WEBHOOK_KEY }}'));
    for (const absent of ['OPENAI_API_KEY', 'CONNECTIONS_GITHUB_CLIENT_ID', 'CONNECTIONS_GITHUB_CLIENT_SECRET', 'OMEGA_FONTAWESOME_ROOT']) {
      assert.ok(!block.includes(absent), `${absent} is not delivered to web`);
    }

    // A site build and a packaged app ship no .env, so a custom key there is a
    // runner value and no writer names it. (web's `env` deliveries are the
    // LAPTOP's composed .env: nothing renders them anywhere.)
    assert.ok(!envFileKeys('web', { values: COMPOSED }).includes('ACME_WEBHOOK_KEY'), 'no file mode on web, so no file line');
    assert.deepStrictEqual(envFileKeys('desktop', { values: COMPOSED }), []);
  });

  test('a key only `omega manage` reads is sent to no target and is in no `.env` of the backend, whichever level holds it; a key of the brand\'s own is in all of them', () => {
    const { brandRoot, env } = stageOwnerKeys();
    const watched = [...Object.keys(OWNER_KEYS), 'ACME_WEBHOOK_KEY'];
    const seen = (keys) => watched.filter((key) => keys.includes(key));

    for (const target of ['web', 'backend', 'desktop', 'extension']) {
      const { values } = composeTargetEnv({ targetDir: path.join(brandRoot, 'targets', target), target, environment: 'production', env });
      assert.deepStrictEqual(seen(publishSecretKeys(target, { values })), ['ACME_WEBHOOK_KEY'], target);

      if (target !== 'backend') continue;
      assert.deepStrictEqual(seen(envFileKeys(target, { values })), ['ACME_WEBHOOK_KEY'], 'the .env the workflow writes');
      assert.deepStrictEqual(seen(Object.keys(artifactEnvValues(target, values))), ['ACME_WEBHOOK_KEY'], 'the .env the upload carries');
    }
  });

  // A push key sends to every app of the team, and anyone can unpack an app or read a page
  test('a push key typed in the brand\'s .env goes to the backend alone, and the id beside it to no target', () => {
    const typed = Object.fromEntries(['SANDBOX', 'PRODUCTION'].flatMap((environment) => [
      [`APPLE_PUSH_KEY_ID_${environment}`, 'ABC123DEFG'], [`APPLE_PUSH_KEY_${environment}`, 'packed-key'],
    ]));
    const brandRoot = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme' }, targets: { web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } } }`,
      '.env': Object.entries(typed).map(([key, value]) => `${key}="${value}"\n`).join(''),
    }, 'omega-config-push-keys-');
    const { env } = ownHome({ home: path.join(brandRoot, 'home') }, Object.fromEntries(Object.keys(typed).map((key) => [key, undefined])));
    const given = (keys) => keys.filter((key) => key.startsWith('APPLE_PUSH_')).sort();

    for (const [target, expected] of Object.entries({ web: [], desktop: [], extension: [], backend: ['APPLE_PUSH_KEY_PRODUCTION', 'APPLE_PUSH_KEY_SANDBOX'] })) {
      const { values } = composeTargetEnv({ targetDir: path.join(brandRoot, 'targets', target), target, environment: 'production', env });

      assert.deepStrictEqual(given(Object.keys(values)), expected, `what a build of ${target} is given`);
      assert.deepStrictEqual(given(publishSecretKeys(target, { values })), expected, `what a deploy of ${target} sends`);
    }
  });

  test('`omega manage` still reads those keys, the company\'s and the brand\'s alike', () => {
    const { brandRoot, env } = stageOwnerKeys();

    loadEnv(brandRoot, { environment: 'production', env });

    assert.deepStrictEqual(Object.fromEntries(Object.keys(OWNER_KEYS).map((key) => [key, env[key]])), OWNER_KEYS);
  });

  test('the composed half never widens the schema half: no values, no additions', () => {
    assert.deepStrictEqual(workflowSecretKeys('backend', { values: {} }), workflowSecretKeys('backend'));
    assert.deepStrictEqual(renderSecretsBlock('desktop', { indent: '  ', values: {} }), renderSecretsBlock('desktop', { indent: '  ' }));
    assert.deepStrictEqual(publishSecretKeys('web', { values: COMPOSED }), workflowSecretKeys('web', { values: COMPOSED }));

    // A workflow declares these itself, so a consumer key of the same name is
    // never a second mapping line and never a repo secret of its own.
    const owned = workflowSecretKeys('web', { values: { NODE_ENV: 'x', GITHUB_TOKEN: 'x', ACME_WEBHOOK_KEY: 'x' } });
    assert.ok(!owned.includes('NODE_ENV'), 'a workflow-owned name is the template\'s, whoever typed it');
    assert.ok(!owned.includes('GITHUB_TOKEN'), 'GitHub refuses a GITHUB_-prefixed secret: publishing one would fail the precheck');
    assert.ok(owned.includes('ACME_WEBHOOK_KEY'));
  });

  test('a composed custom key GitHub could never hold as a secret fails by name', () => {
    // dotenv reads `[\w.-]+` as a key, so a `.env` can carry a name GitHub's
    // secret API refuses. Naming it here beats a gh call failing three layers on.
    for (const key of ['ACME.WEBHOOK', 'ACME-KEY']) {
      assert.throws(() => workflowSecretKeys('web', { values: { [key]: 'x' } }), (e) => e.message.includes(key) && /\[A-Za-z_\]\[A-Za-z0-9_\]\*/.test(e.message), `${key} was composed into the delivered set`);
    }
  });

  test('deliveredKeys(): the ONE primitive both halves read, fixture schema', () => {
    const values = { DYNAMIC_THING: 'x', CUSTOM_THING: 'x', MACHINE_PATH: 'x' };

    // backend: `env` is its file mode, so a custom key lands in both halves
    assert.deepStrictEqual(deliveredKeys('backend', ['env', 'ci', 'bake'], { schema: FIXTURE, values }), [
      'BACKEND_ONLY', 'BACKEND_RUNNER', 'CUSTOM_THING', 'DYNAMIC_THING',
    ]);
    assert.deepStrictEqual(deliveredKeys('backend', ['env'], { schema: FIXTURE, values }), [
      'BACKEND_ONLY', 'CUSTOM_THING', 'DYNAMIC_THING',
    ]);

    // web: no file mode, so the custom key is a runner value only
    assert.deepStrictEqual(deliveredKeys('web', ['ci', 'bake'], { schema: FIXTURE, values }), [
      'CUSTOM_THING', 'GH_TOKEN', 'STREAM_SECRET_WEB', 'WEB_CI',
    ]);
    assert.deepStrictEqual(deliveredKeys('web', ['env'], { schema: FIXTURE, values }), []);

    // A family member the schema delivers elsewhere stays there
    assert.deepStrictEqual(deliveredKeys('web', ['ci', 'bake'], { schema: FIXTURE, values: { DYNAMIC_THING: 'x' } }), [
      'GH_TOKEN', 'STREAM_SECRET_WEB', 'WEB_CI',
    ]);
  });
});
