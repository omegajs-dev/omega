/**
 * Which secrets of a brand's repo a deploy and `omega manage` delete: the ones omega sends for no
 * target, and only where the files on this computer are plainly the brand's whole set. A deleted
 * key cannot be asked back, so anything else keeps every key and says why, with the keys at stake.
 *
 * findStaleSecrets() answers what may go. Why nothing may is read off the last step of a deploy's
 * check, which prints it. Each brand is a real one on disk, over a stand-in `gh`.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, PASTED_SECRETS, shownPieces } = require('@omega.js/devkit/test');
const { NO_REGISTRY } = require('@omega.js/devkit/test/loopback-registry');
const { NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');

const { runDeployPrecheck } = require('../../../../src/deploy-precheck.js');
const { findStaleSecrets } = require('../../../../src/stale-secrets.js');
const { keyedBrand, SOURCE, MADE_KEYS, LIVE_PROJECT } = require('../../../lib/_keyed-brand.js');

// A key that no `.env` holds: where nothing keeps the question from its answer, it goes
const OLD = 'OLD_KEY';
const KEPT = { MY_KEY: 'made-up-own' };
const OF_A_COMPANY = "company: { id: 'acme-co' },";

/** What a brand's folder answers, all three parts of it, `reason` undefined when it gives none. */
async function answerOf({ env }, dir) {
  const { repo, stale, reason } = await findStaleSecrets({ dir, env });
  return { repo, stale, reason };
}

/** The whole answer when all of it could be worked out: these are stale. */
const found = (stale) => ({ repo: SOURCE, stale, reason: undefined });

/** The last step of a deploy's check alone, in a folder of the brand, its website by default: each line it says, and each key it deletes. */
async function lastStep(brand, { dir = brand.dirOf('web'), vars = {} } = {}) {
  const said = [];
  const say = (line) => said.push(line);
  const { ran } = await runDeployPrecheck({
    projectDir: dir, framework: '@omega.js/web', options: {}, steps: [], logger: { log: say, warn: say, error: say }, env: { ...brand.env, ...NO_REGISTRY, ...vars },
  });
  assert.ok(ran.includes('stale-secrets'), said.join('\n'));

  const DELETE = 'secret delete ';
  return { said, deleted: brand.gh().filter((call) => call.startsWith(DELETE)).map((call) => call.slice(DELETE.length).split(' ')[0]) };
}

/** Check that every key stays, for which one line says why: it is about `about`, and names each key `atStake`. Answers the line. */
async function keepsAll(brand, { about, atStake = [OLD], ...asked }) {
  const { said, deleted } = await lastStep(brand, asked);

  assert.deepStrictEqual(deleted, [], said.join('\n'));
  assert.strictEqual(said.length, 1, said.join('\n'));
  assert.match(said[0], about);
  assert.deepStrictEqual(atStake.filter((name) => !said[0].includes(name)), [], said[0]);
  return said[0];
}

describe('stale-secrets', { skip: NO_RECORDED_TOOLS }, () => {
  test('from the folder of any target, the key no .env holds is stale, and every target\'s own stay', async () => {
    const keys = { ...MADE_KEYS, ...KEPT, CLOUDFLARE_TOKEN: 'for-the-website', STRIPE_SECRET_KEY: 'for-the-backend' };
    const brand = keyedBrand({ web: 'web', backend: 'backend' }, { keys, held: [OLD, ...Object.keys(keys)] });

    assert.deepStrictEqual(await answerOf(brand, brand.dirOf('web')), found([OLD]));
    assert.deepStrictEqual(await answerOf(brand, brand.dirOf('backend')), found([OLD]));
  });

  test('a key with no value, one that `omega manage` alone reads and one of a custom target\'s own .env are stale', async () => {
    const brand = keyedBrand({ web: 'web', lab: 'custom' }, {
      keys: { ...KEPT, EMPTY_KEY: '', MRLOGO_API_KEY: 'manage-alone' },
      files: { 'targets/lab/.env': 'LAB_KEY="of-the-lab"\n' },
      held: ['EMPTY_KEY', 'LAB_KEY', 'MRLOGO_API_KEY', 'MY_KEY'],
    });

    assert.deepStrictEqual(await answerOf(brand, brand.dirOf('web')), found(['EMPTY_KEY', 'LAB_KEY', 'MRLOGO_API_KEY']));
  });

  test('a key written in small letters stays, though GitHub holds its name in capitals', async () => {
    const brand = keyedBrand({ web: 'web' }, { keys: { my_key: 'kept' }, held: ['MY_KEY', OLD] });

    assert.deepStrictEqual(await answerOf(brand, brand.dirOf('web')), found([OLD]));
  });

  test('a key of the company\'s .env, of .env.production and of another target\'s own .env stays', async () => {
    const brand = keyedBrand({ web: 'web', extension: 'extension' }, {
      lines: OF_A_COMPANY,
      keys: { BRAND_KEY: 'of-the-brand' },
      company: { '.env': 'COMPANY_KEY="of-the-company"\n' },
      files: { '.env.production': 'LIVE_KEY="of-the-live-one"\n', 'targets/extension/.env': 'EXTENSION_KEY="of-the-extension"\n' },
      held: ['BRAND_KEY', 'COMPANY_KEY', 'EXTENSION_KEY', 'LIVE_KEY', OLD],
    });

    assert.deepStrictEqual(await answerOf(brand, brand.dirOf('web')), found([OLD]));
  });

  test('a framework used alone keeps its own keys, and an old one is stale', async () => {
    const alone = keyedBrand({ web: 'web' }, { keys: KEPT, held: ['MY_KEY', OLD], alone: true });

    assert.deepStrictEqual(await answerOf(alone, alone.root), found([OLD]));
  });

  test('the key of the Google project stays as long as the brand has a backend, its file here or not, and is stale with none', async () => {
    const held = ['OMEGA_SERVICE_ACCOUNT_JSON', OLD];
    const withBackend = keyedBrand({ web: 'web', backend: 'backend' }, { keys: { ...MADE_KEYS, ...KEPT }, held });
    const without = keyedBrand({ web: 'web' }, { keys: KEPT, held });

    assert.deepStrictEqual(await answerOf(withBackend, withBackend.dirOf('web')), found([OLD]));
    assert.deepStrictEqual(await answerOf(without, without.dirOf('web')), found(held));
  });

  // ─── Files that are no whole set ─────────────────────────────────────────────

  // Each key of the schema that omega writes by itself, one with a name of its own per account included
  const WRITTEN_KEYS = {
    ...MADE_KEYS, ACCOUNT_PASSWORD_SEED: 'made-up', CSC_KEY_PASSWORD: 'made-up', GOOGLE_ANALYTICS_SECRET_BACKEND: 'made-up', GOOGLE_ANALYTICS_SECRET_WEB: 'made-up',
    OMEGA_ACCOUNT_PASSWORD__SUPPORT_MY_BRAND_TEST: 'made-up', OMEGA_EDGE_KEY: 'made-up', VAPID_PRIVATE_KEY: 'made-up',
  };
  for (const [what, about, options] of [
    ['has no .env', /\.env/, { keys: null }],
    // A folder of that name is there and gives no text, on every system and for every user
    ['has an .env that cannot be read', /\.env|targets\/(web|backend)/, { keys: null, files: { '.env/note.txt': '' } }],
    ['has an empty .env', /\.env/, { keys: {} }],
    ['has an .env with the four keys the workspace step makes', /\.env/, { keys: MADE_KEYS }],
    ['has an .env with every key omega writes by itself and no other', /\.env/, { keys: WRITTEN_KEYS }],
    ['has omega\'s own keys alone, as a fresh copy, beside a full .env of its company', /\.env/, { keys: MADE_KEYS, lines: OF_A_COMPANY, company: { '.env': 'COMPANY_KEY="shared"\n' } }],
    ['is of a company that is not on this computer', /acme-co/, { keys: KEPT, lines: OF_A_COMPANY }],
    ['is of a company with no .env', /acme-co/, { keys: KEPT, lines: OF_A_COMPANY, company: {} }],
    ['is of a company whose .env is blank', /acme-co/, { keys: KEPT, lines: OF_A_COMPANY, company: { '.env': '' } }],
    ['is of a company whose .env holds the one key omega wrote there', /acme-co/, { keys: KEPT, lines: OF_A_COMPANY, company: { '.env': 'CSC_KEY_PASSWORD="made-up"\n' } }],
  ]) {
    test(`a brand that ${what} loses nothing, and one line names the reason and the key at stake`, async () => {
      await keepsAll(keyedBrand({ web: 'web', backend: 'backend' }, { ...options, held: [OLD] }), { about });
    });
  }

  for (const [what, options] of [
    ['a company whose .env is blank, and GitHub holds what is sent alone', { keys: { ...MADE_KEYS, ...KEPT }, held: [...Object.keys(MADE_KEYS), 'MY_KEY'], lines: OF_A_COMPANY, company: { '.env': '' } }],
    ['a company with no .env, and GitHub holds what is sent alone', { keys: { ...MADE_KEYS, ...KEPT }, held: [...Object.keys(MADE_KEYS), 'MY_KEY'], lines: OF_A_COMPANY, company: {} }],
    ['no .env, and GitHub holds no key', { keys: null }],
  ]) {
    test(`a brand with ${what}, has nothing at stake and hears nothing`, async () => {
      assert.deepStrictEqual(await lastStep(keyedBrand({ web: 'web', backend: 'backend' }, options)), { said: [], deleted: [] });
    });
  }

  test('a target\'s .env that is a link to nothing keeps every key: the reason names the target', async () => {
    const brand = keyedBrand({ web: 'web', extension: 'extension' }, { keys: KEPT, held: ['MY_KEY', OLD] });
    fs.symlinkSync(path.join(brand.root, 'not-here'), path.join(brand.dirOf('extension'), '.env'));

    await keepsAll(brand, { about: /targets\/extension/ });
  });

  // ─── A key that something of the brand still needs ───────────────────────────

  const WEBSITE = { web: 'web' };
  const WITH_BACKEND = { web: 'web', backend: 'backend' };
  const WITH_DESKTOP = { web: 'web', desktop: 'desktop' };
  const BACKEND_KEYS = { ...MADE_KEYS, ...KEPT };
  const { OMEGA_ADMIN_KEY, ...BUT_THE_ADMIN_KEY } = BACKEND_KEYS;
  // The whole `.env` can come along to a computer without the two files
  const APPLE_LINES = { ...KEPT, APPLE_API_ISSUER: 'made-up', APPLE_API_KEY_ID: 'KEYID00001', APPLE_TEAM_ID: 'TEAMTEST12' };
  const APPLE_KEYS = { ...APPLE_LINES, CSC_KEY_PASSWORD: 'made-up' };
  const STRIPE_ON = "payment: { providers: { stripe: { publishableKey: 'pk_test_made-up' } } },";
  /** The two keys of a connection, by the name its env family has for it. */
  const pairOf = (name) => [`CONNECTIONS_${name}_CLIENT_ID`, `CONNECTIONS_${name}_CLIENT_SECRET`];
  for (const [what, targets, keys, lacks, lines, files] of [
    ['the key of a payment provider that is on', WITH_BACKEND, BACKEND_KEYS, ['STRIPE_SECRET_KEY'], STRIPE_ON],
    ['the backend\'s key, typed into the website\'s own .env alone', WITH_BACKEND, BACKEND_KEYS, ['STRIPE_SECRET_KEY'], STRIPE_ON, { 'targets/web/.env': 'STRIPE_SECRET_KEY="made-up"\n' }],
    ['the keys that another target requires', WITH_DESKTOP, KEPT, ['SNAPCRAFT_STORE_CREDENTIALS', 'WIN_CSC_KEY_PASSWORD', 'WIN_EV_TOKEN_PATH']],
    ['the signing keys whose files are not here, with no certificates in the config', WITH_DESKTOP, APPLE_KEYS, ['APPLE_API_KEY', 'CSC_LINK']],
    ['a push key whose file is not here', WITH_BACKEND, BACKEND_KEYS, ['APPLE_PUSH_KEY_SANDBOX']],
    ['the OpenAI key that Anthropic\'s calls for, though `omega manage` asks for neither', WITH_BACKEND, { ...BACKEND_KEYS, ANTHROPIC_API_KEY: 'made-up' }, ['OPENAI_API_KEY'], 'ai: { enabled: false },'],
    ['a key the backend requires and no service asks for', WITH_BACKEND, BUT_THE_ADMIN_KEY, ['OMEGA_ADMIN_KEY']],
    ['the two that omega\'s own deploy reads, for a website alone', WEBSITE, KEPT, ['GH_TOKEN', 'OMEGA_LICENSE_KEY']],
    ['the pair of a packaged connection that is on', WITH_BACKEND, BACKEND_KEYS, pairOf('DISCORD'), 'connections: { discord: { enabled: true } },'],
    ['the pair of a connection of the brand\'s own, which is on with no word', WITH_BACKEND, BACKEND_KEYS, pairOf('MY_TOOL'), "connections: { 'my-tool': { name: 'My Tool' } },"],
    ['the certificate and the password that opens it, with no certificates in the config', WITH_DESKTOP, APPLE_LINES, ['CSC_LINK', 'CSC_KEY_PASSWORD']],
    ['the key of the emails, with nothing said of marketing', WITH_BACKEND, BACKEND_KEYS, ['SENDGRID_API_KEY']],
    ['the password of a certificate that this computer sends', WITH_DESKTOP, { ...KEPT, CSC_INSTALLER_LINK: 'installer.p12' }, ['CSC_INSTALLER_KEY_PASSWORD'], undefined, { 'installer.p12': 'made-up' }],
  ]) {
    test(`what the brand still needs and this computer lacks stays at GitHub, named with the command that deletes it, and an old key beside it goes: ${what}`, async () => {
      const { said, deleted } = await lastStep(keyedBrand(targets, { keys, lines, files, held: [...Object.keys(keys), ...lacks, OLD] }));

      assert.deepStrictEqual(deleted, [OLD], said.join('\n'));
      assert.deepStrictEqual(lacks.filter((name) => !said.some((line) => line.includes(`gh secret delete ${name} --repo ${SOURCE}`))), [], said.join('\n'));
      assert.deepStrictEqual(said.filter((line) => line.startsWith('Kept') && line.includes('omega manage')), [], 'that command makes a new value for a key of omega\'s own, over the one GitHub holds');
    });
  }

  const SENTRY_ON = "monitoring: { providers: { sentry: { dsn: 'https://made-up@o1.ingest.sentry.io/1' } } },";
  for (const [what, targets, keys, goes, lines, stays = []] of [
    ['the key of a payment provider that is off', WITH_BACKEND, BACKEND_KEYS, ['STRIPE_SECRET_KEY'], 'payment: { providers: { stripe: false } },'],
    ['the keys of the payment providers a brand that names PayPal does not name', WITH_BACKEND, BACKEND_KEYS, ['STRIPE_SECRET_KEY', 'CHARGEBEE_API_KEY'], "payment: { providers: { paypal: { clientId: 'made-up' } } },", ['PAYPAL_CLIENT_SECRET']],
    ['two keys that `omega manage` alone reads, though the config names what they are for', WITH_BACKEND, BACKEND_KEYS, ['GOOGLE_CLIENT_SECRET', 'SENTRY_AUTH_TOKEN'], `${LIVE_PROJECT} ${SENTRY_ON}`],
    ['a key of the backend, for a website alone', WEBSITE, KEPT, ['OPENAI_API_KEY']],
    ['the pair of a packaged connection nobody turned on', WITH_BACKEND, BACKEND_KEYS, pairOf('GOOGLE'), 'connections: { discord: { enabled: true } },', pairOf('DISCORD')],
  ]) {
    test(`what nothing of the brand needs any more goes like any other old key: ${what}`, async () => {
      const { said, deleted } = await lastStep(keyedBrand(targets, { keys, lines, held: [...Object.keys(keys), ...goes, ...stays, OLD] }));

      assert.deepStrictEqual(deleted, [...goes, OLD], said.join('\n'));
    });
  }

  // ─── A config that is no list ────────────────────────────────────────────────

  for (const [what, about, options] of [
    ['a target\'s own config file has a key omega does not know', /targets\/extension/, { files: { 'targets/extension/config/omega.json5': "{ listing: { chrome: { id: 'made-up' } } }" } }],
    ['the brand\'s config has a key omega does not know', /certificate|omega\.json5/, { lines: 'certificate: { providers: { apple: {} } },' }],
    ['a target\'s own config file does not load', /targets\/extension/, { files: { 'targets/extension/config/omega.json5': '{ listings: ' } }],
    ['a folder under targets/ has a config of its own, and the brand does not name it', /targets\/lab/, { files: { 'targets/lab/config/omega.json5': "{ targets: { lab: { type: 'extension' } } }" } }],
  ]) {
    test(`where ${what}, nothing goes and the reason names it`, async () => {
      await keepsAll(keyedBrand({ web: 'web', extension: 'extension' }, { ...options, keys: KEPT, held: ['MY_KEY', OLD] }), { about });
    });
  }

  test('a deploy in a folder the brand does not name deletes nothing, and the reason names the folder', async () => {
    const brand = keyedBrand({ web: 'web' }, { keys: KEPT, held: ['MY_KEY', OLD], files: { 'targets/extra/package.json': '{}' } });

    await keepsAll(brand, { dir: brand.dirOf('extra'), about: /targets\/extra/ });
  });

  test('a brand with no target that omega sends keys for loses nothing, and is told why', async () => {
    const brand = keyedBrand({ lab: 'custom' }, { keys: KEPT, held: [OLD] });

    await keepsAll(brand, { dir: brand.dirOf('lab'), about: /target/ });
  });

  test('another target with a signing path that names no file keeps every key: the reason names the target, and shows no part of what was typed', async () => {
    for (const pasted of PASTED_SECRETS) {
      const brand = keyedBrand({ web: 'web', desktop: 'desktop' }, { keys: { ...KEPT, CSC_LINK: pasted }, held: [OLD] });

      const line = await keepsAll(brand, { about: /targets\/desktop/ });

      assert.deepStrictEqual(shownPieces(line, pasted), []);
    }
  });

  // ─── The edge key ────────────────────────────────────────────────────────────

  for (const [what, targets, files] of [
    ['whose backend is a server of its own', { web: 'web', api: 'backend' }, { 'targets/api/config/omega.json5': "{ projectType: 'custom' }" }],
    ['with no backend', { web: 'web' }, {}],
  ]) {
    test(`a brand ${what} loses the edge key like any other old one, with no line of its own`, async () => {
      const keys = { ...MADE_KEYS, ...KEPT };
      const brand = keyedBrand(targets, { lines: LIVE_PROJECT, keys, files, held: ['MY_KEY', 'OMEGA_EDGE_KEY'] });

      const { said, deleted } = await lastStep(brand);

      assert.deepStrictEqual(deleted, ['OMEGA_EDGE_KEY']);
      assert.strictEqual(said.length, 1, said.join('\n'));
    });
  }

  // ─── The checkout and GitHub ─────────────────────────────────────────────────

  for (const [what, options, vars] of [
    ['on a CI runner', {}, { CI: 'true' }],
    ['with no repo in its config', { owner: null }],
    ['with no remote at GitHub', { origin: null }],
  ]) {
    test(`a brand ${what} loses nothing without a word, since the send has said so, and GitHub is never asked`, async () => {
      const brand = keyedBrand({ web: 'web' }, { ...options, keys: KEPT, held: [OLD] });

      assert.deepStrictEqual(await lastStep(brand, { vars }), { said: [], deleted: [] });
      assert.deepStrictEqual(brand.gh(), []);
    });
  }

  // A copy, or a folder of a bigger repo: nothing says that it is the brand this repo belongs to
  test('a brand folder with no git of its own loses nothing, and the reason names git', async () => {
    await keepsAll(keyedBrand({ web: 'web' }, { git: false, keys: KEPT, held: ['MY_KEY', OLD] }), { about: /\bgit\b/i, atStake: [] });
  });

  test('a checkout of another repo loses nothing: the reason names both repos, and GitHub is never asked', async () => {
    const brand = keyedBrand({ web: 'web' }, { origin: 'git@github.com:stranger/other.git', keys: KEPT, held: [OLD] });

    const line = await keepsAll(brand, { about: /stranger\/other/, atStake: [] });

    assert.ok(line.includes(SOURCE), line);
    assert.deepStrictEqual(brand.gh(), []);
  });

  test('with no answer from GitHub nothing goes, and the reason holds gh\'s own line', async () => {
    const brand = keyedBrand({ web: 'web' }, { keys: KEPT, answers: { 'secret list': { status: 1, stderr: 'gh: Server Error (HTTP 502)\n' } } });

    await keepsAll(brand, { about: /Server Error \(HTTP 502\)/, atStake: [] });
  });
});
