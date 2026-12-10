// runKit: the one way a verb starts workkit-core's runner. Each case calls it in
// a node of its own over a scratch folder of suites, so the runner's output it
// passes through and the code it answers are read off that node.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, run, start, alive, pidIn, mkTmp, writeTree, marked, totals } = require('@omega.js/devkit/test');
const { kitArgs, suitePaths, NO_MATCH_ENV } = require('@omega.js/devkit/test/run-kit');
const { GONE_SWITCHES, goneFlagRefusal } = require('@omega.js/devkit/test/gone-flags');
const { parseArgv } = require('@omega.js/devkit/argv');
const { FANOUT_ENV, UNMATCHED_ENV } = require('@omega.js/devkit/test/scope');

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
  'green.test.js': suite(`test('keep alpha', () => {});
test('keep beta', () => {});`),
  'red.test.js': suite(`test('drop gamma', () => assert.strictEqual(1, 2));`),
}, 'omega-run-kit-');

// The var a caller hands runKit in its env, set in no process of this run.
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
 * The `node -e` script that calls runKit over `cwd`, its answer as that node's exit code.
 * @param {object} options - What the verb hands runKit
 * @returns {string}
 */
const runKitCall = (options) => `require(${JSON.stringify(RUN_KIT)}).runKit(${JSON.stringify(options)})
  .then((code) => { process.exitCode = code; });`;

// The env a runKit node runs under: no runner context of this one's, plus `extra`.
const childEnv = (extra = {}) => ({ ...process.env, NODE_TEST_CONTEXT: undefined, [FANOUT_ENV]: undefined, [NO_MATCH_ENV]: undefined, [UNMATCHED_ENV]: undefined, ...extra });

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
 * Call runKit over FOLDER in a node of its own, its answer as that node's exit code.
 * @param {{paths?: string[], filter?: string}} options - What the verb hands runKit besides the folder
 * @param {object} [env] - Env vars that node runs with, over childEnv's
 * @returns {{status: number|null, output: string}}
 */
function callRunKit(options, env) {
  const result = run(process.execPath, ['-e', runKitCall({ cwd: FOLDER, ...options })], { env: childEnv(env) });
  return { status: result.status, output: stripVTControlCharacters(result.output) };
}

describe('runKit', () => {
  test('runs every suite in the folder, passes the runner\'s output through, and answers non-zero on a red run', () => {
    const { status, output } = callRunKit({});

    assert.ok(marked(output, '✓', 'keep alpha'), output);
    assert.ok(marked(output, '✗', 'drop gamma'), output);
    assert.deepStrictEqual(totals(output), { passed: 2, failed: 1 }, output);
    assert.notStrictEqual(status, 0, output);
  });

  test('a path narrows the run to that file, and a green run answers 0', () => {
    const { status, output } = callRunKit({ paths: ['green.test.js'] });

    assert.ok(!output.includes('drop gamma'), output);
    assert.deepStrictEqual(totals(output), { passed: 2, failed: 0 }, output);
    assert.strictEqual(status, 0, output);
  });

  test('a filter runs only the matching cases', () => {
    const { status, output } = callRunKit({ filter: 'alpha' });

    assert.ok(marked(output, '✓', 'keep alpha'), output);
    assert.ok(!output.includes('keep beta'), output);
    assert.ok(!output.includes('drop gamma'), output);
    assert.deepStrictEqual(totals(output), { passed: 1, failed: 0 }, output);
    assert.strictEqual(status, 0, output);
  });

  test('a filter that matches no case answers 1 alone, and the no-match code 3 under a brand fan-out', () => {
    const alone = callRunKit({ filter: 'no such case' });
    assert.ok(alone.output.includes('No case matches no such case'), alone.output);
    assert.strictEqual(alone.status, 1, alone.output);

    const fanned = callRunKit({ filter: 'no such case' }, FANOUT);
    assert.strictEqual(fanned.status, 3, fanned.output);
  });

  test('in a package installed under a brand\'s git-ignored node_modules, a path runs the suites under it there', () => {
    const { status, output } = callRunKit({ cwd: installedPackage(), paths: ['test/lane'] });

    assert.ok(marked(output, '✓', 'installed lane case'), output);
    assert.deepStrictEqual(totals(output), { passed: 1, failed: 0 }, output);
    assert.strictEqual(status, 0, output);
  });

  test('a filter that matches no case still reaches the no-match file a root run handed this process', () => {
    const outer = path.join(mkTmp('omega-run-kit-outer-'), 'no-match');
    const { status, output } = callRunKit({ filter: 'no such case' }, { [NO_MATCH_ENV]: outer });

    assert.strictEqual(status, 1, output);
    assert.strictEqual(fs.readFileSync(outer, 'utf8'), '"no such case"\n');
  });

  test('the env and the pool width a caller hands it reach the runner: each suite reads the env, and one suite runs at a time', { skip: process.platform === 'win32' && 'no ps on Windows' }, () => {
    const names = ['one', 'two', 'three'];
    const folder = writeTree(Object.fromEntries(names.map((name) => [`${name}.test.js`, POOL_SUITE(name)])), 'omega-run-kit-pool-');
    const call = `require(${JSON.stringify(RUN_KIT)}).runKit({ cwd: ${JSON.stringify(folder)}, pool: 1, env: { ...process.env, ${HANDED}: 'handed' } })
  .then((code) => { process.exitCode = code; });`;
    const { status, output } = run(process.execPath, ['-e', call], { env: childEnv() });

    assert.strictEqual(status, 0, output);
    for (const name of names) {
      const seen = JSON.parse(fs.readFileSync(path.join(folder, `${name}.json`), 'utf8'));
      assert.strictEqual(seen.env, 'handed', `${name}.test.js reads the env runKit was handed`);
      assert.strictEqual(seen.workers, 1, `${name}.test.js ran alone, as pool 1 asks`);
    }
  });

  test('a line wider than one pipe read reaches the verb\'s log tee whole, with no character split', () => {
    const folder = writeTree({ 'wide.test.js': suite(`test(${JSON.stringify(WIDE)}, () => {});`) }, 'omega-run-kit-wide-');
    const log = path.join(mkTmp('omega-run-kit-log-'), 'test.log');
    const tee = `require(${JSON.stringify(ATTACH_LOG_FILE)})(${JSON.stringify(log)}, { env: {} });`;
    const { status, output } = run(process.execPath, ['-e', `${tee}\n${runKitCall({ cwd: folder })}`], { env: childEnv() });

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
 * A verb leading its own process group, running runKit over one suite that holds
 * until it is ended, once that suite has started; the runner and the worker are
 * ended at the case's end if they outlive it.
 * @param {object} t - The case
 * @returns {Promise<{verb: object, runner: number, worker: number}>}
 */
async function holdingVerb(t) {
  const folder = writeTree({
    'hold.test.js': `const fs = require('node:fs');
const path = require('node:path');
const { test } = require(${JSON.stringify(KIT_DOOR)});
test('hold', async () => {
  ${RUNNER_PID}
  fs.writeFileSync(path.join(__dirname, 'runner.pid'), String(runner));
  fs.writeFileSync(path.join(__dirname, 'worker.pid'), String(process.ppid));
  await new Promise((resolve) => setTimeout(resolve, 100000));
});`,
  }, 'omega-run-kit-hold-');
  const pids = () => [pidIn(path.join(folder, 'runner.pid')), pidIn(path.join(folder, 'worker.pid'))];
  const verb = start(process.execPath, ['-e', runKitCall({ cwd: folder })], { env: childEnv(), detached: true });
  t.after(() => {
    for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });

  await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), 'the suite started'), { timeout: 30000, interval: 100 });
  const [runner, worker] = pids();
  return { verb, runner, worker };
}

describe('kitArgs', () => {
  test('a path and a filter pass through, and nothing is refused', () => {
    assert.deepStrictEqual(kitArgs({ _: ['test', 'test/build'], filter: 'sitemap' }), { paths: ['test/build'], filter: 'sitemap', refused: null, exitCode: 1 });
  });

  test('a universal alias or a target type id is a scope word, refused by name, exiting 1 alone and 3 under a brand fan-out', () => {
    for (const word of ['omega:', 'backend:', 'web:routes']) {
      const alone = kitArgs({ _: ['test', word] }, {});
      assert.strictEqual(alone.refused, `omega test refuses the scope word "${word}": a run takes suite paths, [paths] [--filter=<text>]`);
      assert.strictEqual(alone.exitCode, 1, word);
      assert.strictEqual(kitArgs({ _: ['test', word] }, FANOUT).exitCode, 3, word);
    }
  });

  test('a bare --filter, or one with no text, is refused by name rather than read as a filter', () => {
    for (const filter of [true, '']) {
      const { refused, filter: read, exitCode } = kitArgs({ _: ['test'], filter }, FANOUT);
      assert.strictEqual(refused, 'omega test refuses --filter with no text: a run takes suite paths, [paths] [--filter=<text>]');
      assert.strictEqual(read, null);
      assert.strictEqual(exitCode, 1);
    }
  });

  test('a gone runner flag is refused by name and exits 1, under a brand fan-out too', () => {
    const { refused, exitCode } = kitArgs({ _: ['test'], isolation: 'process' }, FANOUT);
    assert.ok(refused.includes('--isolation'), refused);
    assert.strictEqual(exitCode, 1);
  });

  test('a gone value-less flag, parsed as every verb parses it, keeps the path a positional and is refused by name', () => {
    for (const flag of ['offline', 'seed-campaigns']) {
      const argv = parseArgv(['test', `--${flag}`, 'test/x.test.js'], { booleans: GONE_SWITCHES });
      assert.deepStrictEqual(argv._, ['test', 'test/x.test.js'], `--${flag} took no value`);
      const { refused, exitCode } = kitArgs(argv, FANOUT);
      assert.ok(refused.includes(`--${flag}`), refused);
      assert.strictEqual(exitCode, 1);
    }
  });
});

describe('goneFlagRefusal', () => {
  test('names the first gone flag of the list it is given, and passes every other flag', () => {
    assert.strictEqual(goneFlagRefusal({ offline: true }, GONE_SWITCHES), 'omega test refuses --offline: a run takes suite paths, [paths] [--filter=<text>]');
    assert.strictEqual(goneFlagRefusal({ layer: 'background', filter: 'x' }, GONE_SWITCHES), null);
    assert.strictEqual(goneFlagRefusal({ layer: 'background' }), 'omega test refuses --layer: a run takes suite paths, [paths] [--filter=<text>]');
  });

  test('ends on the usage line it is given', () => {
    assert.strictEqual(goneFlagRefusal({ offline: true }, GONE_SWITCHES, 'a root run takes scopes, [scope]'), 'omega test refuses --offline: a root run takes scopes, [scope]');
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
