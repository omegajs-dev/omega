/**
 * Process isolation's `concurrency` and `serial` knobs and a root's `cwd`.
 * Each run is one createRunner config of _fixtures/concurrency/drive.js in
 * its own process; a fixture case records its start and end, or its cwd.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { DEVKIT, cleanEnv, fixtureDir, tempPath, removeAll, takeFile } = require('./_fixtures/helpers.js');

const DRIVE = path.join(fixtureDir('concurrency'), 'drive.js');
const SPAWN_TIMEOUT = 60000;
const NODE_MAJOR = Number(process.versions.node.split('.')[0]);

// A runner config that is valid apart from the knob a case varies.
const BASE = {
  framework: 'node',
  title: 'concurrency knobs',
  projectRoot: DEVKIT,
  roots: [{ source: 'project', dir: path.join(DEVKIT, 'test') }],
  drivers: {},
  packageName: 'fixture-conc-knobs',
  frameworkAliases: [],
};

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

// Every `<label>.json` a fixture case wrote, by label.
function readRecords(dir) {
  const records = {};
  for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const record = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    records[record.label] = record;
  }
  return records;
}

/**
 * Drive one config. stdout and stderr share one file, so `output` keeps the
 * order the reporter wrote in. The tee is skipped under CI, so the child runs
 * as a local one; `env` adds to the child's clean env.
 */
function drive(config, env = {}) {
  const out = tempPath('conc.json');
  const recordDir = tempPath('conc-records');
  const combined = tempPath('conc-output.txt');
  fs.mkdirSync(recordDir);
  const fd = fs.openSync(combined, 'w');
  let child;
  try {
    child = spawnSync(process.execPath, [DRIVE, JSON.stringify(config), out], {
      cwd: DEVKIT,
      env: cleanEnv({ FIXTURE_OUT: recordDir, CI: undefined, GITHUB_ACTIONS: undefined, ...env }),
      stdio: ['ignore', fd, fd],
      timeout: SPAWN_TIMEOUT,
    });
  } finally {
    fs.closeSync(fd);
  }
  const output = stripAnsi(takeFile(combined) || '');
  const written = takeFile(out);
  const log = stripAnsi(takeFile(`${out}.log`) || '');
  const records = readRecords(recordDir);
  removeAll(recordDir);
  if (!written) throw new Error(`drive.js wrote no result (exit ${child.status}):\n${output}`);
  return { ...JSON.parse(written), output, log, records };
}

const overlaps = (x, y) => x.start < y.end && y.start < x.end;

// Every pair of recorded runs whose spans overlap, as `x+y`.
function overlappingPairs(records) {
  const runs = Object.values(records);
  return runs.flatMap((x, i) => runs.slice(i + 1).filter((y) => overlaps(x, y)).map((y) => `${x.label}+${y.label}`));
}

const order = (result) => result.tests.map((t) => `${path.basename(t.file)}:${t.name}`);

// The owner of each marker, in the order the markers appear in `text`.
function ownersInOrder(text, markers) {
  return Object.entries(markers)
    .flatMap(([owner, list]) => list.map((marker) => ({ owner, marker, at: text.indexOf(marker) })))
    .sort((x, y) => x.at - y.at)
    .map(({ owner, marker, at }) => (at === -1 ? `${owner}:missing ${marker}` : owner));
}

describe('concurrency', () => {
  test('case-128 concurrency 3 overlaps file runs, concurrency 1 runs them one at a time', { timeout: 90000 }, () => {
    const wide = drive({ fixture: 'overlap', isolation: 'process', concurrency: 3 });
    assert.strictEqual(wide.error, null, wide.output);
    assert.deepStrictEqual(Object.keys(wide.records).sort(), ['a', 'b', 'c'], wide.output);
    assert.ok(overlappingPairs(wide.records).length >= (1), JSON.stringify(wide.records));

    const narrow = drive({ fixture: 'overlap', isolation: 'process', concurrency: 1 });
    assert.strictEqual(narrow.error, null, narrow.output);
    assert.deepStrictEqual(Object.keys(narrow.records).sort(), ['a', 'b', 'c'], narrow.output);
    assert.deepStrictEqual(overlappingPairs(narrow.records), [], JSON.stringify(narrow.records));
  });

  test('process isolation with no concurrency set overlaps file runs', { skip: os.availableParallelism() < 3 && 'the parallel default needs three or more cores', timeout: 90000 }, () => {
    const run = drive({ fixture: 'overlap', isolation: 'process' });
    assert.strictEqual(run.error, null, run.output);
    assert.deepStrictEqual(Object.keys(run.records).sort(), ['a', 'b', 'c'], run.output);
    assert.ok(overlappingPairs(run.records).length >= (1), JSON.stringify(run.records));
  });

  test('case-129 under concurrency the report lists files in discovery order though the first ended last', { timeout: 90000 }, () => {
    const wide = drive({ fixture: 'overlap', isolation: 'process', concurrency: 3, reporter: 'pretty' });
    assert.strictEqual(wide.error, null, wide.output);
    const { a, b, c } = wide.records;
    assert.ok(a && b && c, wide.output);
    assert.ok(a.end > b.end, 'a ended after b');
    assert.ok(a.end > c.end, 'a ended after c');

    const at = (name) => wide.output.indexOf(name);
    assert.ok(at('a runs longest') > (-1), wide.output);
    assert.ok(at('a runs longest') < at('b runs short'), wide.output);
    assert.ok(at('b runs short') < at('c runs short'), wide.output);

    const narrow = drive({ fixture: 'overlap', isolation: 'process', concurrency: 1 });
    assert.strictEqual(narrow.error, null, narrow.output);
    assert.deepStrictEqual(order(wide.result), order(narrow.result));
  });

  test('case-130 under concurrency a line a file writes to stdout sits with its own cases, in the output and the log', { timeout: 90000 }, () => {
    const run = drive({ fixture: 'output', isolation: 'process', concurrency: 2, reporter: 'pretty' });
    assert.strictEqual(run.error, null, run.output);
    assert.strictEqual(run.result.passed, 2, run.output);

    const markers = {
      alpha: ['output alpha', 'ALPHA LINE', 'alpha case'],
      beta: ['output beta', 'BETA LINE', 'beta case'],
    };
    const grouped = ['alpha', 'alpha', 'alpha', 'beta', 'beta', 'beta'];
    assert.deepStrictEqual(ownersInOrder(run.output, markers), grouped, run.output);
    assert.deepStrictEqual(ownersInOrder(run.log, markers), grouped, run.log);
  });

  test('case-131 a serial directory runs alone, after every other file ended', { timeout: 90000 }, () => {
    const run = drive({ fixture: 'serial', isolation: 'process', concurrency: 3, serial: ['watch'] });
    assert.strictEqual(run.error, null, run.output);
    const { alpha, zulu, 'watch-one': one, 'watch-two': two } = run.records;
    assert.ok(alpha && zulu && one && two, JSON.stringify(run.records));

    const records = JSON.stringify(run.records);
    for (const watched of [one, two]) {
      const others = Object.values(run.records).filter((record) => record !== watched);
      assert.deepStrictEqual(others.filter((other) => overlaps(watched, other)).map((o) => o.label), [], `${watched.label} ran alone: ${records}`);
      assert.ok(watched.start >= Math.max(alpha.end, zulu.end), `${watched.label} started after the others ended: ${records}`);
    }
  });

  test('case-132 createRunner refuses a concurrency that is not a whole number of 1 or more, and either knob without process isolation', { timeout: 90000 }, () => {
    const { createRunner } = require('../../src/test/runner.js');

    assert.doesNotThrow(() => createRunner({ ...BASE, isolation: 'process', concurrency: 2, serial: ['watch'] }), 'a valid config');
    for (const concurrency of [0, 1.5, '2']) {
      assert.throws(() => createRunner({ ...BASE, isolation: 'process', concurrency }), { message: /concurrency/ }, `concurrency ${JSON.stringify(concurrency)}`);
    }
    assert.throws(() => createRunner({ ...BASE, isolation: 'none', concurrency: 2 }), { message: /isolation: 'process'/ });
    assert.throws(() => createRunner({ ...BASE, isolation: 'none', serial: ['watch'] }), { message: /isolation: 'process'/ });
  });

  test('case-133 a root cwd is its files\' cwd under process isolation, and a root without one takes the runner\'s', { skip: NODE_MAJOR < 23 && 'a root cwd under process isolation needs Node 23', timeout: 90000 }, () => {
    const run = drive({
      fixture: 'cwd',
      isolation: 'process',
      roots: [{ dir: 'with-cwd', cwd: '.' }, { dir: 'without-cwd' }],
    });
    assert.strictEqual(run.error, null, run.output);
    const { 'with-cwd': withCwd, 'without-cwd': withoutCwd } = run.records;
    assert.ok(withCwd && withoutCwd, `${JSON.stringify(run.records)}\n${run.output}`);

    assert.strictEqual(fs.realpathSync(withCwd.cwd), fs.realpathSync(path.join(fixtureDir('concurrency'), 'cwd')));
    assert.strictEqual(fs.realpathSync(withoutCwd.cwd), fs.realpathSync(DEVKIT));
  });

  test('below Node 23 a run that selects a file from a root whose cwd is not the runner\'s fails before any file runs, naming the version and the root', { timeout: 90000 }, () => {
    const fixture = path.join(fixtureDir('concurrency'), 'cwd');
    const roots = [{ dir: 'with-cwd', cwd: '.' }, { dir: 'without-cwd' }];

    const refused = drive({ fixture: 'cwd', isolation: 'process', roots, node: '22.12.0' });
    assert.strictEqual(refused.error, null, refused.output);
    assert.strictEqual(refused.result.failed, 1, JSON.stringify(refused.result.tests));
    assert.strictEqual(refused.result.passed, 0);
    const { message } = refused.result.tests[0].error;
    assert.ok(message.includes('Node 22.12.0'));
    assert.ok(message.includes(`${path.join(fixture, 'with-cwd')} sets cwd ${fixture}`));
    assert.deepStrictEqual(refused.records, {}, 'no file ran');

    // A scope that selects none of that root's files runs on Node 22 as before.
    const scoped = drive({ fixture: 'cwd', isolation: 'process', roots, node: '22.12.0', targets: ['y'] });
    assert.strictEqual(scoped.error, null, scoped.output);
    assert.strictEqual(scoped.result.failed, 0, JSON.stringify(scoped.result.tests));
    assert.strictEqual(scoped.result.passed, 1, scoped.output);
    assert.deepStrictEqual(Object.keys(scoped.records), ['without-cwd']);

    // A root whose cwd is the runner's own needs no newer Node.
    const own = drive({ fixture: 'cwd', isolation: 'process', roots: [{ dir: 'with-cwd', cwd: path.relative(fixture, DEVKIT) }], node: '22.12.0' });
    assert.strictEqual(own.error, null, own.output);
    assert.strictEqual(own.result.passed, 1, JSON.stringify(own.result.tests));
  });

  test('a process-isolated runner started under an inherited NODE_TEST_CONTEXT still runs its files\' cases', { timeout: 90000 }, () => {
    const run = drive({ fixture: 'overlap', isolation: 'process', concurrency: 3 }, { NODE_TEST_CONTEXT: 'child-v8' });
    assert.strictEqual(run.error, null, run.output);
    assert.strictEqual(run.result.failed, 0, JSON.stringify(run.result.tests));
    assert.strictEqual(run.result.passed, 3, run.output);
    assert.deepStrictEqual(Object.keys(run.records).sort(), ['a', 'b', 'c']);
  });

  test('createRunner under process isolation refuses a node -e host, naming -e', { timeout: 90000 }, () => {
    const runner = path.join(DEVKIT, 'src', 'test', 'runner.js');
    const config = JSON.stringify({ ...BASE, isolation: 'process' });
    const script = `try { require(${JSON.stringify(runner)}).createRunner(${config}); console.log('no refusal'); } catch (e) { console.log(e.message); }`;
    const result = spawnSync(process.execPath, ['-e', script], { cwd: DEVKIT, env: cleanEnv(), encoding: 'utf8', timeout: SPAWN_TIMEOUT });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes('`node -e`'), result.stderr);
    assert.ok(!result.stdout.includes('no refusal'));
  });

  test('case-134 one failing file under concurrency fails the run and leaves the other files passed', { timeout: 90000 }, () => {
    const run = drive({ fixture: 'failing', isolation: 'process', concurrency: 3 });
    assert.strictEqual(run.error, null, run.output);
    assert.strictEqual(run.result.failed, 1, JSON.stringify(run.result.tests));
    assert.strictEqual(run.result.passed, 2);

    const statusOf = (name) => (run.result.tests.find((t) => t.name === name) || {}).status;
    assert.strictEqual(statusOf('a passes'), 'pass');
    assert.strictEqual(statusOf('c passes'), 'pass');
    assert.strictEqual(statusOf('b fails on purpose'), 'fail');
  });

  test('the runner\'s defaultTimeout reaches each process-isolated child', { timeout: 90000 }, () => {
    const short = drive({ fixture: 'timeout', isolation: 'process', defaultTimeout: 50 });
    assert.strictEqual(short.error, null, short.output);
    assert.strictEqual(short.result.failed, 1, JSON.stringify(short.result.tests));
    assert.strictEqual(short.result.tests[0].error.message, 'Test timeout', short.output);

    const long = drive({ fixture: 'timeout', isolation: 'process', defaultTimeout: 1000 });
    assert.strictEqual(long.error, null, long.output);
    assert.strictEqual(long.result.passed, 1, JSON.stringify(long.result.tests));
  });
});
