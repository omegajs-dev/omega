/**
 * runScopes: the one entry every verb runs its chosen scopes through, brand in
 * the target's root and framework in the framework's own root, a typed path read
 * from the folder the run starts in: the paths checked, the verb's prepare
 * awaited once, each scope's `test/_init.js` setup, then the runs. Each case
 * calls it in a node of its own, started in a scratch target with a scratch
 * framework in its `node_modules`, and reads the record its steps and cases append to.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, run, mkTmp, writeTree, writeLinkedTree, verbEnv } = require('@omega.js/devkit/test');
const { TARGET_ROOT_ENV } = require('@omega.js/devkit/test/run-kit');
const { RUN_FACTS_ENV } = require('@omega.js/devkit/test/run-facts');
const { FANOUT_ENV, NO_MATCH_EXIT_CODE } = require('@omega.js/devkit/test/scope');
const { typedFromEnv } = require('@omega.js/devkit/typed-path');

const RUN_KIT = require.resolve('@omega.js/devkit/test/run-kit');
const KIT_DOOR = require.resolve('workkit-core/test');

// The env var a case's prepare hands every suite, set in no process of this run.
const HANDED = 'OMEGA_RUN_SCOPES_HANDED';

// The scratch framework's package name, the folder a target holds it at, and the two ways an install puts it there.
const FRAMEWORK = '@omega.js/framework';
const INSTALLED = `node_modules/${FRAMEWORK}`;
const INSTALLS = ['link', 'folder'];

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
 * A scratch target with a scratch framework installed in it, each with a top suite
 * and one under `test/area/`, and the record their cases append to.
 * @param {{brandFails?: boolean, frameworkFails?: boolean, init?: boolean, initThrows?: boolean, brandEmpty?: boolean, install?: 'link'|'folder'}} [options] - Which
 *   scope's top suite fails, whether each root carries a `test/_init.js` and whether the target's throws, whether the target's `test/` holds no suite,
 *   and whether `node_modules` links the framework or holds it as a real folder
 * @returns {{targetRoot: string, frameworkRoot: string, record: string}}
 */
function world({ brandFails = false, frameworkFails = false, init = false, initThrows = false, brandEmpty = false, install = 'link' } = {}) {
  const record = path.join(mkTmp('omega-run-scopes-record-'), 'record');
  const targetFiles = {
    ...(brandEmpty ? { 'test/README.md': 'no suites here\n' } : {
      'test/brand.test.js': recordSuite('brand', ['brand alpha', 'brand beta'], record, brandFails),
      'test/area/brand-area.test.js': recordSuite('brand', ['brand area'], record),
    }),
    ...(init || initThrows ? { 'test/_init.js': initHook('brand', record, initThrows) } : {}),
  };
  const frameworkFiles = {
    'test/framework.test.js': recordSuite('framework', ['framework alpha', 'framework beta'], record, frameworkFails),
    'test/area/framework-area.test.js': recordSuite('framework', ['framework area'], record),
    ...(init ? { 'test/_init.js': initHook('framework', record) } : {}),
  };

  if (install === 'folder') {
    const installed = Object.fromEntries(Object.entries(frameworkFiles).map(([file, source]) => [`${INSTALLED}/${file}`, source]));
    const targetRoot = writeTree({ ...targetFiles, ...installed }, 'omega-run-scopes-target-');
    return { targetRoot, frameworkRoot: path.join(targetRoot, INSTALLED), record };
  }
  const frameworkRoot = writeTree(frameworkFiles, 'omega-run-scopes-framework-');
  return { targetRoot: writeLinkedTree(targetFiles, 'omega-run-scopes-target-', { [FRAMEWORK]: frameworkRoot }), frameworkRoot, record };
}

/**
 * Call runScopes over `at`'s two roots in a node started in `cwd` (the target by
 * default), its answer as that node's exit code, its log lines on that node's
 * output. `prepare` is the source of the verb's hook; in it `record(entry)`
 * appends to the world's record.
 * @param {{targetRoot: string, frameworkRoot: string, record: string}} at - The world
 * @param {{scope: string, own?: boolean, paths?: string[], filter?: string|null, prepare?: string|null, cwd?: string, typedIn?: string, env?: object, handedEnv?: object}} options - What
 *   the verb read off its argv, its prepare, where it runs, the folder its command was typed in, vars over its process's env, and how the env it
 *   hands runScopes differs from that one (null removes a name)
 * @returns {{status: number|null, output: string, stderr: string, ran: object[]}}
 */
function callRunScopes(at, { scope, own = false, paths = [], filter = null, prepare = null, cwd = at.targetRoot, typedIn = cwd, env = {}, handedEnv = {} }) {
  const handed = { scope, own, targetRoot: at.targetRoot, frameworkRoot: at.frameworkRoot, paths, filter, pool: 1 };
  const call = `const env = { ...process.env };
for (const [name, value] of Object.entries(${JSON.stringify(handedEnv)})) value === null ? delete env[name] : env[name] = value;
const record = (entry) => require('node:fs').appendFileSync(${JSON.stringify(at.record)}, JSON.stringify(entry) + '\\n');
require(${JSON.stringify(RUN_KIT)}).runScopes({ ...${JSON.stringify(handed)}, env, log: (line) => console.log(line), error: (line) => console.error(line)${prepare === null ? '' : `, prepare: ${prepare}`} })
  .then((code) => { process.exitCode = code; });`;
  const result = run(process.execPath, ['-e', call], { cwd, env: verbEnv({ ...typedFromEnv(fs.realpathSync(typedIn), cwd), ...env }) });
  const ran = fs.existsSync(at.record) ? fs.readFileSync(at.record, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  return { status: result.status, output: stripVTControlCharacters(result.output), stderr: stripVTControlCharacters(result.stderr), ran };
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

  test('a framework path typed through node_modules, linked or a real folder, runs that file or folder in the framework scope alone', () => {
    for (const install of INSTALLS) {
      const file = callRunScopes(world({ install }), { scope: 'all', paths: [`${INSTALLED}/test/framework.test.js`] });
      assert.strictEqual(file.status, 0, `${install}\n${file.output}`);
      assert.deepStrictEqual(names(file.ran, 'framework'), ['framework alpha', 'framework beta'], `${install}\n${file.output}`);
      assert.deepStrictEqual(names(file.ran, 'brand'), [], `${install}\n${file.output}`);

      const folder = callRunScopes(world({ install }), { scope: 'framework', paths: [`${INSTALLED}/test/area`] });
      assert.strictEqual(folder.status, 0, `${install}\n${folder.output}`);
      assert.deepStrictEqual(names(folder.ran, 'framework'), ['framework area'], `${install}\n${folder.output}`);
    }
  });

  test('a path outside the one chosen scope matches nothing there: the run names it, answers 1, and no suite runs', () => {
    for (const [scope, typed] of [['brand', `${INSTALLED}/test/framework.test.js`], ['framework', 'test/brand.test.js']]) {
      for (const install of INSTALLS) {
        const { status, output, ran } = callRunScopes(world({ install }), { scope, paths: [typed] });
        assert.strictEqual(status, 1, `${scope}, ${install}\n${output}`);
        assert.ok(output.includes(`No test file matches "${typed}".`), `${scope}, ${install}\n${output}`);
        assert.deepStrictEqual(ran, [], `${scope}, ${install}: no suite ran`);
      }
    }
  });

  test('under the all scope, a path only the target carries prepares, sets up and runs there, and the framework does nothing', () => {
    const { status, output, ran } = callRunScopes(world({ init: true }), { scope: 'all', paths: ['test/brand.test.js'], prepare: recordingPrepare() });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(steps(ran), ['prepare', 'setup brand', 'suite brand'], output);
    assert.deepStrictEqual(ran[0].scopes, ['brand'], output);
    assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha', 'brand beta'], output);
  });

  test('a glob, or the target\'s folder itself, never reaches into node_modules, and a glob that spells node_modules does', () => {
    for (const install of INSTALLS) {
      for (const typed of ['**/*.test.js', '.']) {
        const { status, output, ran } = callRunScopes(world({ install }), { scope: 'all', paths: [typed] });
        assert.strictEqual(status, 0, `${typed}, ${install}\n${output}`);
        assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha', 'brand area', 'brand beta'], `${typed}, ${install}\n${output}`);
        assert.deepStrictEqual(names(ran, 'framework'), [], `${typed}, ${install}\n${output}`);
      }

      const spelled = callRunScopes(world({ install }), { scope: 'all', paths: [`${INSTALLED}/test/**/*-area.test.js`] });
      assert.strictEqual(spelled.status, 0, `${install}\n${spelled.output}`);
      assert.deepStrictEqual(names(spelled.ran, 'framework'), ['framework area'], `${install}\n${spelled.output}`);
      assert.deepStrictEqual(names(spelled.ran, 'brand'), [], `${install}\n${spelled.output}`);
    }
  });

  test('a command typed below the target\'s root has every suite the run names spelled from there, the block, the failure and the slowest line alike', () => {
    const at = world({ brandFails: true });
    const { output, ran } = callRunScopes(at, { scope: 'brand', paths: ['test/brand.test.js', 'test/area'], typedIn: path.join(at.targetRoot, 'test') });

    assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha', 'brand area', 'brand beta'], output);
    const lines = output.split('\n');
    for (const line of ['▶ brand.test.js (', '▶ area/brand-area.test.js (']) assert.ok(lines.some((each) => each.startsWith(line)), `${line}\n${output}`);
    assert.ok(lines.some((line) => line.startsWith('  - brand.test.js › brand alpha: ')), output);
    assert.deepStrictEqual(lines.filter((line) => line.startsWith('slowest: ')).join().match(/[\w/-]+\.test\.js/g).sort(), ['area/brand-area.test.js', 'brand.test.js'], output);
  });

  test('a path typed below the target\'s root that picks nothing is named as typed, its right path spelled from there too', () => {
    const at = world();
    const typedIn = path.join(at.targetRoot, 'test');
    for (const [handed, line] of [
      ['test/nope.test.js', 'No test file matches "nope.test.js".'],
      ['test/test/area', 'No test file matches "test/area". Did you mean "area"?'],
    ]) {
      const { status, stderr } = callRunScopes(at, { scope: 'all', paths: [handed], typedIn });
      assert.strictEqual(status, 1, stderr);
      assert.ok(stderr.split('\n').includes(line), stderr);
    }
  });

  test('a filter runs only the matching cases, in every chosen scope', () => {
    const { status, output, ran } = callRunScopes(world(), { scope: 'all', filter: 'alpha' });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(names(ran, 'brand'), ['brand alpha'], output);
    assert.deepStrictEqual(names(ran, 'framework'), ['framework alpha'], output);
  });

  test('a scope whose test/ holds no suites prints its line and runs nothing there, and the other scope answers its own code', () => {
    for (const frameworkFails of [false, true]) {
      const { status, output, ran } = callRunScopes(world({ brandEmpty: true, frameworkFails }), { scope: 'all' });
      assert.strictEqual(status, frameworkFails ? 1 : 0, output);
      assert.match(output, /The brand scope holds no suites under .*: nothing ran there\./, output);
      assert.deepStrictEqual(names(ran, 'framework'), ['framework alpha', 'framework area', 'framework beta'], output);
    }
  });

  test('a run whose every chosen scope holds no suites says so and answers 1 before the prepare, under a brand fan-out the no-match code', () => {
    for (const [env, code] of [[{}, 1], [{ [FANOUT_ENV]: '1' }, NO_MATCH_EXIT_CODE]]) {
      const { status, output, ran } = callRunScopes(world({ brandEmpty: true }), { scope: 'brand', prepare: recordingPrepare(), env });
      assert.strictEqual(status, code, output);
      assert.match(output, /The brand scope holds no suites under .*: nothing ran there\./, output);
      assert.deepStrictEqual(ran, [], `nothing prepared, set up or ran\n${output}`);
    }
  });
});

describe('runScopes, on an env of the verb\'s own', () => {
  test('a name the verb\'s process holds and the env it hands lacks reaches no suite, in either scope', () => {
    const { status, output, ran } = callRunScopes(world(), { scope: 'all', filter: 'alpha', env: { [HANDED]: 'the process' }, handedEnv: { [HANDED]: null } });

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(ran.map(({ scope, handed }) => ({ scope, handed })), [{ scope: 'brand', handed: null }, { scope: 'framework', handed: null }]);
  });

  test('a run with no suite to run answers the no-match code by the env it is handed, not the process\'s', () => {
    for (const [held, handed, code] of [['1', null, 1], ['', '1', NO_MATCH_EXIT_CODE]]) {
      const { status, output } = callRunScopes(world({ brandEmpty: true }), { scope: 'brand', env: { [FANOUT_ENV]: held }, handedEnv: { [FANOUT_ENV]: handed } });
      assert.strictEqual(status, code, output);
    }
  });

  test('a path that picks nothing, and every suite the run names, are spelled from the folder the env it is handed was typed in', () => {
    const at = world();
    const handedEnv = typedFromEnv(fs.realpathSync(path.join(at.targetRoot, 'test')), at.targetRoot);

    const missed = callRunScopes(at, { scope: 'brand', paths: ['test/nope.test.js'], handedEnv });
    assert.ok(missed.stderr.split('\n').includes('No test file matches "nope.test.js".'), missed.stderr);

    const { output } = callRunScopes(at, { scope: 'brand', paths: ['test/brand.test.js'], handedEnv });
    assert.ok(output.split('\n').some((line) => line.startsWith('▶ brand.test.js (')), output);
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

  test('a path that matches nothing, alone or beside a real one, ends the run before the prepare, on an error line', () => {
    for (const paths of [['nope.test.js'], ['test/brand.test.js', 'nope.test.js']]) {
      const { status, output, stderr, ran } = callRunScopes(world({ init: true }), { scope: 'all', paths, prepare: recordingPrepare() });

      assert.strictEqual(status, 1, output);
      assert.ok(stderr.includes('No test file matches "nope.test.js".'), output);
      assert.deepStrictEqual(ran, [], `nothing prepared, set up or ran\n${output}`);
    }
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
