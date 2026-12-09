/**
 * The test door's Node half: `require(name)` and `loadModule(path, browser)`
 * on `@omega.js/web/test`. A brand's web suite is Node code, so it asks web for
 * a framework dependency (web's own copy answers, the twin of the backend's
 * `omega.require`) and for a bundle of one page module, built with web's own
 * aliases and evaluated over the browser fakes the test passes.
 *
 * The page fixtures live in a temp consumer tree, ESM as a brand's
 * `src/assets/js/pages/*.js` are, importing a real core lib through
 * `__main_assets__/` and the runtime through `@omega.js/web/runtime`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { describe, test, before, mkTmp } = require('@omega.js/web/test');
const devkitDoor = require('@omega.js/devkit/test');
const door = require('../src/test/index.js');

const { WEB } = require('./lib/web-target.js');
const DOOR = path.join(WEB, 'src', 'test', 'index.js');
const LOAD_PREFIX = 'omega-load-module-';

// Each load exports a fresh token, and the bundle's own path (`__filename` is
// the required outfile), so the test can find the dir the bundle landed in.
const PAGE_SOURCE = `import omega from '@omega.js/web/runtime';
import { mapSrcset } from '__main_assets__/js/libs/srcset.js';

export const runtime = omega;
export const lib = mapSrcset;
export const seenDocument = globalThis.document;
export const seenWindow = globalThis.window;
export const token = Symbol('load');
export const bundlePath = typeof __filename === 'string' ? __filename : null;
`;

const BROKEN_SOURCE = `import missing from './no-such-module.js';

export default missing;
`;

let root = null;
let pagePath = null;
let brokenPath = null;

/** The helper's temp dirs present under the OS temp dir right now. */
function loadDirs() {
  return new Set(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(LOAD_PREFIX)));
}

describe('web test door: require and loadModule', () => {
  before(() => {
    root = mkTmp('omega-test-door-');
    const pagesDir = path.join(root, 'src', 'assets', 'js', 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    pagePath = path.join(pagesDir, 'page.js');
    brokenPath = path.join(pagesDir, 'broken.js');
    fs.writeFileSync(pagePath, PAGE_SOURCE);
    fs.writeFileSync(brokenPath, BROKEN_SOURCE);
  });

  test("the door passes on every one of devkit's door exports as it is", () => {
    for (const [name, value] of Object.entries(devkitDoor)) {
      assert.strictEqual(door[name], value, `${name} reaches a brand suite through @omega.js/web/test`);
    }
  });

  test("require('esbuild') answers web's own copy, even for a brand with no esbuild", () => {
    const webRequire = createRequire(path.join(WEB, 'package.json'));
    assert.strictEqual(door.require('esbuild'), webRequire('esbuild'));

    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    const child = spawnSync(process.execPath, [
      '-e',
      `process.stdout.write(require(${JSON.stringify(DOOR)}).require('esbuild').version)`,
    ], { cwd: empty, encoding: 'utf8' });

    assert.strictEqual(child.status, 0, child.stderr);
    assert.strictEqual(child.stdout, webRequire('esbuild').version);
  });

  test("require('no-such-package') throws MODULE_NOT_FOUND", () => {
    assert.throws(() => door.require('no-such-package'), { code: 'MODULE_NOT_FOUND' });
  });

  test('loadModule returns the exports, the runtime and the globals being the ones passed', async () => {
    const omega = { name: 'fake-omega' };
    const document = { name: 'fake-document' };
    const window = { name: 'fake-window' };
    const loaded = await door.loadModule(pagePath, { omega, document, window });

    assert.strictEqual(loaded.runtime, omega);
    assert.strictEqual(typeof loaded.lib, 'function');
    assert.strictEqual(loaded.lib('a.png 1x, b.png 2x', (url) => `/cdn/${url}`), '/cdn/a.png 1x, /cdn/b.png 2x');
    assert.strictEqual(loaded.seenDocument, document);
    assert.strictEqual(loaded.seenWindow, window);
  });

  test('loadModule puts globalThis.document and window back: absent stays absent, a prior value returns', async (t) => {
    assert.strictEqual('document' in globalThis, false, 'precondition: no document global');
    assert.strictEqual('window' in globalThis, false, 'precondition: no window global');

    await door.loadModule(pagePath, { document: {}, window: {} });
    assert.strictEqual('document' in globalThis, false);
    assert.strictEqual('window' in globalThis, false);

    const prior = { name: 'prior-window' };
    globalThis.window = prior;
    t.after(() => { delete globalThis.window; });
    const fake = { name: 'fake-window' };

    const loaded = await door.loadModule(pagePath, { window: fake });
    assert.strictEqual(loaded.seenWindow, fake);
    assert.strictEqual(globalThis.window, prior);
    assert.strictEqual('document' in globalThis, false);
  });

  test('two loads of the same path answer two distinct module objects', async () => {
    const first = await door.loadModule(pagePath, {});
    const second = await door.loadModule(pagePath, {});

    assert.notStrictEqual(first, second);
    assert.notStrictEqual(first.token, second.token);
  });

  test('the temp dir the bundle landed in is gone after the call, on success and on a failed build', async () => {
    const existing = loadDirs();

    const loaded = await door.loadModule(pagePath, {});
    assert.strictEqual(typeof loaded.bundlePath, 'string', 'the bundle was required from a file');
    assert.strictEqual(fs.existsSync(path.dirname(loaded.bundlePath)), false, `${loaded.bundlePath}'s dir remains`);

    await assert.rejects(async () => door.loadModule(brokenPath, {}));

    const leftover = [...loadDirs()].filter((name) => !existing.has(name));
    assert.deepStrictEqual(leftover, []);
  });
});
