// Unit tests for src/test/e2e-harness.js — the brand e2e harness.
//
// Real-execution only (no mocks of our own code): target discovery, bin
// resolution and the dev-target refusal run against temp-dir fixtures. The
// BOOT itself is left to the lanes: it holds every classic port and starts an
// emulator, which a unit test must never do. The pieces it stands on are proven
// in boot-child.test.js, port-hold.test.js and browser.test.js.

const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const {
  E2eHarness,
  bootLeg,
  discoverTargets,
  resolveLocalBin,
  resolveDevTarget,
  e2eSkipReason,
  EMULATOR_READY_MARKER,
  DEV_READY_MARKER,
} = require('../../../src/test/e2e-harness');
const { startChild, stopChild } = require('../../../src/test/boot-child');

function makeTempBrand(files) {
  return writeTree(Object.fromEntries(files.map((relative) => [relative, relative.endsWith('.json') ? '{}' : ''])), 'e2e-harness-test-');
}

describe('e2e-harness', () => {
  // ---- e2eSkipReason: an end-to-end file skips on a CI run and under OMEGA_SKIP_E2E=1
  test('OMEGA_SKIP_E2E=1 skips, naming the switch', () => {
    assert.strictEqual(e2eSkipReason({ OMEGA_SKIP_E2E: '1' }), 'OMEGA_SKIP_E2E=1');
  });

  test('CI=true skips, naming the CI run', () => {
    assert.strictEqual(e2eSkipReason({ CI: 'true' }), 'a CI run (GITHUB_ACTIONS or CI is true) skips the end-to-end files');
  });

  test('GITHUB_ACTIONS=true with no CI skips too', () => {
    assert.strictEqual(e2eSkipReason({ GITHUB_ACTIONS: 'true' }), 'a CI run (GITHUB_ACTIONS or CI is true) skips the end-to-end files');
  });

  test('no switch and no CI flag runs the file', () => {
    assert.strictEqual(e2eSkipReason({}), false);
    assert.strictEqual(e2eSkipReason({ OMEGA_SKIP_E2E: '0', CI: '' }), false);
  });

  // ---- bootLeg
  test('a boot leg that throws rejects naming the leg, with the cause', async () => {
    const cause = new Error('port 9099 busy');
    const error = await bootLeg('the emulator', async () => { throw cause; }).then(() => null, (e) => e);
    assert.strictEqual(error.message, 'boot failed at "the emulator": port 9099 busy');
    assert.strictEqual(error.cause, cause);
    assert.strictEqual(await bootLeg('the hold', async () => '5 ports'), undefined);
  });

  // ---- discoverTargets
  test('discoverTargets finds the backend and web target dirs', () => {
    const root = makeTempBrand(['targets/backend/package.json', 'targets/web/package.json']);
    const targets = discoverTargets(root);
    assert.strictEqual(targets.backend, path.join(root, 'targets', 'backend'));
    assert.strictEqual(targets.web, path.join(root, 'targets', 'web'));
  });

  test('discoverTargets finds the web leg by TYPE, whatever the brand named it', () => {
    const root = makeTempBrand(['targets/storefront/package.json', 'targets/api/package.json']);
    jetpack.write(path.join(root, 'config', 'omega.json5'), "{ targets: { storefront: { type: 'web' }, api: { type: 'backend' } } }\n");

    const targets = discoverTargets(root);
    assert.strictEqual(targets.web, path.join(root, 'targets', 'storefront'));
    assert.strictEqual(targets.backend, path.join(root, 'targets', 'api'));
  });

  test('discoverTargets returns nulls for missing targets and a missing targets dir', () => {
    const partial = makeTempBrand(['targets/web/package.json']);
    assert.strictEqual(discoverTargets(partial).backend, null);
    assert.strictEqual(discoverTargets(partial).web, path.join(partial, 'targets', 'web'));

    const bare = makeTempBrand([]);
    assert.deepStrictEqual(discoverTargets(bare), { backend: null, web: null });
  });

  test('discoverTargets ignores dot-dirs and plain files in targets/', () => {
    const root = makeTempBrand(['targets/.DS_Store', 'targets/notes.md', 'targets/backend/package.json']);
    const targets = discoverTargets(root);
    assert.strictEqual(targets.backend, path.join(root, 'targets', 'backend'));
    assert.strictEqual(targets.web, null);
  });

  // ---- the ready markers (the contract with @omega.js/backend and @omega.js/web)
  test('the emulator marker is the POST-SEED line, not firebase-tools\' own', () => {
    assert.match('\n  Emulator ready. Press Ctrl+C to shut down...\n', EMULATOR_READY_MARKER);
    assert.strictEqual(EMULATOR_READY_MARKER.test('All emulators ready! It is now safe to connect'), false, 'seeding runs AFTER that line and starts with a full wipe — waiting on it races the wipe');
  });

  test('the dev marker captures the ORIGIN, protocol included (omega dev serves mkcert HTTPS)', () => {
    assert.strictEqual('Dev server: https://localhost:4001'.match(DEV_READY_MARKER)[1], 'https://localhost:4001');
    assert.strictEqual('Dev server: http://localhost:4002'.match(DEV_READY_MARKER)[1], 'http://localhost:4002');
  });

  // ---- resolveLocalBin
  test('resolveLocalBin climbs to the nearest install carrying the bin', () => {
    const root = makeTempBrand([]);
    jetpack.write(path.join(root, 'node_modules', '.bin', 'mgr'), '#!/bin/sh\n');
    const targetDir = path.join(root, 'targets', 'backend');
    fs.mkdirSync(targetDir, { recursive: true });

    assert.strictEqual(resolveLocalBin('mgr', targetDir), path.join(root, 'node_modules', '.bin', 'mgr'));
  });

  test('resolveLocalBin prefers the NEAREST install over an outer one', () => {
    const root = makeTempBrand([]);
    jetpack.write(path.join(root, 'node_modules', '.bin', 'omega'), '#!/bin/sh\n');
    const targetDir = path.join(root, 'targets', 'web');
    jetpack.write(path.join(targetDir, 'node_modules', '.bin', 'omega'), '#!/bin/sh\n');

    assert.strictEqual(resolveLocalBin('omega', targetDir), path.join(targetDir, 'node_modules', '.bin', 'omega'));
  });

  test('a missing bin fails loudly, naming the install to run', () => {
    const root = makeTempBrand(['targets/backend/package.json']);
    assert.throws(() => resolveLocalBin('mgr', path.join(root, 'targets', 'backend')), { message: /no node_modules\/\.bin\/mgr above .* — run npm install in the brand/ });
  });

  // ---- resolveDevTarget: the web leg's precondition
  test('a web target declaring @omega.js/web resolves to that framework', () => {
    const root = makeTempBrand([]);
    const webDir = path.join(root, 'targets', 'web');
    jetpack.write(path.join(webDir, 'package.json'), JSON.stringify({
      name: 'web', devDependencies: { '@omega.js/web': '*' },
    }));

    const target = resolveDevTarget(webDir, root);
    assert.strictEqual(target.kind, 'framework');
    assert.strictEqual(target.name, '@omega.js/web');
  });

  test('a web target declaring NO framework refuses by name (never a stray dispatch)', () => {
    const root = makeTempBrand([]);
    jetpack.write(path.join(root, 'config', 'omega.json5'), "{ targets: { web: { type: 'web' } } }\n");
    const webDir = path.join(root, 'targets', 'web');
    jetpack.write(path.join(webDir, 'package.json'), JSON.stringify({ name: 'web' }));

    assert.throws(() => resolveDevTarget(webDir, root), { message: /^targets\/web declares no web framework dependency, so there is no `omega dev` to boot/ });
  });

  // ---- the shape: a suite's setup boots, its cleanup tears down
  test('boot, launchBrowser, capturePageConsole, preparePage and teardown stay', () => {
    for (const key of ['boot', 'launchBrowser', 'capturePageConsole', 'preparePage', 'teardown']) {
      assert.strictEqual(typeof E2eHarness.prototype[key], 'function', `E2eHarness.prototype.${key}`);
    }
  });

  test('the harness imports no steps-log', () => {
    const source = fs.readFileSync(require.resolve('../../../src/test/e2e-harness'), 'utf8');
    assert.strictEqual(/steps-log/.test(source), false);
  });

  // ---- childEnv: the port both children need
  test('childEnv carries the resolved website port to both children', () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    assert.strictEqual(harness.childEnv.OMEGA_WEBSITE_PORT, undefined, 'nothing is claimed before allocation');

    harness.sitePort = 4001;
    assert.strictEqual(harness.childEnv.OMEGA_WEBSITE_PORT, '4001');
    assert.strictEqual(harness.childEnv.PATH, process.env.PATH, 'the rest of the environment rides along');
  });

  // ---- preparePage
  test('preparePage wires console capture and injects the resolved emulator map as a FALLBACK', async () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    harness.emulatorPorts = { auth: 9199, firestore: 8180, hosting: 5099 };

    const events = [];
    const injections = [];
    const fakePage = {
      on(event) { events.push(event); },
      async evaluateOnNewDocument(fn, ports) { injections.push({ fn, ports }); },
    };

    await harness.preparePage(fakePage);

    assert.deepStrictEqual(events.sort(), ['console', 'pageerror'], 'console capture wired');
    assert.strictEqual(injections.length, 1);
    assert.deepStrictEqual(injections[0].ports, { auth: 9199, firestore: 8180, hosting: 5099 });
    // The injected function must set the runtime channel the client reads for
    // the keys a page's own chrome does NOT carry
    const win = {};
    // Saved by hand: Node has no `window`, and `t.mock.property` refuses a property the object lacks.
    const originalWindow = global.window;
    global.window = win;
    try {
      injections[0].fn(injections[0].ports);
    } finally {
      global.window = originalWindow;
    }
    assert.deepStrictEqual(win.__OMEGA_DEV_PORTS__, { auth: 9199, firestore: 8180, hosting: 5099 });
  });

  // ---- teardown
  test('teardown writes page.log (even empty) and releases everything boot() started', async () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);

    const closed = [];
    harness.browser = { close: async () => { closed.push('browser'); } };
    // Children that have already exited: stopChild signals nothing, which is
    // what a unit test may do — the real group stop is boot-child.test.js's.
    harness.dev = { child: { exitCode: 0, pid: -1 } };
    harness.emulator = { child: { exitCode: 0, pid: -1 } };
    harness.hold = { servers: [{ close: () => closed.push('port') }] };

    await harness.teardown();

    const pageLog = path.join(root, 'test', 'e2e', '.logs', 'page.log');
    assert.strictEqual(fs.existsSync(pageLog), true, 'page.log must exist even with no console output');
    assert.deepStrictEqual(closed, ['browser', 'port']);
    assert.strictEqual(harness.browser, null);
    assert.strictEqual(harness.dev, null);
    assert.strictEqual(harness.emulator, null);
    assert.strictEqual(harness.hold, null);
  });

  test('teardown stops every child it started, the emulator and the dev server alike', { timeout: 60000 }, async (t) => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    const start = (leg) => startChild({
      bin: process.execPath,
      args: ['-e', `console.log('${leg} ready'); setInterval(() => {}, 1000);`],
      cwd: root,
      logFile: path.join(root, 'logs', `${leg}.log`),
      marker: new RegExp(`(${leg}) ready`),
      timeout: 20000,
      relativeTo: root,
    });
    const emulator = start('emulator');
    const dev = start('dev');
    const children = [emulator.child, dev.child];
    const running = (child) => child.exitCode === null && child.signalCode === null;
    t.after(async () => {
      for (const child of children.filter(running)) { await stopChild(child); }
    });
    await Promise.all([emulator.ready, dev.ready]);
    harness.emulator = { child: emulator.child };
    harness.dev = { child: dev.child };

    await harness.teardown();

    assert.strictEqual(children.filter(running).length, 0, 'every child boot() started has exited');
    assert.strictEqual(harness.emulator, null);
    assert.strictEqual(harness.dev, null);
  });

  test('teardown is safe on a harness that never booted', async () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    await harness.teardown();
    assert.strictEqual(fs.existsSync(path.join(root, 'test', 'e2e', '.logs', 'page.log')), true);
  });

  // ---- siteUrl
  test('siteUrl is the origin the dev server REPORTED, not one composed from a port', () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    assert.strictEqual(harness.siteUrl, null, 'nothing is claimed before the dev server says so');

    harness._siteUrl = 'https://localhost:4001';
    assert.strictEqual(harness.siteUrl, 'https://localhost:4001');
  });
});
