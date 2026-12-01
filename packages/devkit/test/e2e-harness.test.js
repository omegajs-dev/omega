// Unit tests for src/test/e2e-harness.js — the brand e2e harness.
//
// Real-execution only (no mocks of our own code): target discovery, bin
// resolution and the dev-target refusal run against temp-dir fixtures. The
// BOOT itself is left to the lanes: it holds every classic port and starts an
// emulator, which a unit test must never do. The pieces it stands on are proven
// in boot-child.test.js, port-hold.test.js and browser.test.js.

const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  E2eHarness,
  bootLeg,
  discoverTargets,
  resolveLocalBin,
  resolveDevTarget,
  EMULATOR_READY_MARKER,
  DEV_READY_MARKER,
} = require('../src/test/e2e-harness');
const { startChild, stopChild } = require('../src/test/boot-child');

function makeTempBrand(structure) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-harness-test-')));
  for (const relative of structure) {
    const target = path.join(root, relative);
    if (relative.endsWith('/')) {
      fs.mkdirSync(target, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, relative.endsWith('.json') ? '{}' : '');
    }
  }
  return root;
}

function write(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

describe('e2e-harness', () => {
  // ---- bootLeg
  test('a boot leg that throws rejects naming the leg, with the cause', async () => {
    const cause = new Error('port 9099 busy');
    const error = await bootLeg('the emulator', async () => { throw cause; }).then(() => null, (e) => e);
    expect(error.message).toBe('boot failed at "the emulator": port 9099 busy');
    expect(error.cause).toBe(cause);
    expect(await bootLeg('the hold', async () => '5 ports')).toBeUndefined();
  });

  // ---- discoverTargets
  test('discoverTargets finds the backend and web target dirs', () => {
    const root = makeTempBrand(['targets/backend/package.json', 'targets/web/package.json']);
    const targets = discoverTargets(root);
    expect(targets.backend).toBe(path.join(root, 'targets', 'backend'));
    expect(targets.web).toBe(path.join(root, 'targets', 'web'));
  });

  test('discoverTargets finds the web leg by TYPE, whatever the brand named it (#886)', () => {
    const root = makeTempBrand(['targets/storefront/package.json', 'targets/api/package.json']);
    write(path.join(root, 'config', 'omega.json5'), "{ targets: { storefront: { type: 'web' }, api: { type: 'backend' } } }\n");

    const targets = discoverTargets(root);
    expect(targets.web).toBe(path.join(root, 'targets', 'storefront'));
    expect(targets.backend).toBe(path.join(root, 'targets', 'api'));
  });

  test('discoverTargets returns nulls for missing targets and a missing targets dir', () => {
    const partial = makeTempBrand(['targets/web/package.json']);
    expect(discoverTargets(partial).backend).toBe(null);
    expect(discoverTargets(partial).web).toBe(path.join(partial, 'targets', 'web'));

    const bare = makeTempBrand([]);
    expect(discoverTargets(bare)).toStrictEqual({ backend: null, web: null });
  });

  test('discoverTargets ignores dot-dirs and plain files in targets/', () => {
    const root = makeTempBrand(['targets/.DS_Store', 'targets/notes.md', 'targets/backend/package.json']);
    const targets = discoverTargets(root);
    expect(targets.backend).toBe(path.join(root, 'targets', 'backend'));
    expect(targets.web).toBe(null);
  });

  // ---- the ready markers (the contract with @omega.js/backend and @omega.js/web)
  test('the emulator marker is the POST-SEED line, not firebase-tools\' own', () => {
    expect('\n  Emulator ready. Press Ctrl+C to shut down...\n').toMatch(EMULATOR_READY_MARKER);
    expect(EMULATOR_READY_MARKER.test('All emulators ready! It is now safe to connect'), 'seeding runs AFTER that line and starts with a full wipe — waiting on it races the wipe').toBe(false);
  });

  test('the dev marker captures the ORIGIN, protocol included (omega dev serves mkcert HTTPS)', () => {
    expect('Dev server: https://localhost:4001'.match(DEV_READY_MARKER)[1]).toBe('https://localhost:4001');
    expect('Dev server: http://localhost:4002'.match(DEV_READY_MARKER)[1]).toBe('http://localhost:4002');
  });

  // ---- resolveLocalBin
  test('resolveLocalBin climbs to the nearest install carrying the bin', () => {
    const root = makeTempBrand([]);
    write(path.join(root, 'node_modules', '.bin', 'mgr'), '#!/bin/sh\n');
    const targetDir = path.join(root, 'targets', 'backend');
    fs.mkdirSync(targetDir, { recursive: true });

    expect(resolveLocalBin('mgr', targetDir)).toBe(path.join(root, 'node_modules', '.bin', 'mgr'));
  });

  test('resolveLocalBin prefers the NEAREST install over an outer one', () => {
    const root = makeTempBrand([]);
    write(path.join(root, 'node_modules', '.bin', 'omega'), '#!/bin/sh\n');
    const targetDir = path.join(root, 'targets', 'web');
    write(path.join(targetDir, 'node_modules', '.bin', 'omega'), '#!/bin/sh\n');

    expect(resolveLocalBin('omega', targetDir)).toBe(path.join(targetDir, 'node_modules', '.bin', 'omega'));
  });

  test('a missing bin fails loudly, naming the install to run', () => {
    const root = makeTempBrand(['targets/backend/package.json']);
    expect(() => resolveLocalBin('mgr', path.join(root, 'targets', 'backend'))).toThrow(/no node_modules\/\.bin\/mgr above .* — run npm install in the brand/);
  });

  // ---- resolveDevTarget: the web leg's precondition
  test('a web target declaring @omega.js/web resolves to that framework', () => {
    const root = makeTempBrand([]);
    const webDir = path.join(root, 'targets', 'web');
    write(path.join(webDir, 'package.json'), JSON.stringify({
      name: 'web', devDependencies: { '@omega.js/web': '*' },
    }));

    const target = resolveDevTarget(webDir, root);
    expect(target.kind).toBe('framework');
    expect(target.name).toBe('@omega.js/web');
  });

  test('a web target declaring NO framework refuses by name (never a stray dispatch)', () => {
    const root = makeTempBrand([]);
    write(path.join(root, 'config', 'omega.json5'), "{ targets: { web: { type: 'web' } } }\n");
    const webDir = path.join(root, 'targets', 'web');
    write(path.join(webDir, 'package.json'), JSON.stringify({ name: 'web' }));

    expect(() => resolveDevTarget(webDir, root)).toThrow(/^targets\/web declares no web framework dependency, so there is no `omega dev` to boot/);
  });

  // ---- the shape: a suite's setup boots, its cleanup tears down
  test('the step, exit and steps-log plumbing is gone: a lane is a defineCases suite', () => {
    for (const key of ['step', 'exit', 'stepsLog']) {
      expect(key in E2eHarness.prototype, `E2eHarness.prototype.${key}`).toBe(false);
    }
    const harness = new E2eHarness(makeTempBrand([]));
    expect('failures' in harness, 'an instance keeps no failures list').toBe(false);
  });

  test('boot, launchBrowser, capturePageConsole, preparePage and teardown stay', () => {
    for (const key of ['boot', 'launchBrowser', 'capturePageConsole', 'preparePage', 'teardown']) {
      expect(E2eHarness.prototype[key], `E2eHarness.prototype.${key}`).toBeTypeOf('function');
    }
  });

  test('the harness imports no steps-log', () => {
    const source = fs.readFileSync(require.resolve('../src/test/e2e-harness'), 'utf8');
    expect(/steps-log/.test(source)).toBe(false);
  });

  // ---- childEnv: the port both children need
  test('childEnv carries the resolved website port to both children', () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    expect(harness.childEnv.OMEGA_WEBSITE_PORT, 'nothing is claimed before allocation').toBe(undefined);

    harness.sitePort = 4001;
    expect(harness.childEnv.OMEGA_WEBSITE_PORT).toBe('4001');
    expect(harness.childEnv.PATH, 'the rest of the environment rides along').toBe(process.env.PATH);
  });

  // ---- preparePage
  test('preparePage wires console capture and injects the resolved emulator map as a FALLBACK (#300)', async () => {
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

    expect(events.sort(), 'console capture wired').toStrictEqual(['console', 'pageerror']);
    expect(injections.length).toBe(1);
    expect(injections[0].ports).toStrictEqual({ auth: 9199, firestore: 8180, hosting: 5099 });
    // The injected function must set the runtime channel the client reads for
    // the keys a page's own chrome does NOT carry
    const win = {};
    const originalWindow = global.window;
    global.window = win;
    try {
      injections[0].fn(injections[0].ports);
    } finally {
      global.window = originalWindow;
    }
    expect(win.__OMEGA_DEV_PORTS__).toStrictEqual({ auth: 9199, firestore: 8180, hosting: 5099 });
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
    expect(fs.existsSync(pageLog), 'page.log must exist even with no console output').toBe(true);
    expect(closed).toStrictEqual(['browser', 'port']);
    expect(harness.browser).toBe(null);
    expect(harness.dev).toBe(null);
    expect(harness.emulator).toBe(null);
    expect(harness.hold).toBe(null);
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

    expect(children.filter(running).length, 'every child boot() started has exited').toBe(0);
    expect(harness.emulator).toBe(null);
    expect(harness.dev).toBe(null);
  });

  test('teardown is safe on a harness that never booted', async () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    await harness.teardown();
    expect(fs.existsSync(path.join(root, 'test', 'e2e', '.logs', 'page.log'))).toBe(true);
  });

  // ---- siteUrl
  test('siteUrl is the origin the dev server REPORTED, not one composed from a port', () => {
    const root = makeTempBrand([]);
    const harness = new E2eHarness(root);
    expect(harness.siteUrl, 'nothing is claimed before the dev server says so').toBe(null);

    harness._siteUrl = 'https://localhost:4001';
    expect(harness.siteUrl).toBe('https://localhost:4001');
  });
});
