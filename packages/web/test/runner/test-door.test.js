/**
 * The test door's own words on `@omega.js/web/test`. `require(name)` answers web's
 * own copy of a framework dependency, the twin of the backend's `omega.require`.
 * `casePage` and `loadModule(path, browser)` bundle a page module with web's own
 * aliases: the first runs it in a real page, the second in Node over the objects
 * it is passed, told apart here by name alone.
 *
 * The page fixtures live in a temp consumer tree, ESM as a brand's
 * `src/assets/js/pages/*.js` are, importing a real core lib through
 * `__main_assets__/` and the runtime through `@omega.js/web/runtime`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, PAGE_CONFIG } = require('@omega.js/web/test');
const devkitDoor = require('../../dist/vendor/devkit/test/index.mjs');
const door = require('../../dist/test/index.mjs');

const { WEB } = require('../lib/web-target.js');
const DOOR = path.join(WEB, 'dist', 'test', 'index.mjs');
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

// Throws while it evaluates, naming the bundle file it was required from.
const THROWING_SOURCE = `export const ran = true;
throw new Error(__filename);
`;

// Asks for its chunk as it loads; the chunk evaluates after the load answered.
const LATE_SOURCE = `export const chunk = import('./late-chunk.js');
`;
const LATE_CHUNK_SOURCE = `import omega from '@omega.js/web/runtime';

export const runtime = omega;
export const seenDocument = globalThis.document;
`;

const FORM_MANAGER = '@omega.js/client/modules/form-manager.js';
const FORM_SOURCE = `import { FormManager } from '${FORM_MANAGER}';

export { FormManager };
`;

let root = null;
let pagePath = null;
let throwingPath = null;
let formPath = null;
let latePath = null;

/** Assert a bundle file sat in a load dir of its own, and that the dir is gone. */
function assertDirGone(bundlePath) {
  const dir = path.dirname(bundlePath);

  assert.ok(path.basename(dir).startsWith(LOAD_PREFIX), `${bundlePath} landed in a load dir`);
  assert.strictEqual(fs.existsSync(dir), false, `${dir} remains`);
}

describe('web test door: require and loadModule', () => {
  before(() => {
    root = mkTmp('omega-test-door-');
    const pagesDir = path.join(root, 'src', 'assets', 'js', 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    pagePath = path.join(pagesDir, 'page.js');
    throwingPath = path.join(pagesDir, 'throwing.js');
    formPath = path.join(pagesDir, 'form.js');
    fs.writeFileSync(pagePath, PAGE_SOURCE);
    fs.writeFileSync(throwingPath, THROWING_SOURCE);
    fs.writeFileSync(formPath, FORM_SOURCE);
    latePath = path.join(pagesDir, 'late.js');
    fs.writeFileSync(latePath, LATE_SOURCE);
    fs.writeFileSync(path.join(pagesDir, 'late-chunk.js'), LATE_CHUNK_SOURCE);
  });

  test("the door passes on every one of devkit's door exports as it is but the wrapped words, and adds its own", () => {
    const changed = Object.keys(devkitDoor).filter((name) => door[name] !== devkitDoor[name]).sort();
    const added = Object.keys(door).filter((name) => !(name in devkitDoor)).sort();
    assert.deepStrictEqual(changed, ['before', 'beforeEach', 'it', 'test']);
    assert.deepStrictEqual(added, ['PAGE_CONFIG', 'casePage', 'loadModule', 'require', 'smokeCases']);
  });

  test("require('esbuild') answers web's own copy, even for a brand with no esbuild", () => {
    const webRequire = createRequire(path.join(WEB, 'package.json'));
    assert.strictEqual(door.require('esbuild'), webRequire('esbuild'));

    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    // On stderr: the door hangs the hooks of casePage, so Node's test report has the child's stdout.
    const child = spawnSync(process.execPath, [
      '-e',
      `process.stderr.write(require(${JSON.stringify(DOOR)}).require('esbuild').version)`,
    ], { cwd: empty, encoding: 'utf8' });

    assert.strictEqual(child.stderr, webRequire('esbuild').version);
    assert.strictEqual(child.status, 0);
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

  test('work a module starts later, a dynamic import, sees the omega and document its load was passed', async () => {
    const omega = { name: 'late-omega' };
    const document = { name: 'late-document' };
    const loaded = await door.loadModule(latePath, { omega, document });
    const chunk = await loaded.chunk;

    assert.strictEqual(chunk.runtime, omega);
    assert.strictEqual(chunk.seenDocument, document);
  });

  // A pair of cases: the first loads twice, the second reads what its end left behind.
  describe('the globals a case with two loads leaves', () => {
    const prior = { name: 'prior-window' };

    before(() => {
      assert.strictEqual('document' in globalThis, false, 'precondition: no document global');
      globalThis.window = prior;
    });
    after(() => { delete globalThis.window; });

    test('each load sees its own document and window', async () => {
      for (const name of ['first', 'second']) {
        const document = { name: `${name}-document` };
        const window = { name: `${name}-window` };
        const loaded = await door.loadModule(pagePath, { document, window });

        assert.strictEqual(loaded.seenDocument, document);
        assert.strictEqual(loaded.seenWindow, window);
      }
    });

    test('the next case finds the real ones: an absent document absent, the prior window back', () => {
      assert.strictEqual('document' in globalThis, false);
      assert.strictEqual(globalThis.window, prior);
    });
  });

  // A pair of cases: the first ends under its load, the second reads how each load of the ended case went.
  describe('a load whose case has ended', () => {
    const refusal = (load) => load.then(() => 'loaded', (error) => error.message);
    let outlived;
    let inEndedCase;

    test('starts a load it does not await', () => {
      // Stubs no other load has, so the bundle is still to build when this case ends.
      outlived = refusal(door.loadModule(pagePath, { document: {}, window: {} }, { stubs: { 'never-imported': '' } }));
      inEndedCase = AsyncLocalStorage.snapshot();
    });

    test('is refused and sets no global, the one it started and one its late work makes', async () => {
      const late = refusal(inEndedCase(() => door.loadModule(pagePath, { document: {}, window: {} })));

      for (const load of [outlived, late]) assert.match(await load, /the test case ended before .*page\.js loaded/);
      assert.strictEqual('document' in globalThis, false);
      assert.strictEqual('window' in globalThis, false);
    });
  });

  test("loadModule's stubs answer the module's import of that exact path with the stub's source", async () => {
    const loaded = await door.loadModule(formPath, {}, {
      stubs: { [FORM_MANAGER]: 'export class FormManager {}' },
    });

    assert.strictEqual(typeof loaded.FormManager, 'function');
    assert.strictEqual(loaded.FormManager.name, 'FormManager');
    assert.deepStrictEqual(Object.getOwnPropertyNames(loaded.FormManager.prototype), ['constructor']);
  });

  test("with no stubs, the import answers the client's real FormManager, after a stubbed load too", async () => {
    await door.loadModule(formPath, {}, { stubs: { [FORM_MANAGER]: 'export class FormManager {}' } });

    for (const loaded of [await door.loadModule(formPath, {}), await door.loadModule(formPath, {}, {})]) {
      assert.strictEqual(loaded.FormManager.name, 'FormManager');
      assert.strictEqual(typeof loaded.FormManager.prototype.on, 'function');
      assert.strictEqual(typeof loaded.FormManager.prototype.throwFieldErrors, 'function');
    }
  });

  test('two loads of the same path answer two distinct module objects', async () => {
    const first = await door.loadModule(pagePath, {});
    const second = await door.loadModule(pagePath, {});

    assert.notStrictEqual(first, second);
    assert.notStrictEqual(first.token, second.token);
  });

  test('the temp dir the bundle landed in is gone after the call, when the module loads and when it throws', async () => {
    const loaded = await door.loadModule(pagePath, {});
    assert.strictEqual(typeof loaded.bundlePath, 'string', 'the bundle was required from a file');
    assertDirGone(loaded.bundlePath);

    await assert.rejects(door.loadModule(throwingPath, {}), (error) => {
      assertDirGone(error.message);
      return true;
    });
  });

  test('casePage runs the module in a real page, over the same aliases and the one real runtime', async () => {
    const { load, call } = await door.casePage();
    await load({ page: pagePath });
    const seen = await call(async ({ page, omega }, config) => {
      await omega.initialize(config);
      return {
        runtime: page.runtime === omega,
        lib: page.lib('a.png 1x', (url) => `/cdn/${url}`),
        document: page.seenDocument === document,
        motion: omega.motion === window.__omegaMotion,
      };
    }, PAGE_CONFIG);

    assert.deepStrictEqual(seen, { runtime: true, lib: '/cdn/a.png 1x', document: true, motion: true });
  });
});
