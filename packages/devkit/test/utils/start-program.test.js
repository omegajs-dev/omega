/**
 * startProgram and the guard beside it: however a command ends, the program it
 * started ends with it. Each case is a real command, a node of its own in a
 * scratch folder, whose program starts a holder: a child in a process group of
 * its own, holding a port, as a java emulator does. The case reads their pids
 * and the port from the files they write, and ends at its end what is left.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, needs, start, alive, endTree, pidIn, mkTmp, writeTree, verbEnv, askUntilEnded, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { isPortFree } = require('@omega.js/config');
const { readProcessTable, descendantsOf } = require('../../src/process-tree.js');

const START_PROGRAM = require.resolve('../../src/start-program.js');
const GUARD = require.resolve('../../src/guard-process.js');

// The child of a program that no signal to the program's group reaches: it names its pid and the port it holds.
const HOLDER = `const fs = require('node:fs');
const server = require('node:net').createServer();
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync('holder.port', String(server.address().port));
  fs.writeFileSync('holder.pid', String(process.pid));
});`;

// A program, then whatever <then> does once its holder is up; the holder's <stdio> is none of the program's by default.
const program = (then = '', stdio = 'ignore') => `const fs = require('node:fs');
const { spawn } = require('node:child_process');
spawn(process.execPath, ['-e', ${JSON.stringify(HOLDER)}], { detached: true, stdio: ${JSON.stringify(stdio)} }).unref();
setInterval(() => {}, 1000);
fs.writeFileSync('program.pid', String(process.pid));
const there = (name) => new Promise((resolve) => { const look = setInterval(() => { if (fs.existsSync(name)) { clearInterval(look); resolve(); } }, 20); });
${then}`;

/** The source of a command that runs `body`, with `fs`, `startProgram` and `node(source, options)`, which starts one, in reach. */
const command = (body) => `const fs = require('node:fs');
const { startProgram } = require(${JSON.stringify(START_PROGRAM)});
const node = (source, options) => startProgram(process.execPath, ['-e', source], { stdio: 'ignore', ...options });
${body}`;

// Notes each stop signal a process hears, under its name.
const noting = (name) => `for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => require('node:fs').appendFileSync('heard', '${name} ' + signal + '\\n'));`;

// A command that waits for one program, then exits as the stop or the program says. <first> runs ahead of it.
const waiting = (source, options = {}, first = '') => command(`${first}
node(${JSON.stringify(source)}, ${JSON.stringify(options)}).closed.then(({ code, stopped }) => {
  process.exit(stopped ? 128 + require('node:os').constants.signals[stopped] : code);
});`);

// Three commands, each the next one's, over a program whose teardown takes a moment; <options> start the second one.
const threeDeep = (options, stdio = 'ignore') => {
  const teardown = program(`${noting('program')}
process.once('SIGINT', () => setTimeout(() => { fs.writeFileSync('torn-down', ''); process.exit(0); }, 1000));`);
  const inner = waiting(waiting(teardown, { stdio }, noting('third')), { stdio }, noting('second'));
  return waiting(inner, { stdio, ...options }, `${noting('first')} fs.writeFileSync('first.pid', String(process.pid));`);
};

// A plain program, as the kit's runner is one: <source> runs in a session of its own under it, then whatever <then> does.
const detaching = (source, then = '') => `const fs = require('node:fs');
require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(source)}], { detached: true, stdio: 'ignore' });
setInterval(() => {}, 1000);
${then}`;

/** What the processes of a case heard, one line for each signal, sorted. */
const heardIn = (dir) => fs.readFileSync(path.join(dir, 'heard'), 'utf8').trim().split('\n').sort();

/** The PATH on which `ps` runs `instead` for the arguments that hold `asked`, and answers every other read. */
function pathWithPs(asked, instead) {
  const dir = writeTree({ ps: `#!/bin/sh\ncase "$*" in *"${asked}"*) ${instead};; esac\nPATH="\${PATH#*:}"\nexec ps "$@"\n` }, 'stand-in-ps-');
  fs.chmodSync(path.join(dir, 'ps'), 0o755);
  return `${dir}${path.delimiter}${process.env.PATH}`;
}

const pathWithoutPs = (asked) => pathWithPs(asked, "echo 'ps is out of order' >&2; exit 2");

/** Force each of `pids` that still runs: a case's cleanup. */
const endAlive = (pids) => pids.filter((pid) => pid > 0 && alive(pid)).forEach((pid) => endTree(pid, 'SIGKILL'));

/**
 * Start a command and wait until its program's holder has its port.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string} source - The command's source, its cwd a scratch folder
 * @param {object} [env] - Variables of its own
 * @returns {Promise<{run: object, dir: string, pids: number[], port: number, guards: number[]}>} The command, the folder, the
 *   pids of the program and its holder, the holder's port, and the helper processes of the commands under way
 */
async function startCommand(t, source, env = {}) {
  const dir = mkTmp('start-program-');
  const run = start(process.execPath, ['-e', source], { cwd: dir, env: verbEnv(env), timeout: SPAWN_TIMEOUT });
  const pids = () => ['program', 'holder'].map((name) => pidIn(path.join(dir, `${name}.pid`)));
  let under = [];
  t.after(async () => {
    endAlive([...under, ...descendantsOf(readProcessTable(), run.pid), ...pids()]);
    await run.end('SIGKILL');
  });
  await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

  const table = readProcessTable();
  under = descendantsOf(table, run.pid);
  const guards = table.filter((row) => under.includes(row.pid) && row.command.includes('guard-process')).map((row) => row.pid);
  return { run, dir, pids: pids(), port: Number(fs.readFileSync(path.join(dir, 'holder.port'), 'utf8')), guards };
}

/** Wait until none of `pids` runs and `port` can be taken again. */
async function allGone(t, pids, port) {
  await t.waitFor(() => assert.deepStrictEqual(pids.filter(alive), []), { timeout: SPAWN_TIMEOUT });
  assert.strictEqual(await isPortFree(port), true, `port ${port} is still held`);
}

describe('a command that started a program', { skip: process.platform === 'win32' && 'Windows has no process list to prove a program by' }, () => {
  for (const [how, signal, body] of [
    ['ended by force', 'SIGKILL', ''],
    ['that dies of an uncaught throw', 'SIGUSR2', "process.once('SIGUSR2', () => { throw new Error('a bug in the command'); });"],
  ]) {
    test(`${how} leaves neither the program nor what that started, and the port they held can be taken`, async (t) => {
      const { run, pids, port, guards } = await startCommand(t, command(`${body} node(${JSON.stringify(program())});`));

      run.child.kill(signal);
      await run.done;

      await allGone(t, [...pids, ...guards], port);
    });
  }

  test('whose program ended by itself hears its code, exits by itself, and leaves no helper behind', async (t) => {
    const ends = program("there('finish').then(() => process.exit(7));");
    const { run, dir, pids, guards } = await startCommand(t, command(`node(${JSON.stringify(ends)}).closed.then((end) => console.log(JSON.stringify(end)));`));
    assert.strictEqual(guards.length, 1, `one helper beside the command: ${guards}`);
    // Its holder goes first: what a program that ended well left running is its own
    process.kill(pids[1], 'SIGKILL');

    fs.writeFileSync(path.join(dir, 'finish'), '');
    const { status, timedOut } = await run.done;

    assert.deepStrictEqual({ status, timedOut }, { status: 0, timedOut: false }, run.output());
    assert.deepStrictEqual(JSON.parse(run.stdout()), { code: 7, stopped: null });
    await t.waitFor(() => assert.deepStrictEqual(guards.filter(alive), [], 'the helper went with the command'), { timeout: SPAWN_TIMEOUT });
  });

  test('started by another command that is ended by force goes too, its program and both helpers with it', async (t) => {
    const { run, pids, port, guards } = await startCommand(t, command(`node(${JSON.stringify(waiting(program()))});`));
    assert.strictEqual(guards.length, 2, `a helper beside each command: ${guards}`);

    run.child.kill('SIGKILL');
    await run.done;

    await allGone(t, [...pids, ...guards], port);
  });

  test('asked to stop ends it all before it exits with the signal\'s code', async (t) => {
    const { run, pids, port, guards } = await startCommand(t, waiting(program()));

    run.child.kill('SIGTERM');
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.deepStrictEqual([...pids, ...guards].filter(alive), [], 'gone by the time the command exits');
    assert.strictEqual(await isPortFree(port), true, `port ${port} is still held`);
  });

  test('that gives up on it ends it all, hears its own reason, and goes on', async (t) => {
    const givingUp = `const controller = new AbortController();
const look = setInterval(() => { if (fs.existsSync('give-up')) { clearInterval(look); controller.abort(new Error('no longer wanted')); } }, 20);
node(${JSON.stringify(program())}, { signal: controller.signal }).closed
  .then(() => console.log('ended well'), (error) => console.log(error.message))
  .then(() => console.log('going on'));`;
    const { run, dir, pids, port } = await startCommand(t, command(givingUp));

    fs.writeFileSync(path.join(dir, 'give-up'), '');
    const { status, timedOut } = await run.done;

    assert.deepStrictEqual({ status, timedOut }, { status: 0, timedOut: false }, run.output());
    assert.strictEqual(run.stdout(), 'no longer wanted\ngoing on\n');
    await allGone(t, pids, port);
  });

  test('asked to stop ends a holder that keeps its ended program\'s output open, and signals no pid its program gave back', async (t) => {
    // Every signal the command sends goes out; one to its program after that exited is noted too
    const watched = `const kill = process.kill;
let child = null;
process.kill = (pid, signal) => {
  if (signal !== 0 && child !== null && Math.abs(pid) === child.pid && (child.exitCode !== null || child.signalCode !== null)) fs.appendFileSync('late', signal + ' ');
  return kill.call(process, pid, signal);
};
const started = node(${JSON.stringify(program('', ['ignore', 'inherit', 'inherit']))}, { stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true });
child = started.child;
started.closed.then(({ code }) => { process.exitCode = code; });`;
    const { run, dir, pids, port } = await startCommand(t, command(watched));

    run.child.kill('SIGTERM');
    const { status, timedOut } = await run.done;

    assert.deepStrictEqual({ status, timedOut }, { status: 143, timedOut: false }, run.output());
    assert.strictEqual(fs.existsSync(path.join(dir, 'late')), false, 'the program\'s pid was signalled after its exit');
    await allGone(t, pids, port);
  });

  for (const [how, ownGroup] of [['', false], [' and the first below in a group of its own', true]]) {
    test(`three deep and on no terminal${how}, passes one stop on once at each level, and the innermost teardown finishes`, async (t) => {
      const { run, dir, pids, port } = await startCommand(t, threeDeep({ ownGroup }));

      run.child.kill('SIGTERM');
      const { status } = await run.done;

      assert.strictEqual(status, 143, run.output());
      assert.strictEqual(fs.existsSync(path.join(dir, 'torn-down')), true, 'the innermost teardown was cut short');
      assert.deepStrictEqual(heardIn(dir), ['first SIGTERM', 'program SIGINT', 'second SIGINT', 'third SIGINT']);
      await allGone(t, pids, port);
    });

    test(`over a plain program${ownGroup ? ' in a group of its own' : ''} that detached another command, passes it one stop and ends with nothing left`, async (t) => {
      const { run, dir, pids, port, guards } = await startCommand(t, waiting(detaching(waiting(program(), {}, noting('detached'))), { ownGroup }));
      assert.strictEqual(guards.length, 2, `a helper beside each command: ${guards}`);

      run.child.kill('SIGTERM');
      const { status, timedOut } = await run.done;

      assert.deepStrictEqual({ status, timedOut }, { status: 143, timedOut: false }, run.output());
      assert.deepStrictEqual(heardIn(dir), ['detached SIGINT']);
      await allGone(t, [...pids, ...guards], port);
    });
  }

  test('whose program leads a group of its own reaches a member of it whose parent had gone before the stop, and ends it', async (t) => {
    // Notes each signal and leaves on none, so only the force ends it; it is ready once its parent is gone
    const orphan = `${noting('orphan')}
setInterval(() => { if (process.ppid !== Number(process.argv[1])) require('node:fs').writeFileSync('orphan.pid', String(process.pid)); }, 20);`;
    const forking = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(orphan)}, process.pid], { stdio: 'ignore' }).on('spawn', () => process.exit(0));`;
    const { run, dir, pids, port } = await startCommand(t, waiting(program(`spawn(process.execPath, ['-e', ${JSON.stringify(forking)}], { stdio: 'ignore' });`), { ownGroup: true }));
    const left = () => pidIn(path.join(dir, 'orphan.pid'));
    t.after(() => endAlive([left()]));
    await t.waitFor(() => assert.ok(left() > 0, run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

    run.child.kill('SIGTERM');
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.deepStrictEqual(heardIn(dir), ['orphan SIGINT', 'orphan SIGTERM'], 'asked once by the stop, then ended as what the program left');
    await allGone(t, [...pids, left()], port);
  });

  test('passes the one stop to a command that started its first program only after the stop was heard', async (t) => {
    // The plain program ends on the stop once the command it detached has its own program up
    const late = `const there = setInterval(() => { if (require('node:fs').existsSync('go')) { clearInterval(there); begin(); } }, 20);
function begin() { ${waiting(program(), {}, noting('late'))} }`;
    const plain = detaching(late, `fs.writeFileSync('plain.pid', String(process.pid));
process.once('SIGINT', () => { fs.writeFileSync('go', ''); setInterval(() => { if (fs.existsSync('holder.pid')) process.exit(0); }, 20); });`);
    const dir = mkTmp('start-program-');
    const run = start(process.execPath, ['-e', waiting(plain)], { cwd: dir, env: verbEnv(), timeout: SPAWN_TIMEOUT });
    const pids = () => ['program', 'holder'].map((name) => pidIn(path.join(dir, `${name}.pid`)));
    t.after(async () => {
      endAlive([...descendantsOf(readProcessTable(), run.pid), ...pids()]);
      await run.end('SIGKILL');
    });
    await t.waitFor(() => assert.ok(pidIn(path.join(dir, 'plain.pid')) > 0, run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

    run.child.kill('SIGTERM');
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.deepStrictEqual(heardIn(dir), ['late SIGINT']);
    await allGone(t, pids(), Number(fs.readFileSync(path.join(dir, 'holder.port'), 'utf8')));
  });
});

// These cases change what `ps` answers about one process
const BY_PS = process.platform === 'linux' && 'Linux reads a start without ps';

describe('the helper of a command that is gone', { skip: process.platform === 'win32' && 'no helper starts on Windows' }, () => {
  test('ends a listed program, and leaves alone a listed id that another start time holds now', { skip: BY_PS }, async (t) => {
    const [listed, reused] = ['', ''].map(() => start(process.execPath, ['-e', 'setInterval(() => {}, 1000)']));
    t.after(() => Promise.all([listed, reused].map((each) => each.end('SIGKILL'))));
    // The second read of that id answers the start of a later process
    const PATH = pathWithPs(`-p ${reused.pid}`, "[ -e \"${0%/*}/asked\" ] && echo 'S    Thu Jan  1 00:00:00 2099' && exit 0; : > \"${0%/*}/asked\"");

    // Its stdin ends with the list, as the pipe of a command that is gone does
    const { status } = await start(process.execPath, [GUARD], { input: `+ ${listed.pid}\n+ ${reused.pid}\n`, env: verbEnv({ PATH }) }).done;

    assert.strictEqual(status, 0);
    assert.strictEqual(alive(listed.pid), false, 'the listed program ended');
    assert.strictEqual(alive(reused.pid), true, 'the id another process has now was signalled');
  });

  test('ends the program of a command that went while the program\'s start was still being read', { skip: BY_PS }, async (t) => {
    const { run, pids, port } = await startCommand(t, command(`node(${JSON.stringify(program())});`), { PATH: pathWithPs('lstart=', 'sleep 2') });

    run.child.kill('SIGKILL');
    await run.done;

    await allGone(t, pids, port);
  });

  test('ends its program though no process table can be read, and says why on the command\'s stderr', async (t) => {
    const { run, pids } = await startCommand(t, command(`node(${JSON.stringify(program())});`), { PATH: pathWithoutPs('-A') });

    run.child.kill('SIGKILL');
    await run.done;

    await t.waitFor(() => assert.strictEqual(alive(pids[0]), false, run.output()), { timeout: SPAWN_TIMEOUT });
    assert.match(run.stderr(), /process table could not be read[^]*ps is out of order/);
  });

  test('ends its other programs when one of them cannot be read', { skip: BY_PS }, async (t) => {
    const [unread, listed] = ['', ''].map(() => start(process.execPath, ['-e', 'setInterval(() => {}, 1000)']));
    t.after(() => Promise.all([unread, listed].map((each) => each.end('SIGKILL'))));
    const input = [unread, listed].map(({ pid }) => `+ ${pid}\n`).join('');

    const helper = start(process.execPath, [GUARD], { input, env: verbEnv({ PATH: pathWithoutPs(`-p ${unread.pid}`) }) });
    const { status } = await helper.done;

    assert.strictEqual(status, 0, helper.output());
    assert.strictEqual(alive(listed.pid), false, 'the program that could be read ended');
    assert.strictEqual(alive(unread.pid), true, 'one that could not be proved the same was signalled');
    assert.match(helper.stderr(), new RegExp(`start of process ${unread.pid} could not be read`));
  });
});

// A publish step: the live service takes a while to answer, and only then is it written down.
const PUBLISH = program("there('answer').then(() => { fs.writeFileSync('published', ''); process.exit(0); });");

// A command of two publish steps, the second only once the first ended unstopped.
const PUBLISHING = command(`node(${JSON.stringify(PUBLISH)}, { finishes: true }).closed.then(async ({ code, stopped }) => {
  if (stopped) process.exit(128 + require('node:os').constants.signals[stopped]);
  await node("require('node:fs').writeFileSync('next-step', '')", { finishes: true }).closed;
});`);

describe('a stop during a publish step', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  for (const [whose, source] of [['of the command', PUBLISHING], ['of a command this one started', waiting(PUBLISHING)]]) {
    test(`${whose} lets the step finish, starts no other, and answers the signal's code`, async (t) => {
      const { run, dir, pids } = await startCommand(t, source);
      const wrote = (name) => fs.existsSync(path.join(dir, name));

      run.child.kill('SIGTERM');
      const cut = await happensWithin(t, () => assert.strictEqual(alive(pids[0]), false), { timeout: 3000, interval: 100 });
      fs.writeFileSync(path.join(dir, 'answer'), '');
      const { status } = await run.done;

      assert.strictEqual(cut, false, 'the step was ended while the service was still answering');
      assert.strictEqual(wrote('published'), true, run.output());
      assert.strictEqual(wrote('next-step'), false, 'the next step started after the stop');
      assert.strictEqual(status, 143, run.output());
    });
  }

  test('then exactly one more ends the step at once', async (t) => {
    // The step says it was still going after the first ask, which it was never sent
    const { run, dir, pids, port } = await startCommand(t, command(`setInterval(() => {}, 1000);
process.on('SIGTERM', () => setTimeout(() => fs.writeFileSync('asked', ''), 100));
node(${JSON.stringify(PUBLISH)}, { finishes: true });`));

    run.child.kill('SIGTERM');
    const { status } = await askUntilEnded(t, run, () => assert.ok(fs.existsSync(path.join(dir, 'asked')), run.output()));

    assert.strictEqual(status, 130, run.output());
    assert.strictEqual(fs.existsSync(path.join(dir, 'published')), false);
    await allGone(t, pids, port);
  });
});

// Runs its arguments on a terminal of their own, its stdin and stdout passed through.
const TERMINAL = 'import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';

// Asks the terminal it belongs to, as a password prompt does: one started in a session of its own has none.
const ASKS = 'printf "Which brand? " > /dev/tty; read -r answer < /dev/tty; echo "the brand is $answer"';

describe('a program on the command\'s own terminal', { skip: needs('python3') }, () => {
  test('can still ask a question and read the answer typed there', async (t) => {
    const asking = command(`startProgram('sh', ['-c', ${JSON.stringify(ASKS)}], { stdio: 'inherit' });`);
    const run = start('python3', ['-c', TERMINAL, process.execPath, '-e', asking], { env: verbEnv(), stdin: 'open', timeout: SPAWN_TIMEOUT });
    t.after(() => run.end('SIGKILL'));

    await t.waitFor(() => assert.match(run.output(), /Which brand\?/), { timeout: SPAWN_TIMEOUT, interval: 50 });
    run.child.stdin.write('playground\n');
    const { status } = await run.done;

    assert.strictEqual(status, 0, run.output());
    assert.match(run.output(), /the brand is playground/);
  });

  // A typed Ctrl+C reaches the whole group by itself; a signal sent to the first command alone reaches nothing else
  for (const [how, signal, ask] of [
    ['a Ctrl+C typed there', 'SIGINT', ({ run }) => run.child.stdin.write('\x03')],
    ['a stop signal to the first command alone', 'SIGTERM', ({ dir }) => process.kill(pidIn(path.join(dir, 'first.pid')), 'SIGTERM')],
  ]) {
    test(`hears ${how} once, three commands deep, and its teardown finishes`, async (t) => {
      const dir = mkTmp('start-program-');
      const run = start('python3', ['-c', TERMINAL, process.execPath, '-e', threeDeep({}, 'inherit')], { cwd: dir, env: verbEnv(), stdin: 'open', timeout: SPAWN_TIMEOUT });
      const pids = () => ['first', 'program', 'holder'].map((name) => pidIn(path.join(dir, `${name}.pid`)));
      t.after(async () => {
        endAlive([...descendantsOf(readProcessTable(), run.pid), ...pids()]);
        await run.end('SIGKILL');
      });
      await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

      ask({ run, dir });
      await run.done;

      assert.strictEqual(fs.existsSync(path.join(dir, 'torn-down')), true, `the teardown was cut short\n${run.output()}`);
      assert.deepStrictEqual(heardIn(dir), [`first ${signal}`, 'program SIGINT', 'second SIGINT', 'third SIGINT']);
      await allGone(t, pids(), Number(fs.readFileSync(path.join(dir, 'holder.port'), 'utf8')));
    });
  }
});
