/**
 * The push keys of a brand's apps: the step that finds one, stops at Apple's page for a new one
 * and keeps it for the whole company, the walk that waits for the person, and the question to
 * Apple whether a key works. Every world is real files on a machine of the case's own; Apple is a
 * server of the case's own, so a key is judged over the wire and never by Apple.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { generateKeyPairSync } = require('node:crypto');
const { stripVTControlCharacters } = require('node:util');
const { basename, dirname, join } = require('node:path');
const jetpack = require('fs-jetpack');
const { describe, test, mkTmp, ownEnv, captureConsole, shownPieces, waitTimedOut, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { envFileValues, loadEnv, serializeEnv } = require('@omega.js/config');
const opener = require('@omega.js/devkit/open');
const { createPushClient } = require('@omega.js/devkit/apns');
const { PUSH_KEY_NAMES, computerPushKeys, unpackPushKey } = require('@omega.js/devkit/push-keys');
const { collectTargetSecrets } = require('@omega.js/devkit/target-secrets');
const { apnsServer, mintPushKey, readPushToken } = require('@omega.js/devkit/test/apns-server');
const connectTrap = require('@omega.js/devkit/test/connect-trap');

const { loadBrand } = require('../../../src/lib/brand.js');
const { validateKey } = require('../../../src/services/certificates/lib/push-key-check.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { makeBrandRoot } = require('../../lib/config-fixture.js');
const { APPLE_CREDENTIAL_NAMES } = require('../../lib/credential-names.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { snapshot } = require('../../lib/tree-snapshot.js');
const { APPLE_KEYS, BRAND_ID, BRAND_NAME, BUNDLE_IDENTIFIER, FUTURE, appleDirOf, stageHome, fakeSecrets, fakeApple, runService, ONLY } = require('../../lib/apple-fixtures.js');

// A question that went to Apple's own address would fail here, never reach it
connectTrap.install();

const KEY_ID = 'ABC123DEFG';
const OTHER_ID = 'OTHERKEY12';
const TEAM_ID = APPLE_KEYS.APPLE_TEAM_ID;
const KEYS_PAGE = 'https://developer.apple.com/account/resources/keys/list';
const NOBODY = '0'.repeat(64);

// companyMachine's company
const COMPANY = { id: 'fixture-co', name: 'Fixture Co' };

// Apple judges the key before the address: with a good key it is only the address that is wrong
const WORKS = { status: 400, reason: 'BadDeviceToken' };
const OTHER_ENVIRONMENT = { status: 403, reason: 'BadEnvironmentKeyIdInToken' };

const PHONE = { bundleId: 'com.fixture.phone', push: ['sandbox'] };
const FROM_DESKTOP = { ...PHONE, pushFrom: ['desktop'] };

// ─── The world ───

// Windows keeps no such mode
const POSIX = process.platform !== 'win32';
const modeOf = (file) => fs.statSync(file).mode & 0o777;

const keyFileOf = (root, keyId = KEY_ID) => join(appleDirOf(root), `AuthKey_${keyId}.p8`);
const idIn = (root, environment = 'sandbox') => envFileValues(jetpack.read(join(root, '.env')) || '')[PUSH_KEY_NAMES[environment].id];
const addLines = (root, values) => jetpack.write(join(root, '.env'), serializeEnv({ ...envFileValues(jetpack.read(join(root, '.env')) || ''), ...values }));

/**
 * A machine of the case's own: a company on it or none, a Downloads folder, and Apple for each
 * environment, `answer(environment, request)` what it says.
 */
async function stageMachine(t, { company = true, answer = () => WORKS } = {}) {
  const { home, downloads } = stageHome();
  const shellKeys = [...APPLE_CREDENTIAL_NAMES, ...Object.values(PUSH_KEY_NAMES).flatMap(({ id, key }) => [id, key])];
  const base = { ...ownEnv(shellKeys), HOME: home, OMEGA_HOME: mkTmp('omega-push-home-') };
  const { env, companyRoot } = company ? companyMachine('{}', { base }) : { env: base, companyRoot: null };
  if (companyRoot) addLines(companyRoot, APPLE_KEYS);

  const apple = {};
  for (const environment of Object.keys(PUSH_KEY_NAMES)) {
    apple[environment] = await apnsServer((request) => answer(environment, request));
    t.after(() => apple[environment].close());
  }

  const machine = {
    t, env, companyRoot, downloads, apple,
    browser: () => {},
    opened: [],
    minted: [],
    said: captureConsole(t, ['log', 'warn', 'error']),
    text: () => stripVTControlCharacters(machine.said.join('\n')),
    lines: (word) => machine.text().split('\n').filter((line) => line.includes(word)),
    asked: () => Object.entries(apple).flatMap(([environment, { requests }]) => requests.map(({ keyId }) => `${environment} ${keyId}`)),
    copyOf: (id) => computerPushKeys(id, { env }),
  };
  t.mock.method(opener, 'openExternal', async (url) => {
    machine.opened.push(url);
    machine.browser();
    return true;
  });

  return machine;
}

/** A brand on the machine with these apps at Apple, of its company when it has one. */
function stageApp({ companyRoot }, apps, { id = BRAND_ID } = {}) {
  const root = makeBrandRoot(JSON.stringify({
    brand: { id, name: BRAND_NAME, url: `https://${id}.test` },
    ...(companyRoot ? { company: { id: COMPANY.id } } : {}),
    targets: { backend: { type: 'backend' }, desktop: { type: 'desktop' } },
    certificates: { providers: { apple: { bundleIdPrefix: 'com.fixture', apps } } },
  }));
  if (!companyRoot) addLines(root, APPLE_KEYS);

  return root;
}

/** A push key's text, one no line may show. */
function mint(machine) {
  const minted = mintPushKey();
  machine.minted.push(minted.key);
  return minted;
}

/** A push key kept in the folder and the `.env` of <root>, a brand's or its company's. */
function hold(machine, root, { environment = 'sandbox', keyId = KEY_ID } = {}) {
  const { key } = mint(machine);
  jetpack.write(keyFileOf(root, keyId), key);
  addLines(root, { [PUSH_KEY_NAMES[environment].id]: keyId });

  return { key, keyId, teamId: TEAM_ID };
}

/** A push key as the browser leaves it, the file's path answered. */
function download(machine, keyId = KEY_ID, text = mint(machine).key) {
  const file = join(machine.downloads, `AuthKey_${keyId}.p8`);
  jetpack.write(file, text);
  return file;
}

/** One line of a key is enough to lose it, so a piece of its text fails the run that said it. */
function assertNoKeyShown(machine) {
  const text = machine.text();
  assert.deepStrictEqual(machine.minted.flatMap((key) => shownPieces(text, key.split('\n').slice(1, -1).join(''))), []);
}

/** One run of the step for a brand, its `.env` files and its config read afresh as `omega manage` reads them. */
async function runPush(machine, root, { dryRun = false, operations = ONLY('push-keys'), client = fakeApple(), serviceData } = {}) {
  const env = { ...machine.env };
  loadEnv(root, { environment: 'production', env });
  const { config, configError, configErrors } = loadBrand(root, { env });
  assert.deepStrictEqual([configError, configErrors], [null, []]);

  const result = await runService(config, {
    root, companyRoot: machine.companyRoot, client, operations, serviceData,
    secrets: fakeSecrets({ keyId: APPLE_KEYS.APPLE_API_KEY_ID }),
    options: { env, dryRun },
    pushOrigins: { sandbox: machine.apple.sandbox.origin, production: machine.apple.production.origin },
  });
  assertNoKeyShown(machine);

  return result;
}

/** The same run with a person at the keyboard: `person` does what they do, with the keys, what the screen shows and whether the run ended. */
async function runAtKeyboard(machine, root, { person = async () => {}, ...options } = {}) {
  const tty = openTtyPrompt();
  const shown = () => stripVTControlCharacters(tty.streams.getRendered());
  let ended = false;
  const run = runPush(machine, root, options);
  run.catch(() => {}).then(() => { ended = true; });

  try {
    await person({
      openPage: () => tty.answer('Press Enter to open', '\r', SPAWN_TIMEOUT),
      skip: () => tty.answer('(s)=skip', 's', SPAWN_TIMEOUT),
      checkNow: () => tty.streams.input.write('\r'),
      shown,
      ended: () => ended,
    });
    return await run;
  } finally {
    // A walk a failed check left waiting is skipped here, whichever key it waits for, so it holds no process
    await machine.t.waitFor(() => {
      if (!ended) tty.streams.input.write('\rs');
      assert.ok(ended);
    }, { timeout: SPAWN_TIMEOUT });
    tty.close();
    machine.said.push(shown());
    assertNoKeyShown(machine);
  }
}

/** Both folders a push key can be kept in, for a brand of the machine's company. */
const placesOf = (machine, root) => [root, machine.companyRoot].map(appleDirOf);

describe('push-keys: the step', () => {
  test('a brand whose apps name no environment is asked nothing, warned of nothing, and nothing is sent', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [{ bundleId: 'com.fixture.phone' }]);

    const result = await runAtKeyboard(machine, root);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([machine.opened, machine.asked(), machine.lines('⚠')], [[], [], []]);
  });

  test('a key the company holds serves each of its brands: nothing is asked and nothing is sent', async (t) => {
    const machine = await stageMachine(t);
    hold(machine, machine.companyRoot);

    for (const id of ['fixture-brand', 'fixture-watch']) {
      const result = await runAtKeyboard(machine, stageApp(machine, [PHONE], { id }));
      assert.strictEqual(result.status, 'success', machine.text());
    }

    assert.deepStrictEqual([machine.opened, machine.asked()], [[], []]);
    assert.strictEqual(machine.lines(`sandbox push key ${KEY_ID} (reused from company)`).length, 2, machine.text());
  });

  test('an id whose file is nowhere warns with both places and both ways out, and opens no page for a second key', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [PHONE]);
    addLines(machine.companyRoot, { [PUSH_KEY_NAMES.sandbox.id]: KEY_ID });

    const result = await runAtKeyboard(machine, root);

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual([machine.opened, machine.asked()], [[], []]);
    for (const word of [...placesOf(machine, root), `AuthKey_${KEY_ID}.p8`, PUSH_KEY_NAMES.sandbox.id]) assert.ok(machine.text().includes(word), `${word}: ${machine.text()}`);
    assert.match(machine.text(), /copy/i);
    assert.match(machine.text(), /delete|remove/i);
  });

  test('with no key and nobody at the keyboard it warns with Apple\'s page and looks at no download, and a dry run says once what it would ask', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [PHONE]);
    const file = download(machine);

    assert.strictEqual((await runPush(machine, root)).status, 'warned');
    assert.ok(machine.lines('No sandbox push key')[0]?.includes(KEYS_PAGE), machine.text());

    await runPush(machine, root, { dryRun: true });
    assert.strictEqual(machine.lines('would').length, 1, machine.text());
    assert.match(machine.lines('would')[0], /sandbox push key/);

    assert.deepStrictEqual([jetpack.exists(file), machine.asked(), idIn(machine.companyRoot)], ['file', [], undefined]);
  });

  test('a key only this computer keeps, of the brand\'s own team, is put in the company\'s folder with its id, and nothing is asked', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [PHONE]);
    const { key } = mint(machine);
    const copy = machine.copyOf(COMPANY.id);
    copy.write({ sandbox: { key, keyId: KEY_ID, teamId: TEAM_ID } });

    const result = await runAtKeyboard(machine, root);

    assert.strictEqual(result.status, 'success', machine.text());
    assert.strictEqual(jetpack.read(keyFileOf(machine.companyRoot))?.trim(), key);
    assert.strictEqual(idIn(machine.companyRoot), KEY_ID);
    assert.deepStrictEqual([machine.opened, machine.asked()], [[], []]);
    assert.strictEqual(machine.lines(`Took the sandbox push key ${KEY_ID} over from ${copy.file}`).length, 1, machine.text());
  });

  test('a key only this computer keeps is left alone when it is another team\'s, or another one than the .env names', async (t) => {
    for (const [teamId, named] of [['OTHERTEAM1', undefined], [TEAM_ID, OTHER_ID]]) {
      const machine = await stageMachine(t);
      const root = stageApp(machine, [PHONE]);
      if (named) addLines(machine.companyRoot, { [PUSH_KEY_NAMES.sandbox.id]: named });
      const copy = machine.copyOf(COMPANY.id);
      copy.write({ sandbox: { key: mint(machine).key, keyId: KEY_ID, teamId } });

      assert.strictEqual((await runPush(machine, root)).status, 'warned');
      assert.deepStrictEqual([root, machine.companyRoot].map((holder) => jetpack.exists(keyFileOf(holder))), [false, false]);
      assert.strictEqual(idIn(machine.companyRoot), named);
      assert.strictEqual(copy.read().sandbox.keyId, KEY_ID);
    }
  });
});

describe('push-keys: the walk', () => {
  // The two homes a key can have, and the name it gets on Apple's form, which takes no dash and no bracket
  for (const [keptIn, company, named] of [['the company\'s folder', true, COMPANY.name], ['the brand\'s own folder when it has no company', false, BRAND_NAME]]) {
    test(`a key made at Apple's page is taken from Downloads and kept in ${keptIn}, the run goes on by itself, and the next one asks nothing`, async (t) => {
      const machine = await stageMachine(t, { company });
      const root = stageApp(machine, [PHONE]);
      const keeper = machine.companyRoot || root;
      const minted = mint(machine);
      machine.browser = () => download(machine, KEY_ID, minted.key);
      const client = fakeApple({ profiles: [] });

      const result = await runAtKeyboard(machine, root, {
        operations: ONLY('push-keys', 'profiles'),
        client,
        serviceData: {
          bundleId: { identifier: BUNDLE_IDENTIFIER, id: 'bundle-1', platforms: ['MACOS'] },
          certificateMap: { DEVELOPER_ID_APPLICATION_G2: { id: 'cert-devid', certificateType: 'DEVELOPER_ID_APPLICATION_G2', expirationDate: FUTURE } },
        },
        person: async ({ openPage, shown }) => {
          await openPage();
          assert.ok(shown().includes(`${named} Push Sandbox`), shown());
        },
      });

      assert.strictEqual(result.status, 'success', machine.text());
      assert.deepStrictEqual(machine.opened, [KEYS_PAGE]);
      assert.strictEqual(jetpack.read(keyFileOf(keeper))?.trim(), minted.key);
      // A browser leaves a download every user of the computer can read
      if (POSIX) assert.strictEqual(modeOf(keyFileOf(keeper)), 0o600);
      assert.deepStrictEqual(jetpack.list(machine.downloads), []);
      assert.strictEqual(idIn(keeper), KEY_ID);
      if (company) assert.deepStrictEqual([idIn(root), jetpack.exists(appleDirOf(root))], [undefined, false]);

      // Apple was asked once, about an address no device has
      const [question, ...others] = machine.apple.sandbox.requests;
      assert.deepStrictEqual([question.device, question.topic, others.length, machine.apple.production.requests.length], [NOBODY, 'com.fixture.phone', 0, 0]);
      const { keyId, teamId, valid } = readPushToken(question.token, minted.publicKey);
      assert.deepStrictEqual({ keyId, teamId, valid }, { keyId: KEY_ID, teamId: TEAM_ID, valid: true });
      assert.deepStrictEqual(client.calls, [{ method: 'GET', path: 'profiles' }]);

      assert.strictEqual((await runPush(machine, root)).status, 'success');
      assert.strictEqual(machine.lines(`✓ sandbox push key ${KEY_ID}${company ? ' (reused from company)' : ''}`).length, 1, machine.text());
      assert.deepStrictEqual([machine.opened.length, machine.asked().length], [1, 1]);
    });
  }

  test('a key that was in Downloads long before the run is taken as a new one is', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [PHONE]);
    const longAgo = new Date('2020-01-01');
    fs.utimesSync(download(machine), longAgo, longAgo);

    const result = await runAtKeyboard(machine, root, { person: ({ openPage }) => openPage() });

    assert.strictEqual(result.status, 'success', machine.text());
    assert.deepStrictEqual([idIn(machine.companyRoot), jetpack.exists(keyFileOf(machine.companyRoot))], [KEY_ID, 'file']);
  });

  test('a key for the other environment stays in Downloads with its reason said once, and the right one that comes next is kept', async (t) => {
    const machine = await stageMachine(t, { answer: (environment, { keyId }) => (keyId === OTHER_ID ? OTHER_ENVIRONMENT : WORKS) });
    const root = stageApp(machine, [PHONE]);
    const wrong = download(machine, OTHER_ID);
    const refusals = () => machine.lines(`Apple refuses AuthKey_${OTHER_ID}.p8 for sandbox`);

    const result = await runAtKeyboard(machine, root, {
      person: async ({ openPage, checkNow }) => {
        await openPage();
        await t.waitFor(() => assert.strictEqual(refusals().length, 1), { timeout: SPAWN_TIMEOUT });
        checkNow();
        download(machine);
        checkNow();
      },
    });

    assert.strictEqual(result.status, 'success', machine.text());
    assert.strictEqual(idIn(machine.companyRoot), KEY_ID);
    assert.strictEqual(jetpack.exists(wrong), 'file');
    assert.strictEqual(refusals().length, 1, machine.text());
    assert.match(refusals()[0], /BadEnvironmentKeyIdInToken/);
  });

  // The refused key shows that the walk has been through the folder once, the others in it included
  test('the App Store Connect key\'s own file and a file that is no P-256 key are never asked about, and stay', async (t) => {
    const machine = await stageMachine(t, { answer: (environment, { keyId }) => (keyId === OTHER_ID ? OTHER_ENVIRONMENT : WORKS) });
    const root = stageApp(machine, [PHONE]);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    const others = [download(machine, APPLE_KEYS.APPLE_API_KEY_ID), download(machine, 'RSAKEY1234', rsa), download(machine, 'NOTAKEY123', 'no key at all')];
    download(machine, OTHER_ID);

    const result = await runAtKeyboard(machine, root, {
      person: async ({ openPage, checkNow }) => {
        await openPage();
        await t.waitFor(() => assert.strictEqual(machine.lines('Apple refuses').length, 1), { timeout: SPAWN_TIMEOUT });
        download(machine);
        checkNow();
      },
    });

    assert.strictEqual(result.status, 'success', machine.text());
    assert.deepStrictEqual(machine.asked(), [`sandbox ${OTHER_ID}`, `sandbox ${KEY_ID}`]);
    assert.deepStrictEqual(others.map((file) => jetpack.exists(file)), ['file', 'file', 'file'], others.map((file) => basename(file)).join(', '));
  });

  test('while Apple does not say, nothing is kept and the walk goes on until the person skips, and then the step warns', async (t) => {
    const machine = await stageMachine(t, { answer: () => ({ status: 500, reason: 'InternalServerError' }) });
    const root = stageApp(machine, [PHONE]);
    const file = download(machine);

    const result = await runAtKeyboard(machine, root, {
      person: async ({ openPage, checkNow, skip, ended }) => {
        await openPage();
        await t.waitFor(() => assert.deepStrictEqual(machine.asked(), [`sandbox ${KEY_ID}`]), { timeout: SPAWN_TIMEOUT });
        checkNow();
        await assert.rejects(t.waitFor(() => assert.ok(ended()), { interval: 1, timeout: 300 }), waitTimedOut);
        await skip();
      },
    });

    // The next look at the folder came too soon after the first question to ask it again
    assert.deepStrictEqual(machine.asked(), [`sandbox ${KEY_ID}`]);
    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual([jetpack.exists(file), jetpack.exists(keyFileOf(machine.companyRoot)), idIn(machine.companyRoot)], ['file', false, undefined]);
  });

  test('a key held for sandbox that Apple takes for production too is saved for it, with no page', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [{ ...PHONE, push: ['sandbox', 'production'] }]);
    hold(machine, machine.companyRoot);

    const result = await runAtKeyboard(machine, root);

    assert.strictEqual(result.status, 'success', machine.text());
    assert.deepStrictEqual([machine.opened, machine.asked()], [[], [`production ${KEY_ID}`]]);
    assert.deepStrictEqual(['sandbox', 'production'].map((environment) => idIn(machine.companyRoot, environment)), [KEY_ID, KEY_ID]);
  });

  test('a brand\'s own key that Apple takes for production too is saved for that brand alone, and its sibling is asked for a key as if nothing had been saved', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [{ ...PHONE, push: ['sandbox', 'production'] }]);
    const productionIds = () => [root, machine.companyRoot].map((holder) => idIn(holder, 'production'));
    hold(machine, root);

    assert.strictEqual((await runAtKeyboard(machine, root)).status, 'success', machine.text());
    assert.deepStrictEqual([machine.opened, machine.asked()], [[], [`production ${KEY_ID}`]]);
    assert.deepStrictEqual(productionIds(), [KEY_ID, undefined]);

    machine.browser = () => download(machine, OTHER_ID);
    const sibling = stageApp(machine, [{ ...PHONE, push: ['production'] }], { id: 'fixture-watch' });
    const result = await runAtKeyboard(machine, sibling, { person: ({ openPage }) => openPage() });

    assert.strictEqual(result.status, 'success', machine.text());
    assert.deepStrictEqual(machine.opened, [KEYS_PAGE]);
    assert.deepStrictEqual(productionIds(), [KEY_ID, OTHER_ID]);
  });

  // A file is written where it already lies, so a key that comes back can land in the brand's own folder
  for (const [source, bring, person] of [
    ['this computer\'s copy', (machine, held) => machine.copyOf(COMPANY.id).write({ sandbox: held }), undefined],
    ['Downloads', (machine, { key }) => download(machine, KEY_ID, key), ({ openPage }) => openPage()],
  ]) {
    test(`a key of the brand's own folder whose id was lost comes back from ${source} with its id in the brand, not in the company`, async (t) => {
      const machine = await stageMachine(t);
      const root = stageApp(machine, [PHONE]);
      const { key } = mint(machine);
      jetpack.write(keyFileOf(root), key);
      bring(machine, { key, keyId: KEY_ID, teamId: TEAM_ID });

      const result = await runAtKeyboard(machine, root, { person });

      assert.strictEqual(result.status, 'success', machine.text());
      assert.deepStrictEqual([root, machine.companyRoot].map((holder) => [idIn(holder), jetpack.exists(keyFileOf(holder))]), [[KEY_ID, 'file'], [undefined, false]]);
    });
  }

  test('a key held for sandbox that Apple refuses for production opens the page as for no key', async (t) => {
    const machine = await stageMachine(t, { answer: () => OTHER_ENVIRONMENT });
    const root = stageApp(machine, [{ ...PHONE, push: ['sandbox', 'production'] }]);
    hold(machine, machine.companyRoot);

    const result = await runAtKeyboard(machine, root, {
      person: async ({ openPage, skip }) => {
        await openPage();
        await skip();
      },
    });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(machine.opened, [KEYS_PAGE]);
    assert.strictEqual(idIn(machine.companyRoot, 'production'), undefined);
  });

  // A team has room for two keys, so a page opened over an hour of Apple's trouble could waste one
  test('while Apple does not say whether a key held for sandbox works for production too, no line says it does not, no page opens, and the next run asks again', async (t) => {
    let said = { status: 503, reason: 'ServiceUnavailable' };
    const machine = await stageMachine(t, { answer: () => said });
    const root = stageApp(machine, [{ ...PHONE, push: ['sandbox', 'production'] }]);
    hold(machine, machine.companyRoot);

    const result = await runAtKeyboard(machine, root, {
      person: async ({ shown, ended }) => {
        await t.waitFor(() => assert.ok(ended() || shown().includes('Press Enter')), { timeout: SPAWN_TIMEOUT });
        assert.ok(ended(), `a page is offered: ${shown()}`);
      },
    });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual([machine.opened, machine.asked(), idIn(machine.companyRoot, 'production')], [[], [`production ${KEY_ID}`], undefined]);
    assert.doesNotMatch(machine.text(), /other environment alone|refuses/);

    said = WORKS;
    assert.strictEqual((await runAtKeyboard(machine, root)).status, 'success', machine.text());
    assert.deepStrictEqual([machine.asked().length, idIn(machine.companyRoot, 'production')], [2, KEY_ID]);
  });
});

describe('push-keys: this computer\'s file', () => {
  test('an app the desktop sends to gets the key in one file named for the company, for this user alone, written again only when the key changes', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [FROM_DESKTOP]);
    const held = hold(machine, machine.companyRoot);
    const { file, read } = machine.copyOf(COMPANY.id);

    await runPush(machine, root, { dryRun: true });
    assert.strictEqual(machine.lines('would').filter((line) => line.includes(file)).length, 1, machine.text());
    assert.strictEqual(jetpack.exists(file), false);

    assert.strictEqual((await runPush(machine, root)).status, 'success');
    assert.deepStrictEqual(JSON.parse(jetpack.read(file)), { sandbox: held });
    assert.strictEqual(basename(file), 'fixture-co.json');
    if (POSIX) assert.deepStrictEqual([file, dirname(file)].map(modeOf), [0o600, 0o700]);

    const written = snapshot(dirname(file));
    await runPush(machine, root);
    assert.deepStrictEqual(snapshot(dirname(file)), written);

    const replaced = hold(machine, machine.companyRoot, { keyId: OTHER_ID });
    await runPush(machine, root);
    assert.deepStrictEqual(read(), { sandbox: replaced });
  });

  test('a list the backend alone sends for writes no file, and a file that is there stays, as it does for a desktop list with no key', async (t) => {
    for (const [app, holds] of [[PHONE, true], [FROM_DESKTOP, false]]) {
      const machine = await stageMachine(t);
      const root = stageApp(machine, [app]);
      if (holds) hold(machine, machine.companyRoot);
      const { file, write } = machine.copyOf(COMPANY.id);

      await runPush(machine, root);
      assert.strictEqual(jetpack.exists(file), false);

      write({ sandbox: { key: mint(machine).key, keyId: OTHER_ID, teamId: 'OTHERTEAM1' } });
      const before = snapshot(dirname(file));
      await runPush(machine, root);
      assert.deepStrictEqual(snapshot(dirname(file)), before);
    }
  });

  test('two brands of one company that send to an environment each leave both in the one file', async (t) => {
    const machine = await stageMachine(t);
    const sandbox = hold(machine, machine.companyRoot);
    const production = hold(machine, machine.companyRoot, { environment: 'production', keyId: OTHER_ID });

    await runPush(machine, stageApp(machine, [FROM_DESKTOP]));
    await runPush(machine, stageApp(machine, [{ bundleId: 'com.fixture.watch', push: ['production'], pushFrom: ['desktop'] }], { id: 'fixture-watch' }));

    assert.deepStrictEqual(machine.copyOf(COMPANY.id).read(), { sandbox, production });
  });

  test('a brand that keeps a key of its own beside its company\'s folder is warned that its desktop app cannot send, the file stays the company\'s, and its backend gets the brand\'s', async (t) => {
    const machine = await stageMachine(t);
    const root = stageApp(machine, [{ ...PHONE, pushFrom: ['backend', 'desktop'] }]);
    const own = hold(machine, root);
    const copy = machine.copyOf(COMPANY.id);
    const companys = { key: mint(machine).key, keyId: OTHER_ID, teamId: TEAM_ID };
    copy.write({ sandbox: companys });

    await runPush(machine, root);

    assert.strictEqual(machine.lines('of its own').filter((line) => line.includes(BRAND_ID) && line.includes(copy.file)).length, 1, machine.text());
    assert.deepStrictEqual(copy.read(), { sandbox: companys });
    const targetDir = join(root, 'targets', 'backend');
    jetpack.write(join(targetDir, 'package.json'), '{}');
    assert.deepStrictEqual(unpackPushKey(collectTargetSecrets({ targetDir, target: 'backend', env: machine.env })[PUSH_KEY_NAMES.sandbox.key]), own);
  });
});

describe('push-keys: the question to Apple', () => {
  /** A key asked about once, through a client that gives up soon. */
  async function askApple(t, answer) {
    const server = await apnsServer(answer);
    t.after(() => server.close());
    const minted = mintPushKey();
    const held = { key: minted.key, keyId: KEY_ID, teamId: TEAM_ID };
    const client = createPushClient({ keys: { sandbox: held }, origins: { sandbox: server.origin }, timeoutMs: 200 });

    return { ...minted, server, ask: () => validateKey({ ...held, environment: 'sandbox', topic: 'com.fixture.phone', client }) };
  }

  // The 403 of a computer whose clock is far off is about the time in the signature, not about the key
  test('a key works when Apple minds only the address, it does not on a 403 about the key, and anything else says nothing about it', async (t) => {
    for (const [answer, works, reason] of [
      [WORKS, true, null],
      [{ status: 403, reason: 'InvalidProviderToken' }, false, /InvalidProviderToken/],
      [OTHER_ENVIRONMENT, false, /BadEnvironmentKeyIdInToken/],
      [{ status: 403, reason: 'ExpiredProviderToken' }, null, /ExpiredProviderToken/],
      [{ status: 500, reason: 'InternalServerError' }, null, /InternalServerError/],
      ['close', null, /./],
      ['silence', null, /./],
    ]) {
      const { ask } = await askApple(t, () => answer);
      const said = await ask();

      assert.strictEqual(said.works, works, JSON.stringify(answer));
      if (reason) assert.match(said.reason, reason);
    }
  });

  // Apple refuses new signatures that come too often
  test('two questions about one key carry one signature, made with that key for the brand\'s team', async (t) => {
    const { ask, server, publicKey } = await askApple(t, () => ({ status: 500, reason: 'InternalServerError' }));

    await ask();
    await ask();

    const [first, second] = server.requests.map(({ token }) => token);
    assert.strictEqual(second, first);
    const { keyId, teamId, valid } = readPushToken(first, publicKey);
    assert.deepStrictEqual({ keyId, teamId, valid }, { keyId: KEY_ID, teamId: TEAM_ID, valid: true });
  });
});
