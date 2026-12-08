// Tests for the publishing service ([#867](https://github.com/Omega-JS-Stack/omega/issues/867)):
// the manage walk's owner of every SHIP credential, which is the store API
// keys, the snap login, the Windows signing set, and the per-listing ids.
//
// Nothing here is a list this service types. The ask list is DERIVED from the
// brand's own declaration (`targets.<name>.platforms.<platform>.formats`)
// through @omega.js/config's format table, so a brand that drops a store is
// never asked for its keys and a brand that adds one is asked without anybody
// editing the manager. The human half of every ask (label, mint page, hint)
// comes from the env schema, which is its one home.
//
// The three outcomes: an interactive run pastes, a run that CANNOT ask fails
// loudly naming the key and the walk (a shipped store with no credential is a
// publish that dies in CI), and a listing id only a human can create is warned
// with the manual step instead.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { setPromptStreams } = require('@omega.js/devkit/prompt');
const { setBrowserOpener } = require('@omega.js/devkit/flows');

const { missingEnvKeys } = require('@omega.js/config');
const { REQUIRES, SERVICE_ORDER, OPERATIONS, serviceInputs, serviceInputSpec } = require('../src/config.js');
const { run } = require('../src/services/publishing/index.js');
const { makeBrandRoot, readConfigSource } = require('./lib/config-fixture.js');
const { openTtyPrompt } = require('./lib/interactive.js');

const DOWN = '\x1B[B';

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

function cleanup() {
  for (const name of SHIP_KEYS) delete process.env[name];
}

/** Stub the real browser launch: pressEnterToOpen's seam and the config flow's. */
function stubBrowser() {
  const promptModule = require('@omega.js/devkit/prompt');
  const real = promptModule.openInBrowser;
  const opened = [];

  promptModule.openInBrowser = (url) => { opened.push(url); return true; };
  setBrowserOpener(async (url) => { opened.push(url); return true; });

  return {
    opened,
    restore: () => {
      promptModule.openInBrowser = real;
      setBrowserOpener(null);
      setPromptStreams(null);
    },
  };
}

/** The runner a case that names no world gets: it runs no command at all. */
function noCommands(file) {
  throw new Error(`this case runs no command, got ${file}`);
}

function context(brandRoot, brandConfig, options = {}) {
  return {
    brandId: 'b',
    brandRoot,
    brandConfig,
    operations: OPERATIONS.publishing,
    options: { execFn: noCommands, ...options },
  };
}

/**
 * A stand-in for the `snapcraft` CLI behind the `execFn` seam, so no case
 * reaches the store. `account` is `{ names }`, the names the login holds, and
 * null is logged out; `missing` throws the ENOENT of a tool not installed.
 * Every call's words land on `exec.calls`, and a register adds its name.
 * @param {{ names: string[] }|null} account - The logged-in account.
 * @param {{ missing?: boolean }} [options] - missing: snapcraft is not installed.
 * @returns {function} An execFn `(file, args, options) => stdout`.
 */
function snapcraftWorld(account, { missing = false } = {}) {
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
      account.names.push(name);
      return `Registered '${name}'\n`;
    }
    return fail(`fake snapcraft: no answer for snapcraft ${words.join(' ')}`);
  };
  exec.calls = [];
  return exec;
}

/** Put a `snapcraft` first on PATH that only fails, so a step that skips the seam never reaches the real store. */
function guardRealSnapcraft() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-snap-guard-'));
  fs.writeFileSync(path.join(dir, 'snapcraft'), '#!/bin/sh\necho "a test never runs the real snapcraft" >&2\nexit 97\n', { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${saved}`;
  return () => {
    process.env.PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  };
}

const SNAP_ID = 'acme-app';

/** A desktop brand that ships the snap (on by default) and no Windows installer. */
const snapBrand = (linux = {}) => ({ brand: { id: SNAP_ID }, targets: { desktop: { type: 'desktop', platforms: { linux, windows: false } } } });

/**
 * One interactive publishing run of a snap brand whose login key is present.
 * The Enter-gated page arrives through the `options.prompt` seam, and is recorded unopened.
 * @param {function} world - From snapcraftWorld().
 * @param {{ brandConfig?: object }} [options]
 * @returns {Promise<{ result: object, printed: string, opened: string[] }>}
 */
async function runSnapBrand(world, { brandConfig = snapBrand() } = {}) {
  cleanup();
  process.env.SNAPCRAFT_STORE_CREDENTIALS = 'snap-blob';
  const brandRoot = makeBrandRoot(`{\n  brand: { id: '${SNAP_ID}' },\n}\n`);
  const tty = openTtyPrompt();
  const browser = stubBrowser();
  const restorePath = guardRealSnapcraft();
  const lines = [];
  const realConsole = { log: console.log, warn: console.warn, error: console.error };
  for (const method of Object.keys(realConsole)) console[method] = (...args) => lines.push(args.join(' '));

  const asked = [];
  const prompt = { pressEnterToOpen: async (url) => { asked.push(url); return true; } };

  try {
    const result = await run({ ...context(brandRoot, brandConfig, { execFn: world, prompt }), brandId: SNAP_ID });
    return { result, printed: lines.join('\n'), opened: [...asked, ...browser.opened] };
  } finally {
    Object.assign(console, realConsole);
    restorePath();
    tty.close();
    browser.restore();
    cleanup();
    fs.rmSync(brandRoot, { recursive: true, force: true });
  }
}

const registers = (world) => world.calls.filter((words) => words[0] === 'register');

/** A brand whose only target is an extension shipping just the Edge store. */
function edgeOnlyBrand() {
  const source = `{\n  brand: { id: 'b' },\n  // keep me\n  targets: {\n    extension: { type: 'extension', platforms: { chrome: false, firefox: false } },\n  },\n}\n`;
  const brandConfig = {
    brand: { id: 'b' },
    targets: { extension: { type: 'extension', platforms: { chrome: false, firefox: false } } },
  };

  return { brandRoot: makeBrandRoot(source), brandConfig };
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

    // The human half comes from the schema, never from the registry (#867)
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
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n  targets: { web: { type: "web" } },\n}\n');

    try {
      const result = await run(context(brandRoot, { brand: { id: 'b' }, targets: { web: { type: 'web' } } }));
      assert.strictEqual(result.status, 'skipped');
      assert.match(result.reason, /no desktop or extension target/);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('publishing: publishing.enabled = false skips the whole service', async () => {
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    const brandConfig = { publishing: { enabled: false }, targets: { extension: { type: 'extension' } } };

    try {
      const result = await run(context(brandRoot, brandConfig));
      assert.strictEqual(result.status, 'skipped');
      assert.match(result.reason, /publishing\.enabled/);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  // ─── asking ──────────────────────────────────────────────────────────────────
  test('publishing: PROVIDE opens the mint page and lands the key in the brand .env', async () => {
    cleanup();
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
      const running = run(context(brandRoot, brandConfig, { execFn: snapcraftWorld({ names: ['b'] }) }));
      await tty.answer('Set up now?', '\r');                                     // Provide
      await tty.answer('Press Enter to open the Snap Store credentials page', '\r');
      await tty.answer('Paste SNAPCRAFT_STORE_CREDENTIALS', 'snap-blob\r');
      const result = await running;

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(process.env.SNAPCRAFT_STORE_CREDENTIALS, 'snap-blob');
      assert.deepStrictEqual(browser.opened, ['https://snapcraft.io/account']);

      const env = fs.readFileSync(path.join(brandRoot, '.env'), 'utf8');
      assert.match(env, /EXISTING_KEY="keep-me"/);
      assert.match(env, /SNAPCRAFT_STORE_CREDENTIALS="snap-blob"/);
      assert.strictEqual(readConfigSource(brandRoot), source, 'a key is never config');
    } finally {
      tty.close();
      browser.restore();
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('publishing: the listing id is asked for and lands in CONFIG, never the .env', async () => {
    cleanup();
    const { brandRoot, brandConfig } = edgeOnlyBrand();
    process.env.EDGE_CLIENT_ID = 'edge-client';
    process.env.EDGE_API_KEY = 'edge-key';

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    try {
      const running = run(context(brandRoot, brandConfig));
      await tty.answer('Set up now?', '\r');                                     // Provide
      await tty.answer('Microsoft Edge Add-ons listing id', 'edge-product-guid\r');
      const result = await running;

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(browser.opened, ['https://partner.microsoft.com/dashboard/microsoftedge/']);

      // The id is CONFIG (#893), and the brand's own file is EDITED
      const source = readConfigSource(brandRoot);
      assert.match(source, /id: "edge-product-guid"/);
      assert.match(source, /\/\/ keep me/);
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
    } finally {
      tty.close();
      browser.restore();
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('publishing: "not yet" on a listing id writes nothing and warns with the manual step', async () => {
    cleanup();
    const { brandRoot, brandConfig } = edgeOnlyBrand();
    process.env.EDGE_CLIENT_ID = 'edge-client';
    process.env.EDGE_API_KEY = 'edge-key';

    const tty = openTtyPrompt();
    const browser = stubBrowser();
    try {
      const running = run(context(brandRoot, brandConfig));
      await tty.answer('Set up now?', `${DOWN}\r`);                              // Skip for now: not yet
      const result = await running;

      assert.strictEqual(result.status, 'warned');
      assert.match(result.warned[0].reason, /targets\.extension\.listings\.edge\.id/);
      assert.doesNotMatch(readConfigSource(brandRoot), /listings/);
    } finally {
      tty.close();
      browser.restore();
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('publishing: everything present is asked for nothing and writes nothing', async () => {
    cleanup();
    const source = `{\n  brand: { id: 'b' },\n  targets: {\n    extension: { type: 'extension', platforms: { chrome: false, firefox: false }, listings: { edge: { id: 'already' } } },\n  },\n}\n`;
    const brandRoot = makeBrandRoot(source);
    const brandConfig = {
      brand: { id: 'b' },
      targets: { extension: { type: 'extension', platforms: { chrome: false, firefox: false }, listings: { edge: { id: 'already' } } } },
    };
    process.env.EDGE_CLIENT_ID = 'edge-client';
    process.env.EDGE_API_KEY = 'edge-key';

    const tty = openTtyPrompt();
    try {
      const result = await run(context(brandRoot, brandConfig));

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false, 'nothing was written');
      assert.strictEqual(readConfigSource(brandRoot), source, 'the brand file is byte-identical');
    } finally {
      tty.close();
      setPromptStreams(null);
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  // ─── the runs that cannot ask ────────────────────────────────────────────────
  test('publishing: a headless run FAILS on a missing developer key, naming the key and the walk', async () => {
    cleanup();
    const { brandRoot, brandConfig } = edgeOnlyBrand();

    try {
      const result = await run(context(brandRoot, brandConfig, { dryRun: true }));

      assert.strictEqual(result.status, 'error');
      assert.match(result.error, /EDGE_CLIENT_ID \(required by platforms\.edge\.formats\.store\)/);
      assert.match(result.error, /EDGE_API_KEY/);
      assert.match(result.error, /omega manage --service publishing/);
      // Nothing was asked and nothing was written
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
    } finally {
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('publishing: a headless run with the keys present WARNS on the missing listing id', async () => {
    cleanup();
    const { brandRoot, brandConfig } = edgeOnlyBrand();
    process.env.EDGE_CLIENT_ID = 'edge-client';
    process.env.EDGE_API_KEY = 'edge-key';

    const lines = [];
    const realLog = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    try {
      const result = await run(context(brandRoot, brandConfig, { dryRun: true }));

      assert.strictEqual(result.status, 'warned');
      assert.match(result.warned[0].reason, /targets\.extension\.listings\.edge\.id/);

      const printed = lines.join('\n');
      assert.match(printed, /Microsoft Edge Add-ons has no listing id yet/);
      assert.match(printed, /partner\.microsoft\.com/);
      assert.match(printed, /targets\.extension\.listings\.edge\.id/);
    } finally {
      console.log = realLog;
      cleanup();
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('publishing: a headless run FAILS on a desktop target\'s default formats, naming the snap\'s path', async () => {
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    const brandConfig = { brand: { id: 'b' }, targets: { desktop: { type: 'desktop' } } };

    try {
      const result = await run(context(brandRoot, brandConfig, { dryRun: true }));

      assert.strictEqual(result.status, 'error');
      assert.match(result.error, /SNAPCRAFT_STORE_CREDENTIALS \(required by platforms\.linux\.formats\.snap\b/);
      assert.match(result.error, /on by default/);
      assert.match(result.error, /WIN_EV_TOKEN_PATH/);
      assert.match(result.error, /WIN_CSC_KEY_PASSWORD/);
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  test('publishing: a desktop brand that turns off the snap and Windows has nothing to collect', async () => {
    cleanup();
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    const brandConfig = { brand: { id: 'b' }, targets: { desktop: { type: 'desktop', platforms: { linux: false, windows: false } } } };

    try {
      const result = await run(context(brandRoot, brandConfig, { dryRun: true }));

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  });

  // ─── the snap name ───────────────────────────────────────────────────────────
  test('publishing: a snap name the account already holds is checked and never registered again', async () => {
    const world = snapcraftWorld({ names: [SNAP_ID] });
    const { result } = await runSnapBrand(world);

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(world.calls.some((words) => words[0] === 'names'), true, 'the names the account holds are read');
    assert.deepStrictEqual(registers(world), []);
  });

  test('publishing: a snap name the account does not hold is registered as brand.id, once across two runs', async () => {
    // A new account holds nothing yet; an older one holds other brands' names
    for (const held of [[], ['other-app']]) {
      const world = snapcraftWorld({ names: [...held] });
      const first = await runSnapBrand(world);
      const second = await runSnapBrand(world);

      assert.strictEqual(first.result.status, 'success', `holding ${JSON.stringify(held)}`);
      assert.strictEqual(second.result.status, 'success', `holding ${JSON.stringify(held)}`);
      assert.strictEqual(registers(world).length, 1, `holding ${JSON.stringify(held)}`);
      assert.ok(registers(world)[0].includes(SNAP_ID));
    }
  });

  test('publishing: snapcraft missing or logged out opens the login page behind Enter, prints the manual step and fails', async () => {
    const worlds = { 'logged out': snapcraftWorld(null), missing: snapcraftWorld({ names: [] }, { missing: true }) };

    for (const [label, world] of Object.entries(worlds)) {
      const { result, printed, opened } = await runSnapBrand(world);

      assert.strictEqual(result.status, 'error', label);
      assert.deepStrictEqual(opened, ['https://snapcraft.io/account'], `${label}: the Snap Store login page, once`);
      assert.ok(`${printed}\n${result.error}`.includes(SNAP_ID), `${label}: the manual step names the snap`);
      assert.deepStrictEqual(registers(world), [], label);
    }
  });

  test('publishing: a brand that drops the snap with `false` runs no snapcraft and registers no name', async () => {
    const world = snapcraftWorld({ names: [] });
    const { result } = await runSnapBrand(world, { brandConfig: snapBrand({ formats: { snap: false } }) });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(world.calls, []);
  });
});
