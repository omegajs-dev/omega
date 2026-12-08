/**
 * The test/_init.js contract: an ES module whose default export is a factory
 * taking `{ projectRoot, ...factoryArgs }`, whose `setup` runs once per root,
 * in root order, and an InitHookError naming the file for every way a hook can
 * break, a `module.exports` hook included. Every scaffold and brand
 * `test/_init.js` in this repo loads through the same loader.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { loadInitHooks, runInitSetups, InitHookError } = require('../../src/test/init-hooks.js');
const { fixtureDir, tempPath, removeAll, runScenario, takeFile } = require('./_fixtures/helpers.js');

const PROJECT_ROOT = fixtureDir('init');
const REPO = path.join(__dirname, '..', '..', '..', '..');
const root = (name) => ({ dir: fixtureDir(path.join('init', name)), label: name });
const hookFile = (name) => path.join(fixtureDir(path.join('init', name)), '_init.js');

// A wrong-form refusal holds the file and the ES module form it must take.
function expectRefusal(t, error, file) {
  assert.ok(error instanceof InitHookError);
  assert.strictEqual(error.file, file);
  assert.ok(error.message.includes(file));
  assert.ok(error.message.includes('export default'));
}

// The test/ folder each framework scaffolds into a new target.
const SCAFFOLD_TEST_DIRS = [
  'packages/backend/src/defaults/test',
  'packages/desktop/src/defaults/test',
  'packages/extension/src/defaults/test',
  'packages/web/scaffold/test',
];

// Every brand target's test/ folder that carries an _init.js.
function brandTestDirs() {
  const dirs = [];
  const brands = path.join(REPO, 'brands');
  for (const brand of fs.readdirSync(brands)) {
    const targets = path.join(brands, brand, 'targets');
    if (!fs.existsSync(targets)) continue;
    for (const target of fs.readdirSync(targets)) {
      const dir = path.join(targets, target, 'test');
      if (fs.existsSync(path.join(dir, '_init.js'))) dirs.push(path.relative(REPO, dir));
    }
  }
  return dirs;
}

// The rejection reason of a run, or null when it resolved.
function rejectionOf(promise) {
  return promise.then(() => null, (error) => error);
}

describe('init hooks', () => {
  test('case-41 a root with no _init.js resolves to an empty list', async () => {
    const dir = tempPath('no-init');
    fs.mkdirSync(dir, { recursive: true });
    try {
      const hooks = await runInitSetups([{ dir, label: 'project' }], dir);
      assert.deepStrictEqual(hooks, []);
    } finally {
      removeAll(dir);
    }
  });

  test('case-42 a valid hook gets projectRoot plus factoryArgs, and setup runs once with the setupContext keys', async () => {
    const record = [];
    const hooks = await runInitSetups([root('valid')], PROJECT_ROOT, {
      factoryArgs: { record, flavor: 'vanilla' },
      setupContext: async () => ({ emulator: 'ready' }),
    });

    assert.strictEqual(hooks.length, 1);
    assert.strictEqual(hooks[0].file, hookFile('valid'));
    assert.deepStrictEqual(record, [
      { step: 'factory', keys: ['flavor', 'projectRoot', 'record'], projectRoot: PROJECT_ROOT, flavor: 'vanilla' },
      { step: 'setup', keys: ['emulator', 'projectRoot'], projectRoot: PROJECT_ROOT, emulator: 'ready' },
    ]);
  });

  test('case-43 an _init.js that throws on load rejects with an InitHookError naming the file', async () => {
    const error = await rejectionOf(runInitSetups([root('throws-on-load')], PROJECT_ROOT));

    assert.ok(error instanceof InitHookError);
    assert.strictEqual(error.file, hookFile('throws-on-load'));
  });

  test('a module.exports _init.js rejects with an InitHookError naming the file and the ES module form', async (t) => {
    const error = await rejectionOf(runInitSetups([root('commonjs')], PROJECT_ROOT));

    expectRefusal(t, error, hookFile('commonjs'));
    assert.ok(error.message.includes('export default (...) => ({ ... })'));
    assert.ok(!error.message.includes('async'), 'the hint never names an async factory');
  });

  test('a default export that is not a function gets the same refusal', async (t) => {
    const error = await rejectionOf(runInitSetups([root('non-function')], PROJECT_ROOT));

    expectRefusal(t, error, hookFile('non-function'));
  });

  test('case-44 a factory returning undefined rejects with an InitHookError', async () => {
    const error = await rejectionOf(runInitSetups([root('returns-undefined')], PROJECT_ROOT));

    assert.ok(error instanceof InitHookError);
    assert.strictEqual(error.file, hookFile('returns-undefined'));
  });

  test('an async factory rejects with an InitHookError saying it returned a promise, and setup never runs', async () => {
    const record = [];
    const error = await rejectionOf(runInitSetups([root('async-factory')], PROJECT_ROOT, { factoryArgs: { record } }));

    assert.ok(error instanceof InitHookError);
    assert.strictEqual(error.file, hookFile('async-factory'));
    assert.ok(error.message.includes(hookFile('async-factory')));
    assert.ok(error.message.includes('returned a promise'));
    assert.deepStrictEqual(record, []);
  });

  test('case-45 a setup that rejects gives an InitHookError carrying the cause', async () => {
    const error = await rejectionOf(runInitSetups([root('setup-rejects')], PROJECT_ROOT));

    assert.ok(error instanceof InitHookError);
    assert.strictEqual(error.file, hookFile('setup-rejects'));
    assert.ok(error.message.includes(hookFile('setup-rejects')));
    assert.ok(error.message.includes('setup rejected boom'));
  });

  test('case-46 two roots run their setups in root order', async () => {
    const forward = [];
    await runInitSetups([root('order-first'), root('order-second')], PROJECT_ROOT, { factoryArgs: { record: forward } });
    assert.deepStrictEqual(forward, ['first', 'second']);

    const reverse = [];
    await runInitSetups([root('order-second'), root('order-first')], PROJECT_ROOT, { factoryArgs: { record: reverse } });
    assert.deepStrictEqual(reverse, ['second', 'first']);
  });

  test('setupContext runs once, before the setups, whether or not any hook has a setup', async () => {
    const none = [];
    await runInitSetups([root('no-setup')], PROJECT_ROOT, {
      setupContext: async ({ hooks }) => {
        none.push(hooks.length);
        return {};
      },
    });
    assert.deepStrictEqual(none, [1]);

    const record = [];
    await runInitSetups([root('order-first'), root('order-second')], PROJECT_ROOT, {
      factoryArgs: { record },
      setupContext: async () => {
        record.push('context');
        return {};
      },
    });
    assert.deepStrictEqual(record, ['context', 'first', 'second']);
  });

  test('an ES module _init.js setup runs once before the suites on a desktop and an extension run', () => {
    for (const framework of ['desktop', 'extension']) {
      const out = tempPath(`init-setup-${framework}.txt`);
      const { result, error, output } = runScenario('init-setup', framework, { env: { FIXTURE_OUT: out } });
      const marker = takeFile(out);

      assert.strictEqual(error, null, `${framework}: ${output}`);
      assert.strictEqual(result.passed, 2, `${framework}: both suites read the marker`);
      assert.strictEqual(result.failed, 0, framework);
      assert.strictEqual(marker, 'setup\n', `${framework}: setup ran once`);
    }
  });

  test('every scaffold and brand test/_init.js in this repo loads through the loader', () => {
    const brandDirs = brandTestDirs();
    assert.strictEqual(brandDirs.length > 0, true, 'the brand targets carry _init.js files');

    for (const rel of [...SCAFFOLD_TEST_DIRS, ...brandDirs]) {
      const dir = path.join(REPO, rel);
      let hooks = null;
      let failure = null;
      try {
        hooks = loadInitHooks([{ dir, label: 'project' }], { projectRoot: path.dirname(dir), factoryArgs: { config: {} } });
      } catch (e) {
        failure = e;
      }

      assert.strictEqual(failure && failure.message, null, rel);
      assert.deepStrictEqual(hooks.map((hook) => hook.file), [path.join(dir, '_init.js')], rel);
    }
  });
});
