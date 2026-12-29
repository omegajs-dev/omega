// The kit's runner as runScopes starts it, the one way a verb starts workkit-core's
// runner. Each case calls runScopes in a node of its own over one scratch target's
// `test/`, so the runner's output it passes through and the code it answers are
// read off that node.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, run, start, alive, pidIn, mkTmp, writeTree, marked, totals, verbEnv, askUntilEnded } = require('@omega.js/devkit/test');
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

// A target with one suite at test/ and two under test/build/, each one case, so a typed path's reach shows in its totals.
const TYPED = writeTree({
  'test/health-region.test.js': suite(`test('health region case', () => {});`),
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
 * @param {object} [options] - What the verb hands runScopes besides the scope and its roots; `env` is vars over that node's own env, and left off it hands none
 * @param {string} [prepare] - The source of the verb's prepare
 * @returns {string}
 */
const runScopesCall = (root, { env, ...options } = {}, prepare = 'undefined') => `require(${JSON.stringify(RUN_KIT)}).runScopes({
  scope: 'brand', targetRoot: ${JSON.stringify(root)}, frameworkRoot: ${JSON.stringify(root)}, log: (line) => console.log(line), ...${JSON.stringify(options)}, prepare: ${prepare},${env ? ` env: { ...process.env, ...${JSON.stringify(env)} },` : ''}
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
 * @param {{paths?: string[], filter?: string, prepare?: string}} options - What the verb hands runScopes besides the scope and its roots, its `prepare` as source
 * @param {object} [env] - Env vars that node runs with, over verbEnv's
 * @param {string} [root] - The target
 * @param {string} [cwd] - The folder that node runs in, the target by default
 * @returns {{status: number|null, output: string}}
 */
function callRunScopes({ prepare, ...options }, env, root = FOLDER, cwd = root) {
  const result = run(process.execPath, ['-e', runScopesCall(root, options, prepare)], { cwd, env: verbEnv(env) });
  return { status: result.status, output: stripVTControlCharacters(result.output) };
}

/** The source of a verb's prepare whose check answers `answer`, the check and the teardown each saying that it runs. */
const checking = (answer) => `async () => ({
  check: async () => { console.log('the check runs'); return ${JSON.stringify(answer)}; },
  done: async () => console.log('the teardown runs'),
})`;

describe('the kit runner runScopes starts', () => {
  test('runs every suite in the folder, passes the runner\'s output through, and answers non-zero on a red run', () => {
    const { status, output } = callRunScopes({});

    assert.ok(marked(output, '✓', 'keep alpha'), output);
    assert.ok(marked(output, '✗', 'drop gamma'), output);
    assert.deepStrictEqual(totals(output), { passed: 2, failed: 1 }, output);
    assert.notStrictEqual(status, 0, output);
  });

  test('a path narrows the run to that file, and a green run answers 0', () => {
    const { status, output } = callRunScopes({ paths: ['test/green.test.js'] });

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
    const { status, output } = callRunScopes({ paths: ['test/lane'] }, {}, installedPackage());

    assert.ok(marked(output, '✓', 'installed lane case'), output);
    assert.deepStrictEqual(totals(output), { passed: 1, failed: 0 }, output);
    assert.strictEqual(status, 0, output);
  });

  test('a check of the verb\'s own runs after the last suite and before the teardown, and fails a green run with its code', () => {
    const { status, output } = callRunScopes({ paths: ['test/green.test.js'], prepare: checking({ exitCode: 1 }) });

    assert.strictEqual(status, 1, output);
    const steps = ['keep beta', 'the check runs', 'the teardown runs'].map((step) => output.indexOf(step));
    assert.ok(steps[0] >= 0 && steps[0] < steps[1] && steps[1] < steps[2], output);
  });

  test('a check that answers no code leaves a green run 0, and one that finds a fault leaves a red run its own code', () => {
    const green = callRunScopes({ paths: ['test/green.test.js'], prepare: checking() });
    assert.ok(green.output.includes('the check runs'), green.output);
    assert.strictEqual(green.status, 0, green.output);

    const red = callRunScopes({ prepare: checking({ exitCode: 7 }) });
    assert.strictEqual(red.status, callRunScopes({}).status, red.output);
  });

  test('a run that is stopped asks no check, and is still torn down', { skip: process.platform === 'win32' && 'no process groups on Windows' }, async (t) => {
    const { verb } = await holdingVerb(t, '', checking({ exitCode: 1 }));
    verb.child.kill('SIGTERM');
    const { status } = await verb.done;

    assert.strictEqual(status, 143, verb.output());
    assert.ok(verb.output().includes('the teardown runs'), verb.output());
    assert.ok(!verb.output().includes('the check runs'), verb.output());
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

  for (const [how, code, stop] of [
    ['a SIGTERM to the verb', 143, (verb) => verb.child.kill('SIGTERM')],
    ['a closed terminal\'s SIGHUP to the verb', 129, (verb) => verb.child.kill('SIGHUP')],
    ['a Ctrl+C at a terminal, a SIGINT to the verb\'s group,', 130, (verb) => process.kill(-verb.pid, 'SIGINT')],
  ]) {
    test(`${how} ends the runner and its suite's worker, and answers ${code}`, { skip: process.platform === 'win32' && 'no process groups on Windows' }, async (t) => {
      const { verb, worker } = await holdingVerb(t);
      stop(verb);
      const { status } = await verb.done;

      assert.strictEqual(status, code, verb.output());
      await t.waitFor(() => assert.strictEqual(alive(worker), false, 'the suite\'s worker ended with the run'), { timeout: 30000, interval: 100 });
    });
  }

  test('a second stop signal ends a run whose suite shrugs off the first while the teardown is still going, with nothing of it left running', { skip: process.platform === 'win32' && 'no process groups on Windows' }, async (t) => {
    // The kit forces such a suite in the end, so the verb's own teardown is one that says it began and never ends.
    const endless = "async () => ({ done: () => new Promise(() => setInterval(() => console.log('tearing down'), 1000)) })";
    const { verb, runner, worker, held } = await holdingVerb(t, "for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});", endless);
    verb.child.kill('SIGTERM');
    const { status, timedOut } = await askUntilEnded(t, verb, () => assert.match(verb.output(), /tearing down/));

    // 130 is the second ask's: the first one's own ending answers 143
    assert.deepStrictEqual({ status, timedOut }, { status: 130, timedOut: false }, verb.output());
    await t.waitFor(() => assert.deepStrictEqual([runner, worker, held].filter(alive), [], 'the runner, the worker and the suite ended'), { timeout: 30000, interval: 100 });
  });

  for (const [where, tty] of [['at a terminal', true], ['through a pipe', false]]) {
    test(`${where}, a suite's FORCE_COLOR is the developer's own, set or not, and the runner's lines are ${tty ? 'colored' : 'plain'}`, () => {
      const folder = writeTree({
        'test/color.test.js': suite("test('color case', () => require('node:fs').writeFileSync('seen.txt', String(process.env.FORCE_COLOR)));"),
      }, 'omega-run-kit-color-');
      // The verb's whole output, run by a developer whose FORCE_COLOR is <mine>, and what the suite read.
      const colorRun = (mine) => {
        const env = verbEnv(mine, (key) => ['FORCE_COLOR', 'NO_COLOR'].includes(key));
        const { status, output } = run(process.execPath, ['-e', `process.stdout.isTTY = ${tty};\n${runScopesCall(folder)}`], { cwd: folder, env });
        assert.strictEqual(status, 0, output);
        return { output, seen: fs.readFileSync(path.join(folder, 'seen.txt'), 'utf8') };
      };

      const unset = colorRun({});
      assert.strictEqual(unset.seen, 'undefined', unset.output);
      assert.strictEqual(stripVTControlCharacters(unset.output) !== unset.output, tty, JSON.stringify(unset.output));
      assert.strictEqual(colorRun({ FORCE_COLOR: '1' }).seen, '1');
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
 * until it is ended, once that suite has started; the runner, the worker and the
 * suite are ended at the case's end if they outlive it.
 * @param {object} t - The case
 * @param {string} [first] - What the suite runs before it holds
 * @param {string} [prepare] - The source of the verb's prepare
 * @returns {Promise<{verb: object, runner: number, worker: number, held: number}>} The verb, and the pids under it, the suite's own last
 */
async function holdingVerb(t, first = '', prepare = undefined) {
  const folder = writeTree({
    'test/hold.test.js': `const fs = require('node:fs');
const path = require('node:path');
const { test } = require(${JSON.stringify(KIT_DOOR)});
test('hold', async () => {
  ${first}
  ${RUNNER_PID}
  fs.writeFileSync(path.join(__dirname, 'runner.pid'), String(runner));
  fs.writeFileSync(path.join(__dirname, 'worker.pid'), String(process.ppid));
  fs.writeFileSync(path.join(__dirname, 'held.pid'), String(process.pid));
  await new Promise((resolve) => setTimeout(resolve, 100000));
});`,
  }, 'omega-run-kit-hold-');
  const pids = () => ['runner', 'worker', 'held'].map((name) => pidIn(path.join(folder, 'test', `${name}.pid`)));
  const verb = start(process.execPath, ['-e', runScopesCall(folder, {}, prepare)], { env: verbEnv(), detached: true });
  t.after(() => {
    for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });

  await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), 'the suite started'), { timeout: 30000, interval: 100 });
  const [runner, worker, held] = pids();
  return { verb, runner, worker, held };
}

describe('a typed path, read from the folder the run starts in', () => {
  // One run over TYPED of one typed path, or a list of them, green over exactly the cases named.
  const runsOnly = (typed, cases, { root = TYPED, cwd = root } = {}) => {
    const { status, output } = callRunScopes({ paths: [typed].flat() }, {}, root, cwd);
    for (const name of cases) assert.ok(marked(output, '✓', name), `${typed} runs ${name}\n${output}`);
    assert.deepStrictEqual(totals(output), { passed: cases.length, failed: 0 }, `${typed}\n${output}`);
    assert.strictEqual(status, 0, `${typed}\n${output}`);
  };

  // One run over TYPED of one typed path that picks no test file, ending on exactly that line.
  const misses = (typed, line) => {
    const { status, output } = callRunScopes({ paths: [typed] }, {}, TYPED);
    assert.deepStrictEqual(output.split('\n').filter((each) => each.includes('No test file matches')).map((each) => each.slice(each.indexOf('No test file matches'))), [line], output);
    assert.strictEqual(totals(output), null, `${typed} ran nothing\n${output}`);
    assert.strictEqual(status, 1, `${typed}\n${output}`);
  };

  test('a file typed from the target\'s root, or whole from the disk\'s, runs that file alone', () => {
    for (const typed of ['test/health-region.test.js', path.join(TYPED, 'test', 'health-region.test.js')]) runsOnly(typed, ['health region case']);
  });

  test('a test file that is a link runs when it is typed by name', { skip: process.platform === 'win32' && 'a file link needs a right Windows gives no test' }, () => {
    const root = writeTree({ 'shared/linked.js': suite(`test('linked case', () => {});`), 'test/own.test.js': suite(`test('own case', () => {});`) }, 'omega-run-kit-link-');
    fs.symlinkSync(path.join(root, 'shared', 'linked.js'), path.join(root, 'test', 'linked.test.js'));

    runsOnly('test/linked.test.js', ['linked case'], { root });
  });

  test('a folder runs every suite under it, and no other, with or without the slash a shell completes', () => {
    for (const typed of ['test/build', 'test/build/']) runsOnly(typed, ['build home case', 'build notes case']);
  });

  test('the list a shell makes of test/pages/*, files and folders mixed, runs every suite under test/pages, and no other', () => {
    const root = writeTree({
      'test/pages/home.test.js': suite(`test('home case', () => {});`),
      'test/pages/account/profile.test.js': suite(`test('profile case', () => {});`),
      'test/pages/account/billing/cancel.test.js': suite(`test('cancel case', () => {});`),
      'test/seo/title.test.js': suite(`test('title case', () => {});`),
    }, 'omega-run-kit-shell-');

    runsOnly(['test/pages/account', 'test/pages/home.test.js'], ['home case', 'profile case', 'cancel case'], { root });
  });

  test('a run started below the target\'s root reads the path from there', () => {
    runsOnly('build/home.test.js', ['build home case'], { cwd: path.join(TYPED, 'test') });
  });

  test('a glob runs every test file it matches, and no other', () => {
    runsOnly('test/**/*.test.js', ['health region case', 'build home case', 'build notes case']);
    runsOnly('test/build/n*.test.js', ['build notes case']);
  });

  test('a path that exists is that path, though its name holds a glob character', () => {
    const root = writeTree({
      'test/[id].test.js': suite(`test('bracket case', () => {});`),
      'test/i.test.js': suite(`test('letter case', () => {});`),
    }, 'omega-run-kit-bracket-');

    runsOnly('test/[id].test.js', ['bracket case'], { root });
  });

  test('a path or glob typed from inside test/ runs nothing and answers 1, its line naming the right path', () => {
    misses('build/home.test.js', 'No test file matches "build/home.test.js". Did you mean "test/build/home.test.js"?');
    misses('build/*.test.js', 'No test file matches "build/*.test.js". Did you mean "test/build/*.test.js"?');
  });

  test('a path or glob no test/ folder holds runs nothing and answers 1, with no other path named', () => {
    misses('nope.test.js', 'No test file matches "nope.test.js".');
    misses('test/**/nope*.test.js', 'No test file matches "test/**/nope*.test.js".');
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
