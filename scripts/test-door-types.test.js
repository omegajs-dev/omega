/**
 * The types each test door ships (`src/test/index.d.mts`): they declare every word
 * the door hands out and no other, and in a brand's plain JavaScript suite, over the
 * frameworks as npm would install them, they check each call and name no private package.
 * Run: npm test -- scripts/test-door-types.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, before, run, writeTree } = require('@omega.js/devkit/test');
const { resolvePackageDir } = require('@omega.js/devkit/local');
const { packedBrand } = require('@omega.js/devkit/test/packed-brand');
const { scanTree } = require('./private-refs.js');

const ROOT = path.join(__dirname, '..');
const TSC = path.join(resolvePackageDir('typescript', ROOT), 'bin', 'tsc');
// The frameworks that publish a test door; devkit, the sixth, ships inside each.
const FRAMEWORKS = ['backend', 'desktop', 'extension', 'manager', 'web'];

// Every word used as a suite uses it, the five doors each under its own name. The
// compiler reads this text and nothing runs it, so its `withEnv` is there for its
// types and changes no environment.
const SUITE = `
web.describe('a suite', () => {
  web.test('a case', async (t) => {
    const loaded = await web.loadModule('page.js', { omega: {}, window: {} }, { stubs: { 'a.js': '' } });
    await t.waitFor(() => loaded.ready());
    web.assertSuccess(await web.withEnv({ KEY: 'value' }, async () => ({ success: true })));
    web.require('esbuild');
    await web.happensWithin(t, () => [1].includes(1), { timeout: 10 });
    web.captureWrites(t).writers.stdout.mock.callCount();
  });

  desktop.inApp('main', ({ test, after, steps, omega, scratchDir }) => {
    const step = steps();
    after(() => omega.storage.clear());
    test('a step', step(async (t) => { t.skip('no'); return 3; }), (value) => value.toFixed());
    test('a folder', () => scratchDir(), (value) => value.trim());
  });
  desktop.inApp('main', {}, ({ test }) => { test('a case', () => true); });
  desktop.inApp('boot', { view: 'main' }, ({ test, page, waitFor }) => {
    test('a title', { timeout: 1000 }, () => waitFor(() => page.document.title), (value) => value.trim());
  });

  extension.inApp('view', { context: 'options' }, ({ test, thrownBy }) => {
    test('a message', () => thrownBy(() => { throw new Error('no'); }), (value) => value?.trim());
  });
  extension.test('the popup', { skip: extension.fixtureOnly() }, async () => {
    const { page, worker, id } = await extension.extension();
    const width = await extension.callPage(await page(), (scale) => window.innerWidth * scale, 2);
    width.toFixed();
    await extension.evaluateInWorker(await worker(), id, 'chrome.runtime.id');
  });

  backend.test('a route', async () => {
    const { http, firestore, admin, rules } = await backend.emulator();
    backend.assertError(await http.as('none').post('notes', { text: 'hi' }), 401);
    await firestore.collection('notes').doc('one').get();
    await rules?.expectFailure(rules.asAccount('basic').doc('notes/one').get());
    await admin.auth().getUser('uid');
  });

  manager.test('the stack', { timeout: manager.E2E_CASE_TIMEOUT, skip: manager.e2eSkipReason(process.env) }, async () => {
    const harness = new manager.E2eHarness('.');
    await harness.boot();
    await harness.preparePage(await (await harness.launchBrowser()).newPage());
  });
});
`;

// One wrong call a line, below the line each door is named on.
const WRONG_CALLS = [
  'web.loadModule(42);',
  "web.loadModule('page.js', { dom: {} });",
  "desktop.inApp('window', () => {});",
  "desktop.inApp('main', { view: 'main' }, () => {});",
  "extension.inApp('view', { context: 'page' }, () => {});",
  "extension.inApp('boot', () => {});",
];

// The line naming every framework's door, as a CommonJS suite and as an ES one.
const required = FRAMEWORKS.map((name) => `const ${name} = require('@omega.js/${name}/test');`).join(' ');
const imported = FRAMEWORKS.map((name) => `import * as ${name} from '@omega.js/${name}/test';`).join(' ');

/**
 * Type-check `root`'s files as an editor does JavaScript under `checkJs`, and answer each error's line.
 * Node's types come from this repo: a brand has its own copy.
 */
function typeErrors(root, files) {
  fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      module: 'nodenext', target: 'esnext', strict: true, noEmit: true, allowJs: true, checkJs: true, types: ['node'], typeRoots: [path.join(ROOT, 'node_modules', '@types')],
    },
    files,
  }));
  const { output } = run(process.execPath, [TSC, '-p', 'tsconfig.json', '--pretty', 'false'], { cwd: root });
  return stripVTControlCharacters(output).split('\n').filter((line) => line.includes('error TS'));
}

describe('the test doors\' types', () => {
  test('each door\'s types declare every word it hands out at run time, and no other', () => {
    const files = Object.fromEntries(['devkit', ...FRAMEWORKS].map((name) => {
      const door = path.join(ROOT, 'packages', name, 'src', 'test', 'index.mjs');
      const handed = Object.keys(require(door)).map((word) => JSON.stringify(word)).join(' | ');
      return [`${name}.ts`, [
        `import * as door from ${JSON.stringify(door)};`,
        `type Handed = ${handed};`,
        'export const undeclared: Record<Exclude<Handed, keyof typeof door>, never> = {};',
        'export const neverHanded: Record<Exclude<keyof typeof door, Handed>, never> = {};',
      ].join('\n')];
    }));
    const root = writeTree(files, 'omega-door-words-');

    assert.deepStrictEqual(typeErrors(root, Object.keys(files)), []);
  });

  describe('in a brand with the packed frameworks installed', () => {
    let root;
    before(() => {
      root = packedBrand({
        'good.test.js': `${required}${SUITE}`,
        'good.test.mjs': `${imported}${SUITE}`,
        'bad.test.js': [required, ...WRONG_CALLS].join('\n'),
        'bad.test.mjs': [imported, ...WRONG_CALLS].join('\n'),
      }, 'omega-door-types-', FRAMEWORKS.map((name) => path.join(ROOT, 'packages', name)));
    });

    test('a suite using each door checks clean, with require and with import', () => {
      assert.deepStrictEqual(typeErrors(root, ['good.test.js', 'good.test.mjs']), []);
    });

    test('every wrong argument to loadModule and to inApp is an error, with require and with import', () => {
      for (const file of ['bad.test.js', 'bad.test.mjs']) {
        const lines = typeErrors(root, [file]).map((error) => Number(error.match(/^bad\.test\.m?js\((\d+),/)?.[1]));
        assert.deepStrictEqual([...new Set(lines)], WRONG_CALLS.map((call, index) => index + 2), file);
      }
    });

    test('no framework names a private package, its declaration files included', () => {
      for (const framework of FRAMEWORKS) {
        assert.deepStrictEqual(scanTree(path.join(root, 'node_modules', '@omega.js', framework)).hits, [], framework);
      }
    });
  });
});
