/**
 * runScopes: the one entry every verb runs its chosen scopes through, brand in
 * the target's root and framework in the framework's own root, a path read
 * against each scope's `test/`: the paths checked, the verb's prepare awaited
 * once, each scope's `test/_init.js` setup, then the runs. Each case calls it in
 * a node of its own, started in a scratch target beside a scratch framework
 * root, and reads the record its steps and cases append to.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, run, mkTmp, writeTree, verbEnv } = require('@omega.js/devkit/test');
const { TARGET_ROOT_ENV } = require('@omega.js/devkit/test/run-kit');
const { RUN_FACTS_ENV } = require('@omega.js/devkit/test/run-facts');
const { noMatchMessage } = require('@omega.js/devkit/test/scope');

const RUN_KIT = require.resolve('@omega.js/devkit/test/run-kit');
const KIT_DOOR = require.resolve('workkit-core/test');

// The env var a case's prepare hands every suite, set in no process of this run.
const HANDED = 'OMEGA_RUN_SCOPES_HANDED';

/**
 * A suite whose every case appends `{ scope, name, targetRoot, handed, facts }` to
 * `record`: the target root as the env var the framework scope hands it, the var a
 * prepare hands, and the run's facts; `fail` fails each case.
 * @param {string} scope - Which root the file sits in
 * @param {string[]} names - Its case names
 * @param {string} record - The record file
 * @param {boolean} [fail] - Whether each case fails after recording
 * @returns {string}
 */
const recordSuite = (scope, names, record, fail = false) => `const fs = require('node:fs');
const assert = require('node:assert/strict');
const { test } = require(${JSON.stringify(KIT_DOOR)});
${names.map((name) => `test(${JSON.stringify(name)}, () => {
  const facts = process.env.${RUN_FACTS_ENV} ? JSON.parse(fs.readFileSync(process.env.${RUN_FACTS_ENV}, 'utf8')) : null;
  const entry = { scope: ${JSON.stringify(scope)}, name: ${JSON.stringify(name)}, targetRoot: process.env[${JSON.stringify(TARGET_ROOT_ENV)}] ?? null, handed: process.env.${HANDED} ?? null, facts };
  fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify(entry) + '\\n');
  ${fail ? "assert.fail('this suite fails');" : ''}
});`).join('\n')}
`;

/**
 * A scope's `test/_init.js` whose setup appends `{ step: 'setup', label }` to `record`, or throws.
 * @param {string} label - Which root the hook sits in
 * @param {string} record - The record file
 * @param {boolean} [throws] - Whether its setup throws
 * @returns {string}
 */
const initHook = (label, record, throws = false) => `import fs from 'node:fs';

export default () => ({
  async setup() {
    ${throws ? "throw new Error('the setup exploded');" : `fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ step: 'setup', label: ${JSON.stringify(label)} }) + '\\n');`}
  },
});
`;

/**
 * A scratch target and a scratch framework root, each with a top suite and one
 * under `test/area/`, and the record their cases append to.
 * @param {{brandFails?: boolean, frameworkFails?: boolean, init?: boolean, initThrows?: boolean, brandEmpty?: boolean}} [options] - Which scope's
 *   top suite fails, whether each root carries a `test/_init.js` and whether the target's throws, and whether the target's `test/` holds no suite
 * @returns {{targetRoot: string, frameworkRoot: string, record: string}}
 */
function world({ brandFails = false, frameworkFails = false, init = false, initThrows = false, brandEmpty = false } = {}) {
  const record = path.join(mkTmp('omega-run-scopes-record-'), 'record');
  const targetRoot = writeTree({
    ...(brandEmpty ? { 'test/README.md': 'no suites here\n' } : {
      'test/brand.test.js': recordSuite('brand', ['brand alpha', 'brand beta'], record, brandFails),
      'test/area/brand-area.test.js': recordSuite('brand', ['brand area'], record),
    }),
    ...(init || initThrows ? { 'test/_init.js': initHook('brand', record, initThrows) } : {}),
  }, 'omega-run-scopes-target-');
  const frameworkRoot = writeTree({
    'test/framework.test.js': recordSuite('framework', ['framework alpha', 'framework beta'], record, frameworkFails),
    'test/area/framework-area.test.js': recordSuite('framework', ['framework area'], record),
    ...(init ? { 'test/_init.js': initHook('framework', record) } : {}),
  }, 'omega-run-scopes-framework-');
  return { targetRoot, frameworkRoot, record };
}

/**
 * Call runScopes over `at`'s two roots in a node started in `cwd` (the target by
 * default), its answer as that node's exit code, its log lines on that node's
 * output. `prepare` is the source of the verb's hook; in it `record(entry)`
 * appends to the world's record.
 * @param {{targetRoot: string, frameworkRoot: string, record: string}} at - The world
 * @param {{scope: string, own?: boolean, paths?: string[], filter?: string|null, prepare?: string|null, cwd?: string}} options - What the verb read off its argv, its prepare, and where it runs
 * @returns {{status: number|null, output: string, ran: object[]}}
 */
function callRunScopes(at, { scope, own = false, paths = [], filter = null, prepare = null, cwd = at.targetRoot }) {
  const handed = { scope, own, targetRoot: at.targetRoot, frameworkRoot: at.frameworkRoot, paths, filter, pool: 1 };
  const call = `const record = (entry) => require('node:fs').appendFileSync(${JSON.stringify(at.record)}, JSON.stringify(entry) + '\\n');
require(${JSON.stringify(RUN_KIT)}).runScopes({ ...${JSON.stringify(handed)}, env: process.env, log: (line) => console.log(line), error: (line) => console.error(line)${prepare === null ? '' : `, prepare: ${prepare}`} })
  .then((code) => { process.exitCode = code; });`;
  const result = run(process.execPath, ['-e', call], { cwd, env: verbEnv() });
  const ran = fs.existsSync(at.record) ? fs.readFileSync(at.record, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  return { status: result.status, output: stripVTControlCharacters(result.output), ran };
}

const names = (ran, scope) => ran.filter((entry) => entry.scope === scope).map((entry) => entry.name).sort();

// The record's steps and suites in order: `prepare`, `setup <label>`, `done`, and `suite <scope>` once per scope.
const steps = (ran) => ran.reduce((order, entry) => {
  const step = entry.step === undefined ? `suite ${entry.scope}` : [entry.step, entry.label].filter(Boolean).join(' ');
  return order[order.length - 1] === step && step.startsWith('suite') ? order : [...order, step];
}, []);

// A prepare that records its call and the scopes it was handed, and answers `answer`'s source.
const recordingPrepare = (answer = '{}') => `async (runs) => { record({ step: 'prepare', scopes: runs.map((each) => each.scope) }); return ${answer}; }`;

describe('runScopes', () => {
  test('the brand scope runs only the target\'s own suites, never a framework suite', () => {
    const { status, output, ran } = callRunScopes(world(), { scope: 'brand' });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha', 'brand area', 'brand beta'], output);
    assert.deepStrictEqual(names(ran, 'framework'), [], output);
  });

  test('the framework scope runs the framework\'s suites, each handed the target\'s root, and no brand suite', () => {
    const at = world();
    const { status, output, ran } = callRunScopes(at, { scope: 'framework' });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(names(ran, 'framework'), ['framework alpha', 'framework area', 'framework beta'], output);
    assert.deepStrictEqual(names(ran, 'brand'), [], output);
    for (const entry of ran) {
      assert.notStrictEqual(entry.targetRoot, null, `${entry.name} was handed no target root`);
      assert.strictEqual(fs.realpathSync(entry.targetRoot), fs.realpathSync(at.targetRoot), entry.name);
    }
  });

  test('the all scope runs every brand suite, then every framework suite, and a green pair answers 0', () => {
    const { status, output, ran } = callRunScopes(world(), { scope: 'all' });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha', 'brand area', 'brand beta'], output);
    assert.deepStrictEqual(names(ran, 'framework'), ['framework alpha', 'framework area', 'framework beta'], output);
    const scopes = ran.map((entry) => entry.scope);
    assert.ok(scopes.lastIndexOf('brand') < scopes.indexOf('framework'), `brand ran first: ${scopes.join(', ')}`);
  });

  test('the all scope answers non-zero when the brand fails, and when the framework fails', () => {
    for (const [failing, scope] of [[{ brandFails: true }, 'brand'], [{ frameworkFails: true }, 'framework']]) {
      const { status, output, ran } = callRunScopes(world(failing), { scope: 'all' });
      assert.ok(names(ran, scope).includes(`${scope} alpha`), `the failing ${scope} suite ran\n${output}`);
      assert.notStrictEqual(status, 0, `${scope} failed\n${output}`);
    }
  });

  test('the framework scope with a path runs only that framework file or folder', () => {
    const folder = callRunScopes(world(), { scope: 'framework', paths: ['area'] });
    assert.strictEqual(folder.status, 0, folder.output);
    assert.deepStrictEqual(names(folder.ran, 'framework'), ['framework area'], folder.output);
    assert.deepStrictEqual(names(folder.ran, 'brand'), [], folder.output);

    const file = callRunScopes(world(), { scope: 'framework', paths: ['framework.test.js'] });
    assert.strictEqual(file.status, 0, file.output);
    assert.deepStrictEqual(names(file.ran, 'framework'), ['framework alpha', 'framework beta'], file.output);
  });

  test('a path that matches nothing in the chosen scopes fails naming it, and no suite runs', () => {
    for (const scope of ['framework', 'all']) {
      const { status, output, ran } = callRunScopes(world(), { scope, paths: ['nope.test.js'] });
      assert.notStrictEqual(status, 0, `${scope}\n${output}`);
      assert.ok(output.includes(noMatchMessage('nope.test.js')), `${scope}: the run names the path\n${output}`);
      assert.deepStrictEqual(ran, [], `${scope}: no suite ran`);
    }
  });

  test('under the all scope, a path only the target carries runs there, and the framework runs nothing', () => {
    const { status, output, ran } = callRunScopes(world(), { scope: 'all', paths: ['brand.test.js'] });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha', 'brand beta'], output);
    assert.deepStrictEqual(names(ran, 'framework'), [], output);
  });

  test('a filter runs only the matching cases, in every chosen scope', () => {
    const { status, output, ran } = callRunScopes(world(), { scope: 'all', filter: 'alpha' });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha'], output);
    assert.deepStrictEqual(names(ran, 'framework'), ['framework alpha'], output);
  });

  test('a scope whose test/ holds no suites prints its line and runs nothing there, and the run counts only what ran', () => {
    const both = callRunScopes(world({ brandEmpty: true }), { scope: 'all' });
    assert.strictEqual(both.status, 0, both.output);
    assert.match(both.output, /The brand scope holds no suites under .*: nothing ran there\./, both.output);
    assert.deepStrictEqual(names(both.ran, 'framework'), ['framework alpha', 'framework area', 'framework beta'], both.output);

    const alone = callRunScopes(world({ brandEmpty: true }), { scope: 'brand' });
    assert.strictEqual(alone.status, 0, alone.output);
    assert.match(alone.output, /The brand scope holds no suites under .*: nothing ran there\./, alone.output);
    assert.deepStrictEqual(alone.ran, [], alone.output);
  });
});

describe('runScopes: the verb\'s once-per-run work', () => {
  test('the verb\'s prepare runs once after the path check, then each chosen scope\'s _init.js setup in run order, then the scopes', () => {
    const { status, output, ran } = callRunScopes(world({ init: true }), { scope: 'all', prepare: recordingPrepare() });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(steps(ran), ['prepare', 'setup brand', 'setup framework', 'suite brand', 'suite framework'], output);
    assert.deepStrictEqual(ran[0].scopes, ['brand', 'framework'], 'prepare is handed the planned runs');
  });

  test('only a chosen scope\'s _init.js sets up', () => {
    const { status, output, ran } = callRunScopes(world({ init: true }), { scope: 'framework', prepare: recordingPrepare() });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(steps(ran), ['prepare', 'setup framework', 'suite framework'], output);
  });

  test('a path that matches nothing ends the run before the prepare', () => {
    const { status, output, ran } = callRunScopes(world({ init: true }), { scope: 'all', paths: ['nope.test.js'], prepare: recordingPrepare() });

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes(noMatchMessage('nope.test.js')), output);
    assert.deepStrictEqual(ran, [], `nothing prepared, set up or ran\n${output}`);
  });

  test('a prepare that answers an exit code ends the run on it: no setup, no suite', () => {
    const { status, output, ran } = callRunScopes(world({ init: true }), { scope: 'all', prepare: recordingPrepare('{ exitCode: 7 }') });

    assert.strictEqual(status, 7, output);
    assert.deepStrictEqual(steps(ran), ['prepare'], output);
  });

  test('the prepare\'s env and facts reach every suite, its runs replace the planned ones, and its done runs once after them', () => {
    const at = world();
    const answer = `{ env: { ${HANDED}: 'from prepare' }, facts: { built: 'yes' }, runs: runs.map((each) => ({ ...each, paths: ['test/area'] })), done: async () => record({ step: 'done' }) }`;
    const { status, output, ran } = callRunScopes(at, { scope: 'all', prepare: recordingPrepare(answer) });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(steps(ran), ['prepare', 'suite brand', 'suite framework', 'done'], output);
    assert.deepStrictEqual(names(ran, 'brand'), ['brand area'], output);
    assert.deepStrictEqual(names(ran, 'framework'), ['framework area'], output);
    for (const entry of ran.filter((each) => each.name)) {
      assert.strictEqual(entry.handed, 'from prepare', entry.name);
      assert.deepStrictEqual(entry.facts, { built: 'yes' }, entry.name);
    }
  });

  test('a setup that throws names its file, runs no suite, answers 1, and the prepare\'s done still runs', () => {
    const at = world({ initThrows: true });
    const { status, output, ran } = callRunScopes(at, { scope: 'brand', prepare: recordingPrepare('{ done: () => record({ step: \'done\' }) }') });

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes(path.join(at.targetRoot, 'test', '_init.js')), output);
    assert.ok(output.includes('the setup exploded'), output);
    assert.deepStrictEqual(steps(ran), ['prepare', 'done'], output);
  });

  test('a prepare\'s own setup replaces the _init.js setups, handed each scope\'s test/ folder: its facts reach the suites, its exit code ends the run', () => {
    const at = world({ init: true });
    const setup = (answer) => recordingPrepare(`{ setup: async (roots) => { record({ step: 'own setup', label: roots.map((each) => each.label + ' ' + each.dir).join(', ') }); return ${answer}; } }`);

    const green = callRunScopes(at, { scope: 'all', prepare: setup("{ facts: { seeded: 'once' } }") });
    assert.strictEqual(green.status, 0, green.output);
    assert.deepStrictEqual(green.ran.filter((each) => each.step === 'own setup').map((each) => each.label), [`brand ${path.join(at.targetRoot, 'test')}, framework ${path.join(at.frameworkRoot, 'test')}`]);
    assert.ok(!green.ran.some((each) => each.step === 'setup'), `no _init.js setup ran\n${green.output}`);
    for (const entry of green.ran.filter((each) => each.name)) assert.deepStrictEqual(entry.facts, { seeded: 'once' }, entry.name);

    const red = callRunScopes(world(), { scope: 'all', prepare: setup('{ exitCode: 1 }') });
    assert.strictEqual(red.status, 1, red.output);
    assert.deepStrictEqual(names(red.ran, 'brand').concat(names(red.ran, 'framework')), [], red.output);
  });

  test('a package\'s own run is the framework scope whatever scope it is handed, its paths read from the cwd, the target root handed on', () => {
    const at = world();
    const { status, output, ran } = callRunScopes(at, { scope: 'brand', own: true, paths: [path.join('test', 'area')], cwd: at.frameworkRoot });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(names(ran, 'framework'), ['framework area'], output);
    assert.deepStrictEqual(names(ran, 'brand'), [], output);
    assert.strictEqual(fs.realpathSync(ran[0].targetRoot), fs.realpathSync(at.targetRoot));
  });
});
