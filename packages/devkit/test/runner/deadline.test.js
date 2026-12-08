/**
 * Process isolation's `fileTimeout`: a file whose process outlives it is ended
 * with everything it started and fails as `file deadline`. Each run is one
 * createRunner config of _fixtures/deadline/drive.js in its own process.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { DEVKIT, cleanEnv, tempPath, takeFile, alive, endAlive } = require('./_fixtures/helpers.js');

const DRIVE = path.join(__dirname, '_fixtures', 'deadline', 'drive.js');
const PATIENCE = 30000;
// Cases 1 and 2 need a child to start and report inside it, which a loaded machine slows.
const FILE_TIMEOUT = 8000;
const ON_WINDOWS = process.platform === 'win32';

// A runner config that is valid apart from the knob a case varies.
const BASE = {
  framework: 'node',
  title: 'file deadline',
  projectRoot: DEVKIT,
  roots: [{ source: 'project', dir: path.join(DEVKIT, 'test') }],
  drivers: {},
  packageName: 'fixture-deadline-knobs',
  frameworkAliases: [],
};

/**
 * Drive one config and read back `{ result, error, reads }`. Every pid the
 * fixture records is force-ended in the case's `after`, whatever the result.
 */
function drive(t, config) {
  const out = tempPath('deadline.json');
  const recorded = tempPath('deadline-pids.txt');
  const pids = {};
  t.after(() => endAlive(Object.values(pids).flat()));

  const child = spawnSync(process.execPath, [DRIVE, JSON.stringify(config), out], {
    cwd: DEVKIT,
    env: cleanEnv({ FIXTURE_OUT: recorded }),
    encoding: 'utf8',
    timeout: PATIENCE,
  });
  for (const line of (takeFile(recorded) || '').split('\n').filter(Boolean)) {
    const [label, pid] = line.split(':');
    (pids[label] = pids[label] || []).push(Number(pid));
  }
  const written = takeFile(out);
  takeFile(`${out}.log`);
  const output = `${child.stdout || ''}${child.stderr || ''}`;
  if (!written) throw new Error(`drive.js wrote no result (exit ${child.status}, signal ${child.signal}):\n${output}`);
  return { ...JSON.parse(written), pids, output };
}

const deadlines = (result) => result.tests.filter((t) => t.name === 'file deadline');

// The one `file deadline` failure of a run, after checking it is the only one.
function theDeadline(t, run) {
  assert.strictEqual(run.error, null, run.output);
  const found = deadlines(run.result);
  assert.strictEqual(found.length, 1, JSON.stringify(run.result.tests));
  assert.strictEqual(found[0].status, 'fail');
  return found[0];
}

describe('file deadline', () => {
  test('case-1 a file that lingers after its last case fails as file deadline, saying every case reported, and the other file keeps its pass', { timeout: 90000 }, (t) => {
    const run = drive(t, { fixture: 'deadline/linger', fileTimeout: FILE_TIMEOUT });
    const deadline = theDeadline(t, run);

    assert.strictEqual(path.basename(deadline.file), 'b-linger.test.js');
    const { message } = deadline.error;
    assert.ok(message.includes(`file deadline ${FILE_TIMEOUT}ms`));
    assert.ok(message.includes('b-linger.test.js'));
    assert.ok(message.includes('never exited'));
    assert.ok(message.includes('every case'));
    assert.strictEqual(run.result.failed, 1, JSON.stringify(run.result.tests));

    const quick = run.result.tests.find((t) => t.name === 'a quick file passes and exits');
    assert.strictEqual(quick.status, 'pass', JSON.stringify(run.result.tests));
  });

  test('case-2 a file whose case outwaits fileTimeout fails as file deadline, naming the case in flight', { timeout: 90000 }, (t) => {
    const run = drive(t, { fixture: 'deadline/in-flight', fileTimeout: FILE_TIMEOUT });
    const deadline = theDeadline(t, run);

    assert.ok(deadline.error.message.includes(`file deadline ${FILE_TIMEOUT}ms`));
    assert.ok(deadline.error.message.includes('waits on a reply that never comes'));
  });

  test('case-3 a detached child the file started is gone after the deadline, and the failure carries its command', { skip: (ON_WINDOWS && 'the runner sweeps no process tree on Windows') || false, timeout: 90000 }, (t) => {
    const run = drive(t, { fixture: 'deadline/detached', fileTimeout: FILE_TIMEOUT });
    const deadline = theDeadline(t, run);
    const [sleep] = run.pids.sleep || [];

    assert.ok(sleep, run.output);
    assert.strictEqual(alive(sleep), false, `sleep ${sleep} outlived the file`);
    assert.strictEqual(alive(run.pids.pid[0]), false, 'the file process outlived its deadline');
    assert.ok(deadline.error.message.includes('sleep 300'));
  });

  test('case-4 a file whose process ignores the terminate signal is gone once the run ends', { timeout: 90000 }, (t) => {
    const run = drive(t, { fixture: 'deadline/deaf', fileTimeout: FILE_TIMEOUT });
    theDeadline(t, run);
    const [pid] = run.pids.pid || [];

    assert.ok(pid, run.output);
    assert.strictEqual(alive(pid), false, `the deaf file process ${pid} outlived the grace`);
  });

  test('case-5 files that exit inside fileTimeout report as before and read no process table', { timeout: 90000 }, (t) => {
    const run = drive(t, { fixture: 'pids', fileTimeout: 60000 });
    assert.strictEqual(run.error, null, run.output);
    assert.deepStrictEqual(run.result.tests.map((t) => `${t.name}:${t.status}`).sort(), ['records pid one:pass', 'records pid two:pass']);
    assert.strictEqual(run.result.failed, 0);
    assert.strictEqual(run.reads, 0, 'process table reads');

    // The count sees the runner's reads: a file past its deadline makes one.
    const late = drive(t, { fixture: 'deadline/linger', fileTimeout: FILE_TIMEOUT });
    assert.ok(late.reads >= (1), late.output);
  });

  test('case-6 createRunner refuses a fileTimeout that is not a whole number of 1 or more, naming the key', { timeout: 90000 }, () => {
    const { createRunner } = require('../../src/test/runner.js');

    assert.doesNotThrow(() => createRunner({ ...BASE, isolation: 'process', fileTimeout: 60000 }), 'a valid config');
    for (const fileTimeout of [0, 1.5, '60000']) {
      assert.throws(() => createRunner({ ...BASE, isolation: 'process', fileTimeout }), { message: /fileTimeout/ }, `fileTimeout ${JSON.stringify(fileTimeout)}`);
    }
  });

  test('case-7 createRunner refuses fileTimeout under isolation none, naming the key and the isolation', { timeout: 90000 }, () => {
    const { createRunner } = require('../../src/test/runner.js');

    assert.throws(() => createRunner({ ...BASE, isolation: 'none', fileTimeout: 60000 }), { message: /fileTimeout/ });
    assert.throws(() => createRunner({ ...BASE, isolation: 'none', fileTimeout: 60000 }), { message: /'none'/ });
  });
});
