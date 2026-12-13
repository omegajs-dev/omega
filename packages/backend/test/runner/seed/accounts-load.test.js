/**
 * Test: `loadSeedAccounts`, the roster's supplier of the personas a project
 * declares in `test/_init.js`, read off disk by a functions process that never
 * ran the seed. PURE: file reads against a temp project, through devkit's
 * `loadInitHooks`, the loader the run itself uses: a factory gets
 * `{ projectRoot, config, omega }`, and a broken file is an `InitHookError`
 * naming it, which the palette serves as `{}`. The file is an ES module, and
 * one that loaded stays loaded for the process, so a re-read is proven only
 * for a file that never loaded (one that will not parse).
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { loadSeedAccounts } = require('../../../dist/test/seed.js');
const { loadInitHooks, InitHookError } = require('../../../dist/vendor/devkit/test/init-hooks.js');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');

// A project persona exactly as the extension point documents one: a palette
// label, so it is a persona a HUMAN switches to.
const PERSONA = { id: 'shop-owner', uid: '_test-shop-owner', email: '_test.shop-owner@{domain}', palette: 'Shop Owner', properties: {} };

const DECLARES_PERSONA = `export default () => (${JSON.stringify({ accounts: [PERSONA] })});\n`;
const WILL_NOT_PARSE = 'export default (\n';
const THROWS_WHEN_CALLED = 'export default () => { throw new Error(\'_init.js blew up\'); };\n';
// The arrow-body typo: a labelled block, so the factory returns undefined.
const RETURNS_NOTHING = 'export default (ctx) => { accounts: [] };\n';
// A persona that carries back what its factory was handed.
const ECHOES_ARGS = 'export default ({ projectRoot, config }) => ({ accounts: [{ id: \'echo\', projectRoot, brandId: config.brand.id }] });\n';
const THROWS_ON_LOAD = 'throw new Error(\'_init.js will not load\');\nexport default () => ({});\n';

// A temp project root: `test/_init.js` under it, and nothing else a project has.
const seedProject = (initSource) => writeTree({ 'test/_init.js': initSource }, 'omega-seed-accounts-');

describe('loadSeedAccounts reads a project\'s test/_init.js personas, and never caches a failed read', () => {
  // The wiring itself: the personas come from `<projectDir>/test/_init.js`.
  test('project-personas-load-from-the-project-dir', async () => {
    const projectDir = seedProject(DECLARES_PERSONA);
    const accounts = loadSeedAccounts({ projectDir });

    assert.deepStrictEqual(accounts['shop-owner'], PERSONA, 'The project\'s own persona must be loaded, keyed by its id');

    // One directory off (`<projectDir>/test` rather than `<projectDir>`) reads
    // nothing, and the framework declares no `test/_init.js` of its own, so the
    // whole answer is empty.
    assert.deepStrictEqual(loadSeedAccounts({ projectDir: path.join(projectDir, 'test') }), {}, 'A projectDir that holds no test/_init.js yields no accounts');
  });

  // The failure is not an answer: a file that will not parse is never cached,
  // so a fixed `_init.js` is read again on the next call.
  test('a-broken-init-is-re-read-once-it-is-fixed', async () => {
    const projectDir = seedProject(WILL_NOT_PARSE);

    assert.deepStrictEqual(loadSeedAccounts({ projectDir }), {}, 'A test/_init.js that will not parse loads no personas');

    jetpack.write(path.join(projectDir, 'test', '_init.js'), DECLARES_PERSONA);

    assert.deepStrictEqual(loadSeedAccounts({ projectDir })['shop-owner'], PERSONA, 'The next call re-reads the file the developer just fixed');
  });

  test('a-hook-whose-factory-throws-loads-no-personas', async () => {
    const projectDir = seedProject(THROWS_WHEN_CALLED);

    assert.deepStrictEqual(loadSeedAccounts({ projectDir }), {}, 'A test/_init.js whose hook throws loads no personas');
  });

  test('a-factory-that-returns-nothing-loads-no-personas', async () => {
    const projectDir = seedProject(RETURNS_NOTHING);

    assert.deepStrictEqual(loadSeedAccounts({ projectDir }), {}, 'A hook factory that returns no object loads no personas');
  });

  test('case-120-the-factory-gets-the-project-root-and-the-brand-config', async () => {
    const projectDir = seedProject(ECHOES_ARGS);
    const echo = loadSeedAccounts({ projectDir, config: { brand: { id: 'seed-brand' } } }).echo;

    assert.ok(echo, 'The factory\'s persona is loaded');
    assert.strictEqual(echo.projectRoot, projectDir, 'The factory is handed the project root');
    assert.strictEqual(echo.brandId, 'seed-brand', 'and the brand config');
  });

  test('case-120-an-init-that-throws-on-load-is-an-InitHookError-naming-the-file', async () => {
    const projectDir = seedProject(THROWS_ON_LOAD);
    const file = path.join(projectDir, 'test', '_init.js');
    const roots = [{ dir: path.join(projectDir, 'test'), label: 'project' }];

    assert.throws(
      () => loadInitHooks(roots, { projectRoot: projectDir, factoryArgs: { config: {}, omega: null, ctx: null } }),
      { name: 'InitHookError', file },
      'The run\'s loader refuses the file by name',
    );
    assert.throws(() => loadInitHooks(roots, { projectRoot: projectDir }), InitHookError);
    assert.deepStrictEqual(loadSeedAccounts({ projectDir }), {}, 'The palette serves no personas for it');
  });
});
