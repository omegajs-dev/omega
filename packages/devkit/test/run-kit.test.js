// The kit's runner as runScopes starts it, the one way a verb starts workkit-core's
// runner. Each case calls runScopes in a node of its own over one scratch target's
// `test/`, so the runner's output it passes through and the code it answers are
// read off that node.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, run, start, alive, pidIn, mkTmp, writeTree, marked, totals, verbEnv } = require('@omega.js/devkit/test');
const { suitePaths, NO_MATCH_ENV } = require('@omega.js/devkit/test/run-kit');
const { FANOUT_ENV } = require('@omega.js/devkit/test/scope');

const RUN_KIT = require.resolve('@omega.js/devkit/test/run-kit');
const KIT_DOOR = require.resolve('workkit-core/test');
const ATTACH_LOG_FILE = require.resolve('@omega.js/devkit/attach-log-file');
const FANOUT = { [FANOUT_ENV]: '1' };

// A case title wider than one 64 KB pipe read, three bytes a character, so a read ends inside one.
const WIDE = '好'.repeat(100000);

const suite = (cases) => `const assert = require('node:assert/strict');
const { test } = require(${JSON.stringify(KIT_DOOR)});
${cases}
`;

// One green file with two cases and one red file, so a run's reach shows in its code and totals.
const FOLDER = writeTree({
  'test/green.test.js': suite(`test('keep alpha', () => {});
test('keep beta', () => {});`),
  'test/red.test.js': suite(`test('drop gamma', () => assert.strictEqual(1, 2));`),
}, 'omega-run-kit-');

// A target whose suites sit at test/ and under test/build, so a typed path reads against either.
const TYPED = writeTree({
  'test/health-region.test.js': suite(`test('health region case', () => {});`),
  'test/other.test.js': suite(`test('other case', () => {});`),
  'test/build/home.test.js': suite(`test('build home case', () => {});`),
  'test/build/notes.test.js': suite(`test('build notes case', () => {});`),
}, 'omega-run-kit-typed-');

// The var a caller hands runScopes in its env, set in no process of this run.
const HANDED = 'OMEGA_RUN_KIT_HANDED';

// Suite source naming the kit's runner, `runner`: a suite runs in Node's test child of a kit worker.
const RUNNER_PID = `const runner = require(${JSON.stringify(require.resolve('@omega.js/devkit/test'))}).parentPid(process.ppid);`;

// A suite that records, at `<name>.json` beside it, the HANDED var it read and how many workers its runner had.
const POOL_SUITE = (name) => `const fs = require('node:fs');
const path = require('node:path');
const { readProcessTable } = require(${JSON.stringify(require.resolve('@omega.js/devkit/process-tree'))});
const { test } = require(${JSON.stringify(KIT_DOOR)});

test(${JSON.stringify(name)}, () => {
  ${RUNNER_PID}
  const workers = readProcessTable().filter((row) => row.ppid === runner).length;
  fs.writeFileSync(path.join(__dirname, ${JSON.stringify(`${name}.json`)}), JSON.stringify({ env: process.env.${HANDED} ?? null, workers }));
});
`;

/**
 * The `node -e` script that calls runScopes on the brand scope of `root`, its answer as that node's exit code.
 * @param {string} root - The target, its suites under `test/`
 * @param {object} [options] - What the verb hands runScopes besides the scope and its roots
 * @returns {string}
 */
const runScopesCall = (root, options = {}) => `require(${JSON.stringify(RUN_KIT)}).runScopes({
  scope: 'brand', targetRoot: ${JSON.stringify(root)}, frameworkRoot: ${JSON.stringify(root)}, log: (line) => console.log(line), ...${JSON.stringify(options)},
}).then((code) => { process.exitCode = code; });`;

/**
 * A package installed in a brand's git work tree that ignores `node_modules`, as a
 * consumer has the framework, its one suite under `test/lane/`.
 * @returns {string} The installed package's root
 */
function installedPackage() {
  const brand = writeTree({
    '.gitignore': 'node_modules\n',
    'node_modules/@omega.js/installed/package.json': JSON.stringify({ name: '@omega.js/installed' }),
    'node_modules/@omega.js/installed/test/lane/lane.test.js': suite(`test('installed lane case', () => {});`),
  }, 'omega-run-kit-brand-');
  const init = run('git', ['init', '-q'], { cwd: brand });
  assert.strictEqual(init.status, 0, init.output);
  return path.join(brand, 'node_modules', '@omega.js', 'installed');
}

/**
 * Call runScopes over `root` (FOLDER by default) in a node of its own, its answer as that node's exit code.
 * @param {{paths?: string[], filter?: string}} options - What the verb hands runScopes besides the scope and its roots
 * @param {object} [env] - Env vars that node runs with, over verbEnv's
 * @param {string} [root] - The target
 * @returns {{status: number|null, output: string}}
 */
function callRunScopes(options, env, root = FOLDER) {
  const result = run(process.execPath, ['-e', runScopesCall(root, options)], { env: verbEnv(env) });
  return { status: result.status, output: stripVTControlCharacters(result.output) };
}

describe('the kit runner runScopes starts', () => {
  test('runs every suite in the folder, passes the runner\'s output through, and answers non-zero on a red run', () => {
    const { status, output } = callRunScopes({});

    assert.ok(marked(output, '✓', 'keep alpha'), output);
    assert.ok(marked(output, '✗', 'drop gamma'), output);
    assert.deepStrictEqual(totals(output), { passed: 2, failed: 1 }, output);
    assert.notStrictEqual(status, 0, output);
  });

  test('a path narrows the run to that file, and a green run answers 0', () => {
    const { status, output } = callRunScopes({ paths: ['green.test.js'] });

    assert.ok(!output.includes('drop gamma'), output);
    assert.deepStrictEqual(totals(output), { passed: 2, failed: 0 }, output);
    assert.strictEqual(status, 0, output);
  });

  test('a filter runs only the matching cases', () => {
    const { status, output } = callRunScopes({ filter: 'alpha' });

    assert.ok(marked(output, '✓', 'keep alpha'), output);
    assert.ok(!output.includes('keep beta'), output);
    assert.ok(!output.includes('drop gamma'), output);
    assert.deepStrictEqual(totals(output), { passed: 1, failed: 0 }, output);
    assert.strictEqual(status, 0, output);
  });

  test('a filter that matches no case answers 1 alone, and the no-match code 3 under a brand fan-out', () => {
    const alone = callRunScopes({ filter: 'no such case' });
    assert.ok(alone.output.includes('No case matches no such case'), alone.output);
    assert.strictEqual(alone.status, 1, alone.output);

    const fanned = callRunScopes({ filter: 'no such case' }, FANOUT);
    assert.strictEqual(fanned.status, 3, fanned.output);
  });

  test('in a package installed under a brand\'s git-ignored node_modules, a path runs the suites under it there', () => {
    const { status, output } = callRunScopes({ paths: ['lane'] }, {}, installedPackage());

    assert.ok(marked(output, '✓', 'installed lane case'), output);
    assert.deepStrictEqual(totals(output), { passed: 1, failed: 0 }, output);
    assert.strictEqual(status, 0, output);
  });

  test('a filter that matches no case still reaches the no-match file a root run handed this process', () => {
    const outer = path.join(mkTmp('omega-run-kit-outer-'), 'no-match');
    const { status, output } = callRunScopes({ filter: 'no such case' }, { [NO_MATCH_ENV]: outer });

    assert.strictEqual(status, 1, output);
    assert.strictEqual(fs.readFileSync(outer, 'utf8'), '"no such case"\n');
  });

  test('the env and the pool width a caller hands it reach the runner: each suite reads the env, and one suite runs at a time', { skip: process.platform === 'win32' && 'no ps on Windows' }, () => {
    const names = ['one', 'two', 'three'];
    const folder = writeTree(Object.fromEntries(names.map((name) => [`test/${name}.test.js`, POOL_SUITE(name)])), 'omega-run-kit-pool-');
    const { status, output } = callRunScopes({ pool: 1, env: { [HANDED]: 'handed' } }, {}, folder);

    assert.strictEqual(status, 0, output);
    for (const name of names) {
      const seen = JSON.parse(fs.readFileSync(path.join(folder, 'test', `${name}.json`), 'utf8'));
      assert.strictEqual(seen.env, 'handed', `${name}.test.js reads the env runScopes was handed`);
      assert.strictEqual(seen.workers, 1, `${name}.test.js ran alone, as pool 1 asks`);
    }
  });

  test('a line wider than one pipe read reaches the verb\'s log tee whole, with no character split', () => {
    const folder = writeTree({ 'test/wide.test.js': suite(`test(${JSON.stringify(WIDE)}, () => {});`) }, 'omega-run-kit-wide-');
    const log = path.join(mkTmp('omega-run-kit-log-'), 'test.log');
    const tee = `require(${JSON.stringify(ATTACH_LOG_FILE)})(${JSON.stringify(log)}, { env: {} });`;
    const { status, output } = run(process.execPath, ['-e', `${tee}\n${runScopesCall(folder)}`], { env: verbEnv() });

    const teed = fs.readFileSync(log, 'utf8');
    assert.strictEqual(status, 0, output.slice(-2000));
    assert.ok(!teed.includes('�'), 'the log holds a U+FFFD where a read split a character');
    assert.ok(teed.includes(WIDE), 'the log holds the whole case title');
  });

  for (const [how, stop] of [
    ['a SIGTERM to the verb', (verb) => verb.child.kill('SIGTERM')],
    ['a Ctrl+C at a terminal, a SIGINT to the verb\'s group,', (verb) => process.kill(-verb.pid, 'SIGINT')],
  ]) {
    test(`${how} ends the runner and its suite's worker, and answers 130`, { skip: process.platform === 'win32' && 'no process groups on Windows' }, async (t) => {
      const { verb, worker } = await holdingVerb(t);
      stop(verb);
      const { status } = await verb.done;

      assert.strictEqual(status, 130, verb.output());
      await t.waitFor(() => assert.strictEqual(alive(worker), false, 'the suite\'s worker ended with the run'), { timeout: 30000, interval: 100 });
    });
  }

  for (const [how, kill] of [
    ['a SIGKILL to the verb\'s process group', (verb) => verb.end('SIGKILL')],
    ['a SIGKILL to the verb alone', (verb) => verb.child.kill('SIGKILL')],
  ]) {
    test(`${how} ends the runner and its suite's worker with it`, { skip: process.platform === 'win32' && 'no process groups on Windows' }, async (t) => {
      const { verb, runner, worker } = await holdingVerb(t);
      await kill(verb);
      await verb.done;

      await t.waitFor(() => {
        assert.strictEqual(alive(runner), false, 'the runner ended with the verb');
        assert.strictEqual(alive(worker), false, 'the suite\'s worker ended with the run');
      }, { timeout: 30000, interval: 100 });
    });
  }
});

/**
 * A verb leading its own process group, running runScopes over one suite that holds
 * until it is ended, once that suite has started; the runner and the worker are
 * ended at the case's end if they outlive it.
 * @param {object} t - The case
 * @returns {Promise<{verb: object, runner: number, worker: number}>}
 */
async function holdingVerb(t) {
  const folder = writeTree({
    'test/hold.test.js': `const fs = require('node:fs');
const path = require('node:path');
const { test } = require(${JSON.stringify(KIT_DOOR)});
test('hold', async () => {
  ${RUNNER_PID}
  fs.writeFileSync(path.join(__dirname, 'runner.pid'), String(runner));
  fs.writeFileSync(path.join(__dirname, 'worker.pid'), String(process.ppid));
  await new Promise((resolve) => setTimeout(resolve, 100000));
});`,
  }, 'omega-run-kit-hold-');
  const pids = () => [pidIn(path.join(folder, 'test', 'runner.pid')), pidIn(path.join(folder, 'test', 'worker.pid'))];
  const verb = start(process.execPath, ['-e', runScopesCall(folder)], { env: verbEnv(), detached: true });
  t.after(() => {
    for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });

  await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), 'the suite started'), { timeout: 30000, interval: 100 });
  const [runner, worker] = pids();
  return { verb, runner, worker };
}

describe('a typed path, read against the target\'s test/ and then its root', () => {
  // Each reading holds alone and under a brand fan-out, where the target runs only the paths it carries.
  const runs = (paths) => [['alone', {}], ['fanned', FANOUT]].map(([how, env]) => ({ how, ...callRunScopes({ paths }, env, TYPED) }));

  test('a file typed bare runs that file under test/', () => {
    for (const { how, status, output } of runs(['health-region.test.js'])) {
      assert.ok(marked(output, '✓', 'health region case'), `${how}\n${output}`);
      assert.deepStrictEqual(totals(output), { passed: 1, failed: 0 }, `${how}\n${output}`);
      assert.strictEqual(status, 0, `${how}\n${output}`);
    }
  });

  test('the same file typed with its test/ prefix runs that file', () => {
    for (const { how, status, output } of runs(['test/health-region.test.js'])) {
      assert.ok(marked(output, '✓', 'health region case'), `${how}\n${output}`);
      assert.deepStrictEqual(totals(output), { passed: 1, failed: 0 }, `${how}\n${output}`);
      assert.strictEqual(status, 0, `${how}\n${output}`);
    }
  });

  test('a folder typed with its test/ prefix runs every suite under it, and no other', () => {
    for (const { how, status, output } of runs(['test/build'])) {
      assert.ok(marked(output, '✓', 'build home case'), `${how}\n${output}`);
      assert.ok(marked(output, '✓', 'build notes case'), `${how}\n${output}`);
      assert.ok(!output.includes('health region case') && !output.includes('other case'), `${how}\n${output}`);
      assert.deepStrictEqual(totals(output), { passed: 2, failed: 0 }, `${how}\n${output}`);
      assert.strictEqual(status, 0, `${how}\n${output}`);
    }
  });

  test('a path naming no suite in either reading prints the no-match line and ends on the no-match code', () => {
    const [alone, fanned] = runs(['nope.test.js']);

    assert.ok(alone.output.includes('No test file matches "nope.test.js".'), alone.output);
    assert.strictEqual(alone.status, 1, alone.output);
    assert.strictEqual(fanned.status, 3, fanned.output);
  });
});

describe('suitePaths', () => {
  test('keeps the paths naming a suite file or a folder holding one, by the kit\'s walk, and drops the rest', () => {
    const folder = writeTree({ 'build/home.test.js': '', 'build/_helper.test.js': '', 'pages/notes.md': '' }, 'omega-run-kit-paths-');

    assert.deepStrictEqual(
      suitePaths(folder, ['build/home.test.js', 'build', '.', 'pages', 'build/_helper.test.js', 'nope.test.js', '..']),
      ['build/home.test.js', 'build', '.'],
    );
  });

  test('keeps a path naming a suite folder in a package installed under a brand\'s git-ignored node_modules', () => {
    assert.deepStrictEqual(suitePaths(installedPackage(), ['test/lane', 'nope']), ['test/lane']);
  });
});
