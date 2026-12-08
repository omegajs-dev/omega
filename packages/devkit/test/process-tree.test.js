/**
 * src/process-tree.js on a real tree of three processes: a node process, its
 * child in a session of its own, and that child's child, which ignores the
 * terminate signal. Then `endProcesses` case by case: real children where a
 * signal must land, its `kill` and `alive` options as the seams where none can.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, alive, endTree, SPAWN_DEADLINE } = require('@omega.js/devkit/test');
const { readProcessTable, descendantsOf, endProcesses } = require('../src/process-tree.js');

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
  await t.waitFor(() => assert.ok(fs.existsSync(ready), `the ${kind} child never wrote its ready file`), { timeout: SPAWN_DEADLINE });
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

    await t.waitFor(() => assert.ok(allLevels(out), 'all three levels recorded their pids'), { timeout: SPAWN_DEADLINE });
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
    await t.waitFor(() => assert.ok(ended(first) && ended(second), 'both children exited on the ask'), { timeout: SPAWN_DEADLINE });
  });

  test('endProcesses forces a process that ignores the ask and lists it in forced', { skip: POSIX_ONLY }, async (t) => {
    const deaf = await startChild(t, 'deaf');
    const polite = await startChild(t, 'polite');

    const answer = await endProcesses([deaf.pid, polite.pid], { grace: GRACE });

    assert.deepStrictEqual(answer.forced, [deaf.pid]);
    assert.deepStrictEqual(answer.left, []);
    await t.waitFor(() => assert.ok(ended(deaf), 'the deaf child is gone'), { timeout: SPAWN_DEADLINE });
    assert.strictEqual(deaf.signalCode, 'SIGKILL', 'the deaf child ended on the force');
  });

  test('endProcesses never forces a survivor mayForce refuses and lists it in spared', { skip: POSIX_ONLY }, async (t) => {
    const refused = await startChild(t, 'deaf');
    const allowed = await startChild(t, 'deaf');

    const answer = await endProcesses([refused.pid, allowed.pid], { grace: GRACE, mayForce: (pid) => pid !== refused.pid });

    assert.deepStrictEqual(answer.spared, [refused.pid]);
    assert.deepStrictEqual(answer.forced, [allowed.pid]);
    await t.waitFor(() => assert.ok(ended(allowed), 'the allowed survivor is gone'), { timeout: SPAWN_DEADLINE });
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
