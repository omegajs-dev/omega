/**
 * src/process-tree.js on a real tree of three processes: a node process, its
 * child in a session of its own, and that child's child, which ignores the
 * terminate signal. Then `endProcesses` case by case: real children where a
 * signal must land, its `kill` and `alive` options as the seams where none can.
 * Then a table read that goes wrong, through a stand-in `ps` first on a child's PATH.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, run, start, verbEnv, askUntilEnded, alive, endTree, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { readProcessTable, readProcessRow, readProcessStart, descendantsOf, endProcesses } = require('../../src/process-tree.js');

// A case's cleanup: force each of its processes still standing.
const endAlive = (pids) => {
  for (const pid of pids.filter(alive)) endTree(pid, 'SIGKILL');
};

const GRACE = 300;
const POSIX_ONLY = process.platform === 'win32' && 'a child that ignores the ask needs POSIX signals';

// Ids no system hands out (past the largest pid_max), for the cases that never reach a process.
const NO_PROCESS = [4194400, 4194401, 4194402];

// A child that writes its ready file once its handler is set, so no signal lands before it.
// A `deaf` one ignores the ask; a `polite` one exits on it.
const CHILD = `
const fs = require('node:fs');
if (process.argv[2] === 'deaf') process.on('SIGTERM', () => {});
fs.writeFileSync(process.argv[1], 'ready');
setInterval(() => {}, 60000);
`;

async function startChild(t, kind) {
  const ready = path.join(mkTmp('end-processes-'), 'ready');
  const child = spawn(process.execPath, ['-e', CHILD, ready, kind], { stdio: 'ignore' });
  t.after(() => endAlive([child.pid]));
  await t.waitFor(() => assert.ok(fs.existsSync(ready), `the ${kind} child never wrote its ready file`), { timeout: SPAWN_TIMEOUT });
  return child;
}

// A `kill` option that records each signal; `send` decides whether it reaches the process.
function recordingKill({ send }) {
  const calls = [];
  const kill = (pid, signal) => {
    calls.push([pid, signal]);
    if (send) process.kill(pid, signal);
  };
  return { kill, calls, signals: (pid) => calls.filter(([p, s]) => p === pid && s !== 0).map(([, s]) => s) };
}

const ended = (child) => child.exitCode !== null || child.signalCode !== null;
const sorted = (pids) => [...pids].sort((x, y) => x - y);

// One level of the tree: record `<level>:<pid>`, stay alive, start the level below.
// Level 3 starts level 2 detached, in its own session; level 1 ignores SIGTERM.
const LEVEL = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [out, level] = process.argv.slice(1);
fs.appendFileSync(out, level + ':' + process.pid + '\\n');
setInterval(() => {}, 60000);
if (level === '1') process.on('SIGTERM', () => {});
else spawn(process.execPath, ['-e', process.env.TREE_LEVEL, out, String(level - 1)], { detached: level === '3', stdio: 'ignore' });
`;

// The pids recorded so far, by level.
function recorded(out) {
  const text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  return Object.fromEntries(text.split('\n').filter(Boolean).map((line) => line.split(':').map(Number)));
}

// The pids by level, once all three levels have written theirs.
function allLevels(out) {
  const levels = recorded(out);
  return levels[1] && levels[2] && levels[3] ? levels : null;
}

const pidOf = (entry) => Number(typeof entry === 'object' ? entry.pid : entry);

describe('process tree', () => {
  test('case-8 descendantsOf walks a real three-deep tree into a child\'s own session, and endProcesses ends it, forcing the deaf one', { skip: process.platform === 'win32' && 'the process tree is not swept on Windows' }, async (t) => {
    const out = path.join(mkTmp('process-tree-'), 'tree.txt');
    const top = spawn(process.execPath, ['-e', LEVEL, out, '3'], {
      env: { ...process.env, TREE_LEVEL: LEVEL },
      stdio: 'ignore',
    });
    t.after(() => endAlive([top.pid, ...Object.values(recorded(out))]));

    await t.waitFor(() => assert.ok(allLevels(out), 'all three levels recorded their pids'), { timeout: SPAWN_TIMEOUT });
    const levels = allLevels(out);
    assert.strictEqual(levels[3], top.pid);

    const below = descendantsOf(readProcessTable(), top.pid).map(pidOf).filter((pid) => pid !== top.pid);
    assert.deepStrictEqual(below.sort((x, y) => x - y), [levels[2], levels[1]].sort((x, y) => x - y));

    await endProcesses([levels[3], levels[2], levels[1]], { grace: 200 });
    for (const level of [3, 2, 1]) {
      assert.strictEqual(alive(levels[level]), false, `level ${level} (pid ${levels[level]}) still alive`);
    }
  });

  test('endProcesses sends no force when every process exits on the ask', { skip: POSIX_ONLY }, async (t) => {
    const first = await startChild(t, 'polite');
    const second = await startChild(t, 'polite');
    const { kill, calls } = recordingKill({ send: true });

    const answer = await endProcesses([first.pid, second.pid], { grace: GRACE, kill });

    assert.deepStrictEqual(answer, { forced: [], spared: [], left: [] });
    assert.deepStrictEqual(calls.filter(([, signal]) => signal === 'SIGKILL'), [], 'no force was sent');
    await t.waitFor(() => assert.ok(ended(first) && ended(second), 'both children exited on the ask'), { timeout: SPAWN_TIMEOUT });
  });

  test('endProcesses forces a process that ignores the ask and lists it in forced', { skip: POSIX_ONLY }, async (t) => {
    const deaf = await startChild(t, 'deaf');
    const polite = await startChild(t, 'polite');

    const answer = await endProcesses([deaf.pid, polite.pid], { grace: GRACE });

    assert.deepStrictEqual(answer.forced, [deaf.pid]);
    assert.deepStrictEqual(answer.left, []);
    await t.waitFor(() => assert.ok(ended(deaf), 'the deaf child is gone'), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(deaf.signalCode, 'SIGKILL', 'the deaf child ended on the force');
  });

  test('endProcesses never forces a survivor mayForce refuses and lists it in spared', { skip: POSIX_ONLY }, async (t) => {
    const refused = await startChild(t, 'deaf');
    const allowed = await startChild(t, 'deaf');

    const answer = await endProcesses([refused.pid, allowed.pid], { grace: GRACE, mayForce: (pid) => pid !== refused.pid });

    assert.deepStrictEqual(answer.spared, [refused.pid]);
    assert.deepStrictEqual(answer.forced, [allowed.pid]);
    await t.waitFor(() => assert.ok(ended(allowed), 'the allowed survivor is gone'), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(ended(refused), false, 'the refused survivor is still running');
  });

  test('endProcesses sends every signal through its kill option, the ask before the force', { skip: POSIX_ONLY }, async (t) => {
    // The recorder never passes a signal on, so a child still running proves none went around it.
    const child = await startChild(t, 'polite');
    const { kill, signals } = recordingKill({ send: false });

    await endProcesses([child.pid], { grace: GRACE, kill });

    assert.deepStrictEqual(signals(child.pid), ['SIGTERM', 'SIGKILL']);
    assert.strictEqual(ended(child), false, 'no signal reached the child outside the kill option');
  });

  test('endProcesses takes the survivors of each grace from its alive option', async () => {
    const [gone, forcedOnly, stubborn] = NO_PROCESS;
    // What the reader answers changes with each signal: one id goes on the ask, one on the force.
    const standing = new Set(NO_PROCESS);
    const forcedIds = [];
    const kill = (pid, signal) => {
      if (signal === 'SIGKILL') forcedIds.push(pid);
      if ((signal === 'SIGTERM' && pid === gone) || (signal === 'SIGKILL' && pid === forcedOnly)) standing.delete(pid);
    };

    const answer = await endProcesses(NO_PROCESS, { grace: GRACE, kill, alive: (pids) => pids.filter((pid) => standing.has(pid)) });

    assert.deepStrictEqual(sorted(forcedIds), sorted([forcedOnly, stubborn]), 'the force went to the survivors of the first grace');
    assert.deepStrictEqual(sorted(answer.forced), sorted([forcedOnly, stubborn]));
    assert.deepStrictEqual(answer.left, [stubborn], 'left is the survivors of the second grace');
  });

  test('endProcesses lists a survivor of the force in left', async () => {
    const [pid] = NO_PROCESS;

    const answer = await endProcesses([pid], { grace: GRACE, kill: () => {}, alive: (pids) => pids });

    assert.deepStrictEqual(answer.forced, [pid]);
    assert.deepStrictEqual(answer.left, [pid]);
  });
});

// A `ps` whose first read of each kind, the whole table or one process, a Ctrl+C ends, every later one the machine's own.
const CUT_ONCE = `if [ ! -e "$0.cut$1" ]; then : > "$0.cut$1"; kill -INT $$; fi
PATH="\${PATH#*:}"
exec ps "$@"`;

// A `ps` that answers no table and says why.
const BROKEN = `echo 'ps is out of order' >&2
exit 2`;

/** The PATH on which `ps` is a shell script of this body. */
function pathWithPs(body) {
  const dir = writeTree({ ps: `#!/bin/sh\n${body}\n` }, 'stand-in-ps-');
  fs.chmodSync(path.join(dir, 'ps'), 0o755);
  return `${dir}${path.delimiter}${process.env.PATH}`;
}

// A verb waiting on the three-level tree, its root leading a group: level 2 sits outside it, so a passed-on stop never reaches level 1.
const WAITING = `
const { startProgram } = require(${JSON.stringify(require.resolve('../../src/start-program.js'))});
startProgram(process.execPath, ['-e', process.env.TREE_LEVEL, process.argv[1], '3'], { ownGroup: true, stdio: 'ignore' }).closed.then(({ code }) => process.exit(code));
`;

// A verb over the same tree whose first stop only says it was heard, so a second ends it.
const SHRUGGING = `
const { spawn } = require('node:child_process');
const { onStopAsk } = require(${JSON.stringify(require.resolve('../../src/stop-signals.js'))});
spawn(process.execPath, ['-e', process.env.TREE_LEVEL, process.argv[1], '3'], { detached: true, stdio: 'ignore' });
onStopAsk(() => setTimeout(() => console.log('heard'), 10));
`;

// A verb whose first stop takes a moment to finish its teardown, then exits 0.
const FINISHING = `
const { onStopAsk } = require(${JSON.stringify(require.resolve('../../src/stop-signals.js'))});
setInterval(() => {}, 60000);
onStopAsk(() => setTimeout(() => process.exit(0), 100));
console.log('listening');
`;

// A `ps` slower than the window a copy of a signal has, as on a busy machine; its `reading` file says the read has begun.
const SLOW = `PATH="\${PATH#*:}"
: > "$READING"
sleep 1
exec ps "$@"`;

// A `ps` whose tables after the first show level 1's pid as a stranger's: another command, no parent of the tree's.
const RECYCLED = `PATH="\${PATH#*:}"
[ "$1" = -A ] || exec ps "$@"
if [ ! -e "$0.asked" ]; then : > "$0.asked"; exec ps "$@"; fi
pid=$(sed -n 's/^1://p' "$TREE_FILE")
ps "$@" | awk -v pid="$pid" '$1 == pid { $0 = $1 " 1 " $3 " /usr/bin/a-stranger" } { print }'`;

/**
 * A run of a verb on a stand-in `ps`, sent a SIGTERM once its tree stands, read to its end.
 * @param {object} t - The case, whose end ends what is left of the tree
 * @param {string} ps - The stand-in's body, `TREE_FILE` the tree's record in its reach
 * @param {string} [source] - The verb; SHRUGGING is sent one more SIGTERM
 * @returns {Promise<{status: number|null, stderr: string, levels: object}>} How it ended, and the tree's pids by level
 */
async function stopWaiting(t, ps, source = WAITING) {
  const out = path.join(mkTmp('process-tree-stop-'), 'tree.txt');
  const verb = start(process.execPath, ['-e', source, out], { env: verbEnv({ TREE_LEVEL: LEVEL, TREE_FILE: out, PATH: pathWithPs(ps) }) });
  t.after(() => endAlive(Object.values(recorded(out))));
  await t.waitFor(() => assert.ok(allLevels(out), `all three levels recorded their pids\n${verb.output()}`), { timeout: SPAWN_TIMEOUT });
  verb.child.kill('SIGTERM');
  const { status } = await (source === SHRUGGING ? askUntilEnded(t, verb, () => assert.match(verb.output(), /heard/), 'SIGTERM') : verb.done);
  return { status, stderr: verb.stderr(), levels: allLevels(out) };
}

describe('a process-table read that goes wrong', { skip: process.platform === 'win32' && 'no ps on Windows' }, () => {
  test('a stop whose read a signal cut short still ends the whole tree, the part outside the child\'s group too', async (t) => {
    const { status, stderr, levels } = await stopWaiting(t, CUT_ONCE);

    assert.deepStrictEqual(Object.values(levels).filter(alive), [], stderr);
    assert.strictEqual(status, 143, stderr);
    assert.strictEqual(stderr, '');
  });

  test('a stop whose ps fails says so with the reason, and still stops the child and answers the signal', async (t) => {
    const { status, stderr, levels } = await stopWaiting(t, BROKEN);

    assert.match(stderr, /process table could not be read: [^]*ps is out of order/);
    assert.strictEqual(alive(levels[3]), false, 'the child ended');
    assert.strictEqual(status, 143, stderr);
  });

  for (const [when, source] of [['a stop passed on to a child', WAITING], ['a second stop', SHRUGGING]]) {
    test(`${when} spares a pid that runs another command than it did at the ask, and ends the rest of the tree`, async (t) => {
      const { status, stderr, levels } = await stopWaiting(t, RECYCLED, source);

      assert.strictEqual(status, 143, stderr);
      assert.strictEqual(alive(levels[1]), true, 'the stranger was signalled');
      await t.waitFor(() => assert.deepStrictEqual([levels[2], levels[3]].filter(alive), [], stderr), { timeout: SPAWN_TIMEOUT });
    });
  }

  test('a copy of the stop that lands during a slow read is the same ask, so the teardown runs to its end', async (t) => {
    const reading = path.join(mkTmp('process-tree-copy-'), 'reading');
    const verb = start(process.execPath, ['-e', FINISHING], { env: verbEnv({ READING: reading, PATH: pathWithPs(SLOW) }) });
    await t.waitFor(() => assert.match(verb.output(), /listening/), { timeout: SPAWN_TIMEOUT });

    verb.child.kill('SIGINT');
    await t.waitFor(() => assert.ok(fs.existsSync(reading), verb.output()), { timeout: SPAWN_TIMEOUT });
    verb.child.kill('SIGINT');

    const { status } = await verb.done;
    assert.strictEqual(status, 0, verb.stderr());
  });

  test('a read that fails is thrown with its reason, whether ps fails or is not there', () => {
    const read = `require(${JSON.stringify(require.resolve('../../src/process-tree.js'))}).readProcessTable()`;
    for (const [env, reason] of [[pathWithPs(BROKEN), /ps is out of order/], [mkTmp('no-ps-'), /ENOENT/]]) {
      const { status, stderr } = run(process.execPath, ['-e', read], { env: verbEnv({ PATH: env }) });
      assert.strictEqual(status, 1, stderr);
      assert.match(stderr, /process table could not be read/);
      assert.match(stderr, reason);
    }
  });
});

describe('a read of one process', { skip: process.platform === 'win32' && 'no ps on Windows' }, () => {
  // The read of this process's own pid in a child on a stand-in `ps`.
  const readOn = (ps) => run(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(require.resolve('../../src/process-tree.js'))}).readProcessRow(${process.pid})))`], { env: verbEnv({ PATH: ps }) });

  test('answers a live pid\'s row, its whole command line, and null once the pid is gone', async (t) => {
    const source = `setInterval(() => {}, 1000); // ${'long '.repeat(100)}end`;
    const child = spawn(process.execPath, ['-e', source], { stdio: 'ignore' });
    t.after(() => endAlive([child.pid]));

    const row = readProcessRow(child.pid);
    assert.deepStrictEqual({ ...row, command: null }, { pid: child.pid, ppid: process.pid, uid: process.getuid(), command: null });
    assert.ok(row.command.endsWith(source), row.command);

    child.kill('SIGKILL');
    await t.waitFor(() => assert.ok(ended(child), 'the child ended'), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(readProcessRow(child.pid), null);
  });

  test('answers one start for a live pid on every read, and null for one that ended, collected or not', async (t) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    t.after(() => endAlive([child.pid]));
    const start = readProcessStart(child.pid);
    assert.ok(start);
    assert.strictEqual(readProcessStart(child.pid), start);

    // No turn of the loop from here to its read, so this process, its parent, cannot collect it
    child.kill('SIGKILL');
    let looks = 0;
    while (!/defunct/.test(readProcessRow(child.pid).command)) assert.ok(looks++ < 1000, 'the child ended');
    assert.strictEqual(readProcessStart(child.pid), null);

    await t.waitFor(() => assert.ok(ended(child), 'the child was collected'), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(readProcessStart(child.pid), null);
  });

  test('a read a signal cut short is made again', () => {
    const { status, stdout, stderr } = readOn(pathWithPs(CUT_ONCE));

    assert.strictEqual(status, 0, stderr);
    assert.strictEqual(JSON.parse(stdout).pid, process.pid);
  });

  test('any other failure is thrown with its reason, a ps that exits 1 saying why among them, never read as gone', () => {
    for (const [ps, reason] of [[pathWithPs(BROKEN), /ps is out of order/], [pathWithPs("echo 'no more processes' >&2\nexit 1"), /no more processes/], [pathWithPs('exit 0'), /no row/], [mkTmp('no-ps-'), /ENOENT/]]) {
      const { status, stdout, stderr } = readOn(ps);
      assert.strictEqual(status, 1, `${reason}: ${stdout}`);
      assert.ok(stderr.includes(`process ${process.pid} could not be read`), stderr);
      assert.match(stderr, reason);
    }
  });
});
