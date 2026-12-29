// Tests for the publishing service, the manage walk's owner of every SHIP
// credential: the store API keys, the snap login, the Windows signing set and the
// per-listing ids. The ask list is DERIVED from the brand's own declaration
// through @omega.js/config's format table, never typed.
//
// The three outcomes: an interactive run pastes, a run that CANNOT ask warns
// naming the key, and a listing id only a human can create is warned about with
// the manual step.

const assert = require('node:assert/strict');
const { describe, test, mock, mkTmp, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

const { setPromptStreams } = require('@omega.js/devkit/prompt');
const opener = require('@omega.js/devkit/open');

const { missingEnvKeys } = require('@omega.js/config');
const { REQUIRES, SERVICE_ORDER, OPERATIONS, serviceInputs, serviceInputSpec } = require('../../../src/config.js');
const { run } = require('../../../src/services/publishing/index.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

const SHIP_KEYS = [
  'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD',
  'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT',
  'SSLCOM_USERNAME', 'SSLCOM_PASSWORD', 'SSLCOM_CREDENTIAL_ID',
  'DIGICERT_API_KEY', 'DIGICERT_KEYPAIR_ALIAS',
  'SNAPCRAFT_STORE_CREDENTIALS',
  'CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN',
  'FIREFOX_API_KEY', 'FIREFOX_API_SECRET',
  'EDGE_CLIENT_ID', 'EDGE_API_KEY',
];

// Tests must never see real credentials from the shell environment
applyEnv(SHIP_KEYS);

const EDGE_KEYS = { EDGE_CLIENT_ID: 'edge-client', EDGE_API_KEY: 'edge-key' };
const CHROME_KEYS = { CHROME_CLIENT_ID: 'chrome-client', CHROME_CLIENT_SECRET: 'chrome-secret', CHROME_REFRESH_TOKEN: 'chrome-refresh' };

/** Stub the real browser launch: devkit's one opener, which every ask opens through. */
function stubBrowser() {
  const opened = [];

  const open = mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });

  return {
    opened,
    restore: () => {
      open.mock.restore();
      setPromptStreams(null);
    },
  };
}

/** The runner a case that names no world gets: it runs no command at all. */
function noCommands(file) {
  throw new Error(`this case runs no command, got ${file}`);
}

/** One run's context, on an env of its own that holds no ship key unless `options` names one. */
function context(brandRoot, brandConfig, options = {}) {
  return {
    brandId: 'b',
    brandRoot,
    brandConfig,
    operations: OPERATIONS.publishing,
    options: { execFn: noCommands, env: ownEnv(), ...options },
  };
}

/**
 * A stand-in for the `snapcraft` CLI behind the `execFn` seam, so no case
 * reaches the store. `account` is `{ names }`, the names the login holds, and
 * null is logged out; `missing` throws the ENOENT of a tool not installed.
 * Every call's words land on `exec.calls`, and a register adds its name.
 * @param {{ names: string[] }|null} account - The logged-in account.
 * @param {{ missing?: boolean, reserved?: string }} [options] - missing: snapcraft is not installed;
 *   reserved: a name the store gives to nobody who asks for it here.
 * @returns {function} An execFn `(file, args, options) => stdout`.
 */
function snapcraftWorld(account, { missing = false, reserved } = {}) {
  const exec = (file, args) => {
    if (file !== 'snapcraft') throw new Error(`fake snapcraft: only snapcraft runs here, got ${file}`);
    const words = args.map(String);
    exec.calls.push(words);
    const fail = (message) => {
      throw Object.assign(new Error(`Command failed: snapcraft ${words.join(' ')}\n${message}`), { status: 2, stdout: '', stderr: `${message}\n` });
    };

    if (missing) throw Object.assign(new Error('spawnSync snapcraft ENOENT'), { code: 'ENOENT' });
    if (words[0] === '--version' || words[0] === 'version') return 'snapcraft 9.2.1\n';
    if (!account) return fail('No valid credentials found. Have you run \'snapcraft login\'?');
    if (words[0] === 'whoami') {
      return 'email: owner@example.com\nusername: owner\nid: abc123\npermissions: no restrictions\nchannels: no restrictions\nexpires: 2027-01-01T00:00:00Z\n';
    }
    if (words[0] === 'names') {
      // The real CLI prints this line, not JSON, for an account with no names
      if (!words.includes('json') && !words.includes('--format=json')) return fail('fake snapcraft: names is read with --format json');
      if (account.names.length === 0) return 'No registered snaps\n';
      const snaps = account.names.map((name) => ({ name, since: '2026-01-01T00:00:00Z', visibility: 'public', notes: null }));
      return `${JSON.stringify({ snaps }, null, 4)}\n`;
    }
    if (words[0] === 'register') {
      if (!words.includes('--yes')) return fail('fake snapcraft: a register without --yes waits on a confirmation nobody can answer');
      const name = words.slice(1).find((word) => !word.startsWith('-'));
      if (account.names.includes(name)) return fail(`You already own the name '${name}'.`);
      if (name === reserved) return fail(`The name '${name}' is reserved.`);
      account.names.push(name);
      return `Registered '${name}'\n`;
    }
    return fail(`fake snapcraft: no answer for snapcraft ${words.join(' ')}`);
  };
  exec.calls = [];
  return exec;
}

/** A PATH whose first `snapcraft` only fails, so a step that skips the seam never reaches the real store. */
function guardedPath() {
  const dir = mkTmp('omega-snap-guard-');
  fs.writeFileSync(path.join(dir, 'snapcraft'), '#!/bin/sh\necho "a test never runs the real snapcraft" >&2\nexit 97\n', { mode: 0o755 });
  return `${dir}${path.delimiter}${process.env.PATH}`;
}

const SNAP_ID = 'acme-app';

/** A desktop brand that ships the snap (on by default) and no Windows installer. */
const snapBrand = (linux = {}) => ({ brand: { id: SNAP_ID }, targets: { desktop: { type: 'desktop', platforms: { linux, windows: false } } } });

/**
 * One interactive publishing run of a snap brand whose login key is present.
 * The Enter-gated page arrives through the `options.prompt` seam, and is recorded unopened.
 * @param {function} world - From snapcraftWorld().
 * @param {{ brandConfig?: object, dryRun?: boolean }} [options]
 * @returns {Promise<{ result: object, lines: string[], printed: string, opened: string[] }>}
 */
async function runSnapBrand(t, world, { brandConfig = snapBrand(), dryRun = false } = {}) {
  const brandRoot = makeBrandRoot(`{\n  brand: { id: '${SNAP_ID}' },\n}\n`);
  const tty = openTtyPrompt();
  const browser = stubBrowser();
  const lines = captureConsole(t, ['log', 'warn', 'error']);

  const asked = [];
  const prompt = { pressEnterToOpen: async (url) => { asked.push(url); return true; } };

  try {
    const env = ownEnv({ SNAPCRAFT_STORE_CREDENTIALS: 'snap-blob', PATH: guardedPath() });
    const result = await run({ ...context(brandRoot, brandConfig, { execFn: world, prompt, env, dryRun }), brandId: SNAP_ID });
    return { result, lines, printed: lines.join('\n'), opened: [...asked, ...browser.opened] };
  } finally {
    tty.close();
    browser.restore();
  }
}

const registers = (world) => world.calls.filter((words) => words[0] === 'register');

/** A result that fails nothing, so the run ends with 0: the steps that warned are these, in order. */
function assertOnlyWarned(result, steps) {
  assert.strictEqual(result.failed, undefined);
  assert.strictEqual(result.status, 'warned');
  assert.deepStrictEqual(operationsOf(result.warned), steps);
}

/** A brand whose only target is an extension shipping just the Edge store. */
function edgeOnlyBrand() {
  const source = `{\n  brand: { id: 'b' },\n  // keep me\n  targets: {\n    extension: { type: 'extension', platforms: { chrome: false, firefox: false } },\n  },\n}\n`;
  const brandConfig = {
    brand: { id: 'b' },
    targets: { extension: { type: 'extension', platforms: { chrome: false, firefox: false } } },
  };

  return { brandRoot: makeBrandRoot(source), brandConfig };
}

/** The same brand shipping just the Chrome store, with the `listings` it already declares. */
function chromeOnlyBrand(listings) {
  const brandConfig = {
    brand: { id: 'b' },
    targets: { extension: { type: 'extension', platforms: { firefox: false, edge: false }, ...(listings ? { listings } : {}) } },
  };

  return { brandRoot: makeBrandRoot(`${JSON.stringify(brandConfig, null, 2)}\n`), brandConfig };
}

describe('publishing', () => {
  // ─── the registry ────────────────────────────────────────────────────────────
  test('publishing: the registry declares every ship credential the format table names', () => {
    const declaration = REQUIRES.publishing;
    const inputs = serviceInputs('publishing');

    assert.strictEqual(declaration.label, 'Publishing');
    assert.strictEqual(declaration.disablePath, 'publishing.enabled');
    assert.deepStrictEqual(inputs.map((entry) => entry.name).sort(), [...SHIP_KEYS].sort());

    for (const entry of inputs) {
      assert.strictEqual(entry.prompted, true, `${entry.name} is collected mid-run on a TTY`);
      assert.strictEqual(entry.gates, false, `${entry.name} is optional: preflight never gates a walk on a ship credential`);
    }

    // The human half comes from the schema, never from the registry
    const spec = serviceInputSpec('publishing');
    const chrome = spec.inputs.find((input) => input.name === 'CHROME_CLIENT_ID');
    assert.strictEqual(chrome.label, 'Chrome Web Store OAuth client ID');
    assert.match(chrome.url, /^https:\/\//);
    assert.ok(chrome.hint);

    // It runs after certificates, which keeps the Apple material
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('certificates') + 1], 'publishing');
    // The snap name is registered with the login the keys step collects
    const operations = OPERATIONS.publishing.map((operation) => operation.name);
    assert.deepStrictEqual([...operations].sort(), ['keys', 'listings', 'snap-name']);
    assert.strictEqual(operations[0], 'keys');
  });

  test('publishing: the ask list follows the brand DECLARATION, not a typed list', () => {
    // What manage asks the publishing service for, from the one function
    const asked = (config) => missingEnvKeys(config, {}, { verb: 'manage' })
      .filter((row) => row.service === 'publishing')
      .map((row) => row.key)
      .sort();
    const sorted = (keys) => [...keys].sort();

    // No desktop and no extension target: nothing to ship, nothing to ask
    assert.deepStrictEqual(asked({ targets: { web: { type: 'web' } } }), []);

    // An undeclared extension ships all three stores, so it owes all seven keys
    assert.deepStrictEqual(asked({ targets: { extension: { type: 'extension' } } }), sorted([
      'CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN',
      'FIREFOX_API_KEY', 'FIREFOX_API_SECRET',
      'EDGE_CLIENT_ID', 'EDGE_API_KEY',
    ]));

    // Dropping a store drops its keys with it
    assert.deepStrictEqual(asked({ targets: { extension: { type: 'extension', platforms: { chrome: { formats: { store: false } }, edge: false } } } }), sorted(['FIREFOX_API_KEY', 'FIREFOX_API_SECRET']));

    // A desktop brand ships the snap and the self-hosted-signed installer by
    // default, so it owes their keys whether it declares them or not
    const defaults = sorted(['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'SNAPCRAFT_STORE_CREDENTIALS']);
    assert.deepStrictEqual(asked({ targets: { desktop: { type: 'desktop' } } }), defaults);
    assert.deepStrictEqual(asked({ targets: { desktop: { type: 'desktop', platforms: { linux: { formats: { snap: {} } }, windows: { signing: { strategy: 'self-hosted' } } } } } }), defaults);

    // Turning a format off drops its keys, and the Windows set follows the strategy in force
    assert.deepStrictEqual(asked({ targets: { desktop: { type: 'desktop', platforms: { linux: false, windows: false } } } }), []);
    assert.deepStrictEqual(asked({ targets: { desktop: { type: 'desktop', platforms: { linux: { formats: { snap: false } } } } } }), sorted(['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']));
    assert.deepStrictEqual(asked({ targets: { desktop: { type: 'desktop', platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } } } } }), sorted(['SNAPCRAFT_STORE_CREDENTIALS', 'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT']));

    // Two targets in one brand: the union
    assert.deepStrictEqual(asked({ targets: { extension: { type: 'extension', platforms: { chrome: false, firefox: false } }, desktop: { type: 'desktop', platforms: { linux: { formats: { snap: true } } } } } }), sorted(['SNAPCRAFT_STORE_CREDENTIALS', 'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'EDGE_CLIENT_ID', 'EDGE_API_KEY']));
  });

  // ─── the gates ───────────────────────────────────────────────────────────────
  test('publishing: a brand with no desktop or extension target skips before any ask', async () => {
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n  targets: { web: { type: "web" } },\n}\n');

    const result = await run(context(brandRoot, { brand: { id: 'b' }, targets: { web: { type: 'web' } } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no desktop or extension target/);
  });

  test('publishing: publishing.enabled = false skips the whole service', async () => {
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    const brandConfig = { publishing: { enabled: false }, targets: { extension: { type: 'extension' } } };

    const result = await run(context(brandRoot, brandConfig));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /publishing\.enabled/);
  });

  // ─── asking ──────────────────────────────────────────────────────────────────
  test('publishing: PROVIDE opens the mint page and lands the key in the brand .env', async () => {
    // A desktop brand that ships the snap and no Windows installer owes exactly
    // one credential, and the Snap Store has no listing id to collect
    const source = `{\n  brand: { id: 'b' },\n  // keep me\n  targets: {\n    desktop: { type: 'desktop', platforms: { linux: { formats: { snap: {} } }, windows: false } },\n  },\n}\n`;
    const brandRoot = makeBrandRoot(source);
    const brandConfig = {
      brand: { id: 'b' },
      targets: { desktop: { type: 'desktop', platforms: { linux: { formats: { snap: {} } }, windows: false } } },
    };
    fs.writeFileSync(path.join(brandRoot, '.env'), 'EXISTING_KEY="keep-me"\n');

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    try {
      const env = ownEnv();
      const running = run(context(brandRoot, brandConfig, { execFn: snapcraftWorld({ names: ['b'] }), env }));
      await tty.answer('Set up now?', '\r');                                     // Provide
      await tty.answer('Press Enter to open the Snap Store credentials page', '\r');
      await tty.answer('Paste SNAPCRAFT_STORE_CREDENTIALS', 'snap-blob\r');
      const result = await running;

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(env.SNAPCRAFT_STORE_CREDENTIALS, 'snap-blob');
      assert.deepStrictEqual(browser.opened, ['https://snapcraft.io/account']);

      const envText = fs.readFileSync(path.join(brandRoot, '.env'), 'utf8');
      assert.match(envText, /EXISTING_KEY="keep-me"/);
      assert.match(envText, /SNAPCRAFT_STORE_CREDENTIALS="snap-blob"/);
      assert.strictEqual(readConfigSource(brandRoot), source, 'a key is never config');
    } finally {
      tty.close();
      browser.restore();
    }
  });

  test('publishing: the listing id is asked for and lands in CONFIG, never the .env', async () => {
    const { brandRoot, brandConfig } = edgeOnlyBrand();

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    try {
      const running = run(context(brandRoot, brandConfig, { env: ownEnv(EDGE_KEYS) }));
      await tty.answer('Set up now?', '\r');                                     // Provide
      await tty.answer('Microsoft Edge Add-ons listing id', 'edge-product-guid\r');
      const result = await running;

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(browser.opened, ['https://partner.microsoft.com/dashboard/microsoftedge/']);

      // The id is CONFIG, and the brand's own file is EDITED
      const source = readConfigSource(brandRoot);
      assert.match(source, /id: "edge-product-guid"/);
      assert.match(source, /\/\/ keep me/);
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
    } finally {
      tty.close();
      browser.restore();
    }
  });

  test('publishing: "not yet" on a listing id writes nothing and warns with the manual step', async () => {
    const { brandRoot, brandConfig } = edgeOnlyBrand();

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    try {
      const running = run(context(brandRoot, brandConfig, { env: ownEnv(EDGE_KEYS) }));
      await tty.answer('Set up now?', `${DOWN_ARROW}\r`);                             // Skip for now: not yet
      const result = await running;

      assert.strictEqual(result.status, 'warned');
      assert.match(result.warned[0].reason, /targets\.extension\.listings\.edge\.id/);
      assert.doesNotMatch(readConfigSource(brandRoot), /listings/);
    } finally {
      tty.close();
      browser.restore();
    }
  });

  test('publishing: a Chrome store is asked for its listing id and its publisher ID, and both land in config', async () => {
    const { brandRoot, brandConfig } = chromeOnlyBrand();

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    try {
      const running = run(context(brandRoot, brandConfig, { env: ownEnv(CHROME_KEYS) }));
      await tty.answer('Set up now?', '\r');
      await tty.answer('Chrome Web Store listing id:', 'chrome-item\r');
      await tty.answer('Chrome Web Store publisher ID:', 'chrome-publisher\r');
      const result = await running;

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(browser.opened.length, 1, 'both values are on the one dashboard, opened once');
      const source = readConfigSource(brandRoot);
      assert.match(source, /id: "chrome-item"/);
      assert.match(source, /publisher: "chrome-publisher"/);
    } finally {
      tty.close();
      browser.restore();
    }
  });

  test('publishing: in a brand of a company the Chrome publisher ID is saved for the company, and the listing id stays in the brand', async (t) => {
    const { env, companyRoot } = companyMachine('{}', { base: ownEnv(CHROME_KEYS) });
    const { brandRoot, brandConfig } = chromeOnlyBrand();
    const tty = openTtyPrompt();
    const browser = stubBrowser();
    t.after(() => { tty.close(); browser.restore(); });

    const running = run({ ...context(brandRoot, brandConfig, { env }), companyRoot });
    await tty.answer('Set up now?', '\r');
    await tty.answer('Chrome Web Store listing id:', 'chrome-item\r');
    await tty.answer('Chrome Web Store publisher ID:', 'chrome-publisher\r');
    assert.strictEqual((await running).status, 'success');

    assert.deepStrictEqual(JSON5.parse(readConfigSource(companyRoot)).targets, { extension: { listings: { chrome: { publisher: 'chrome-publisher' } } } });
    assert.deepStrictEqual(JSON5.parse(readConfigSource(brandRoot)).targets.extension.listings, { chrome: { id: 'chrome-item' } });
  });

  test('publishing: in a brand of a company the Snap Store login is saved in the company\'s .env, and that run goes on with it', async (t) => {
    const { env, companyRoot } = companyMachine();
    const brandConfig = snapBrand();
    const brandRoot = makeBrandRoot(`${JSON.stringify(brandConfig)}\n`);
    const tty = openTtyPrompt();
    const browser = stubBrowser();
    t.after(() => { tty.close(); browser.restore(); });

    const running = run({ ...context(brandRoot, brandConfig, { execFn: snapcraftWorld({ names: [SNAP_ID] }), env }), brandId: SNAP_ID, companyRoot });
    await tty.answer('Set up now?', '\r');
    await tty.answer('Press Enter to open the Snap Store credentials page', '\r');
    await tty.answer('Paste SNAPCRAFT_STORE_CREDENTIALS', 'snap-blob\r');
    assert.strictEqual((await running).status, 'success');

    assert.strictEqual(env.SNAPCRAFT_STORE_CREDENTIALS, 'snap-blob');
    assert.match(fs.readFileSync(path.join(companyRoot, '.env'), 'utf8'), /^SNAPCRAFT_STORE_CREDENTIALS="snap-blob"$/m);
    assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
  });

  test('publishing: "not yet" on the listing id asks for nothing else of that store, and the manual step names both', async (t) => {
    const { brandRoot, brandConfig } = chromeOnlyBrand();

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    const lines = captureConsole(t, ['log']);
    try {
      const running = run(context(brandRoot, brandConfig, { env: ownEnv(CHROME_KEYS) }));
      await tty.answer('Set up now?', `${DOWN_ARROW}\r`);
      const result = await running;

      assert.strictEqual(result.status, 'warned');
      for (const key of ['id', 'publisher']) {
        assert.ok(result.warned[0].reason.includes(`targets.extension.listings.chrome.${key}`), result.warned[0].reason);
        assert.ok(lines.some((line) => line.includes('Chrome Web Store has no') && line.includes(`targets.extension.listings.chrome.${key}`)), lines.join('\n'));
      }
      assert.doesNotMatch(readConfigSource(brandRoot), /listings/);
    } finally {
      tty.close();
      browser.restore();
    }
  });

  test('publishing: Disable on a store\'s listing drops the store, with no manual step and no warning', async (t) => {
    const { brandRoot, brandConfig } = chromeOnlyBrand();

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    const lines = captureConsole(t, ['log']);
    try {
      const running = run(context(brandRoot, brandConfig, { env: ownEnv(CHROME_KEYS) }));
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`);
      const result = await running;

      assert.strictEqual(result.status, 'success');
      assert.match(readConfigSource(brandRoot), /store: false/);
      assert.strictEqual(lines.some((line) => line.includes('Chrome Web Store has no')), false, lines.join('\n'));
    } finally {
      tty.close();
      browser.restore();
    }
  });

  test('publishing: the ask speaks of creating a listing only while the listing id is missing', async (t) => {
    const lines = captureConsole(t, ['log']);
    const asked = async (listings) => {
      const { brandRoot, brandConfig } = chromeOnlyBrand(listings);
      const tty = openTtyPrompt();
      const browser = stubBrowser();
      lines.length = 0;
      try {
        const running = run(context(brandRoot, brandConfig, { env: ownEnv(CHROME_KEYS) }));
        await tty.answer('Set up now?', `${DOWN_ARROW}\r`);
        await running;
      } finally {
        tty.close();
        browser.restore();
      }
      return lines.join('\n');
    };

    assert.match(await asked(), /first upload[^]*listing does not exist yet/);

    const publisherOnly = await asked({ chrome: { id: 'chrome-item' } });
    assert.match(publisherOnly, /For the publisher ID/);
    assert.doesNotMatch(publisherOnly, /first upload|listing does not exist/);
  });

  test('publishing: a listing with no publisher ID warns with the one config path it lacks', async (t) => {
    const { brandRoot, brandConfig } = chromeOnlyBrand({ chrome: { id: 'chrome-item' } });

    const lines = captureConsole(t);
    const result = await run(context(brandRoot, brandConfig, { dryRun: true, env: ownEnv(CHROME_KEYS) }));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.warned[0].reason, /targets\.extension\.listings\.chrome\.publisher/);
    assert.doesNotMatch(result.warned[0].reason, /listings\.chrome\.id/);
    assert.match(lines.join('\n'), /Chrome Web Store has no publisher ID yet/);
  });

  test('publishing: everything present is asked for nothing and writes nothing', async () => {
    const source = `{\n  brand: { id: 'b' },\n  targets: {\n    extension: { type: 'extension', platforms: { chrome: false, firefox: false }, listings: { edge: { id: 'already' } } },\n  },\n}\n`;
    const brandRoot = makeBrandRoot(source);
    const brandConfig = {
      brand: { id: 'b' },
      targets: { extension: { type: 'extension', platforms: { chrome: false, firefox: false }, listings: { edge: { id: 'already' } } } },
    };
    const tty = openTtyPrompt();
    try {
      const result = await run(context(brandRoot, brandConfig, { env: ownEnv(EDGE_KEYS) }));

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false, 'nothing was written');
      assert.strictEqual(readConfigSource(brandRoot), source, 'the brand file is byte-identical');
    } finally {
      tty.close();
      setPromptStreams(null);
    }
  });

  // ─── the runs that cannot ask ────────────────────────────────────────────────
  test('publishing: a run with no terminal WARNS on a missing developer key, naming the key and the walk', async (t) => {
    const lines = captureConsole(t);
    const { brandRoot, brandConfig } = edgeOnlyBrand();

    const result = await run(context(brandRoot, brandConfig));

    assertOnlyWarned(result, ['keys', 'listings']);
    const { reason } = result.warned[0];
    assert.match(reason, /EDGE_CLIENT_ID \(required by platforms\.edge\.formats\.store\)/);
    assert.match(reason, /EDGE_API_KEY/);
    assert.match(reason, /omega manage --service publishing/);
    assert.match(lines.join('\n'), /EDGE_CLIENT_ID/, 'the step says it where it stands');
    // Nothing was asked and nothing was written
    assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
  });

  test('publishing: a run with no terminal WARNS on a missing login of the Snap Store, naming the store and the snap', async (t) => {
    captureConsole(t);
    const brandRoot = makeBrandRoot(`{ brand: { id: '${SNAP_ID}' } }`);
    const env = ownEnv({ SNAPCRAFT_STORE_CREDENTIALS: 'snap-blob', PATH: guardedPath() });

    const result = await run({ ...context(brandRoot, snapBrand(), { execFn: snapcraftWorld(null), env }), brandId: SNAP_ID });

    assertOnlyWarned(result, ['snap-name']);
    assert.match(result.warned[0].reason, /not logged in to the Snap Store/);
    assert.ok(result.warned[0].reason.includes(SNAP_ID), result.warned[0].reason);
  });

  test('publishing: a headless run with the keys present WARNS on the missing listing id', async (t) => {
    const { brandRoot, brandConfig } = edgeOnlyBrand();

    const lines = captureConsole(t);
    const result = await run(context(brandRoot, brandConfig, { dryRun: true, env: ownEnv(EDGE_KEYS) }));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.warned[0].reason, /targets\.extension\.listings\.edge\.id/);

    const printed = lines.join('\n');
    assert.match(printed, /Microsoft Edge Add-ons has no listing id yet/);
    assert.match(printed, /partner\.microsoft\.com/);
    assert.match(printed, /targets\.extension\.listings\.edge\.id/);
  });

  test('publishing: a headless run WARNS on a desktop target\'s default formats, naming the snap\'s path', async () => {
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    const brandConfig = { brand: { id: 'b' }, targets: { desktop: { type: 'desktop' } } };

    const result = await run(context(brandRoot, brandConfig, { dryRun: true }));

    assertOnlyWarned(result, ['keys']);
    const { reason } = result.warned[0];
    assert.match(reason, /SNAPCRAFT_STORE_CREDENTIALS \(required by platforms\.linux\.formats\.snap\b/);
    assert.match(reason, /on by default/);
    assert.match(reason, /WIN_EV_TOKEN_PATH/);
    assert.match(reason, /WIN_CSC_KEY_PASSWORD/);
    assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
  });

  test('publishing: a desktop brand that turns off the snap and Windows has nothing to collect', async () => {
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    const brandConfig = { brand: { id: 'b' }, targets: { desktop: { type: 'desktop', platforms: { linux: false, windows: false } } } };

    const result = await run(context(brandRoot, brandConfig, { dryRun: true }));

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
  });

  // ─── the snap name ───────────────────────────────────────────────────────────
  test('publishing: a snap name the account already holds is checked and never registered again', async (t) => {
    const world = snapcraftWorld({ names: [SNAP_ID] });
    const { result } = await runSnapBrand(t, world);

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(world.calls.some((words) => words[0] === 'names'), true, 'the names the account holds are read');
    assert.deepStrictEqual(registers(world), []);
  });

  test('publishing: a snap name the account does not hold is registered as brand.id, once across two runs', async (t) => {
    // A new account holds nothing yet; an older one holds other brands' names
    for (const held of [[], ['other-app']]) {
      const world = snapcraftWorld({ names: [...held] });
      const first = await runSnapBrand(t, world);
      const second = await runSnapBrand(t, world);

      assert.strictEqual(first.result.status, 'success', `holding ${JSON.stringify(held)}`);
      assert.strictEqual(second.result.status, 'success', `holding ${JSON.stringify(held)}`);
      assert.strictEqual(registers(world).length, 1, `holding ${JSON.stringify(held)}`);
      assert.ok(registers(world)[0].includes(SNAP_ID));
      assert.deepStrictEqual([ended(first.result), ended(second.result)], [['made'], []], `holding ${JSON.stringify(held)}`);
    }
  });

  test('snap-name: a name the store refuses fails the step with its reason, and the run may go on', async (t) => {
    const world = snapcraftWorld({ names: ['other-app'] }, { reserved: SNAP_ID });

    const { result } = await runSnapBrand(t, world);

    assertRefusedAlone(result, 'snap-name', /is reserved/);
    assert.strictEqual(registers(world).length, 1);
  });

  test('publishing: a dry run registers no snap name, and plans the one it would', async (t) => {
    const world = snapcraftWorld({ names: ['other-app'] });

    const { result, lines } = await runSnapBrand(t, world, { dryRun: true });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(registers(world), []);
    assert.deepStrictEqual(ended(result), ['planned']);
    assert.ok(wordsOf(result, 'planned')[0].includes(SNAP_ID));
    assert.deepStrictEqual(unsaid(result, lines), []);
  });

  test('publishing: snapcraft missing or logged out opens the login page behind Enter, prints the manual step and warns', async (t) => {
    const worlds = { 'logged out': snapcraftWorld(null), missing: snapcraftWorld({ names: [] }, { missing: true }) };

    for (const [label, world] of Object.entries(worlds)) {
      const { result, printed, opened } = await runSnapBrand(t, world);

      assertOnlyWarned(result, ['snap-name']);
      assert.deepStrictEqual(opened, ['https://snapcraft.io/account'], `${label}: the Snap Store login page, once`);
      for (const said of [printed, result.warned[0].reason]) assert.ok(said.includes(SNAP_ID), `${label}: the manual step names the snap`);
      assert.deepStrictEqual(registers(world), [], label);
    }
  });

  test('publishing: a brand that drops the snap with `false` runs no snapcraft and registers no name', async (t) => {
    const world = snapcraftWorld({ names: [] });
    const { result } = await runSnapBrand(t, world, { brandConfig: snapBrand({ formats: { snap: false } }) });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(world.calls, []);
  });
});
