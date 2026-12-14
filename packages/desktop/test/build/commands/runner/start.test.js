// Build-layer tests for the runner's `start` and `restart`: every registered org
// brought online detached, the stop before a restart's start, and the reconcile
// that refreshes a stale actions/runner and registers a missing admin org.

// The suite may never act on a real box: runner.js freezes its home at require time,
// so the shared scratch redirect loads first. The guard case below pins it.
const { SCRATCH_HOME, SCRATCH_STARTUP_DIR } = require('../../../../dist/test/utils/runner-scratch.js');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');

describe('runner command: start and restart', () => {
  const step = steps();

  test('the suite can never touch a real box: RUNNER_HOME is a scratch under .temp', step(() => {
    // If this fails, STOP: every mutating case below would act on the home
    // it names. Nothing here asserts a value the module computed for itself:
    // the point is that the redirect above won the race with the require.
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    assert.strictEqual(runner.RUNNER_HOME, SCRATCH_HOME);
    assert.ok(runner.RUNNER_HOME.split(path.sep).includes('.temp'), `expected ${JSON.stringify(runner.RUNNER_HOME)} to sit under .temp`);

    // The Startup folder froze at require time the same way, and it is the
    // surface no home scopes: an unpinned one is the box's own.
    assert.strictEqual(runner.STARTUP_DIR, SCRATCH_STARTUP_DIR);
    assert.ok(runner.STARTUP_DIR.split(path.sep).includes('.temp'), `expected ${JSON.stringify(runner.STARTUP_DIR)} to sit under .temp`);

    // …and it is not the box's own home, by any of the names that home has.
    assert.notStrictEqual(runner.RUNNER_HOME, runner.defaultRunnerHome('win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }));
    assert.notStrictEqual(runner.RUNNER_HOME, runner.defaultRunnerHome('darwin', {}));
    for (const real of [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean)) {
      assert.strictEqual(runner.RUNNER_HOME.startsWith(real), false);
    }
  }));

  test('`start` settles the box config first: a missing required key is asked in a terminal, refused without one', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A box missing a required key is refused by start exactly as it is by
    // install: a listener that cannot sign is worse than no listener.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const logged = [];
    const logger = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      let threw;
      try {
        await runner({ _: ['runner', 'start'], _home: home, _env: {}, _logger: logger, _prompt: {}, _interactive: false });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('GH_TOKEN'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('GH_TOKEN')}`);
      assert.ok(threw.message.includes(path.join(home, ENV_FILE)), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(path.join(home, ENV_FILE))}`);
      assert.ok(threw.message.includes('no terminal'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('no terminal')}`);

      // Interactive, the questions land and the answers are saved. Driven
      // through the preflight, since `start` itself would spawn a listener.
      let checkboxes = 0;
      const env = {};
      await runner.startPreflight({
        home, env, logger, interactive: true,
        prompt: {
          input:    async ({ message, default: suggestion }) => (message.startsWith('SIGNTOOL_PATH') ? (suggestion || 'C:/sdk/signtool.exe') : 'a'.repeat(40)),
          password: async ({ message }) => (message.startsWith('GH_TOKEN') ? 'ghp_answered' : '1234'),
          checkbox: async () => { checkboxes++; return []; },
        }, command: 'runner start',
      });
      assert.strictEqual(env.GH_TOKEN, 'ghp_answered');
      assert.ok(jetpack.read(path.join(home, ENV_FILE)).includes('GH_TOKEN="ghp_answered"'), `expected ${JSON.stringify(jetpack.read(path.join(home, ENV_FILE)))} to include ${JSON.stringify('GH_TOKEN="ghp_answered"')}`);
      assert.strictEqual(checkboxes, 0);        // the orgs question belongs to install and config
    } finally {
      jetpack.remove(home);
    }
  })));

  test('`start` warns when OMEGA_RUNNER_ORGS names orgs this install never registered', step(async () => {
    // start registers nothing: it says which command would.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const logged = [];
    const logger = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled = {
      GH_TOKEN: 'ghp_from_the_box',
      WIN_EV_TOKEN_PATH: 'a'.repeat(40),
      WIN_CSC_KEY_PASSWORD: '1234',
      SIGNTOOL_PATH: 'C:/sdk/signtool.exe',
    };
    try {
      jetpack.write(path.join(home, 'config.json'), { registeredOrgs: ['acme'] });

      await runner.startPreflight({ home, env: { ...filled, OMEGA_RUNNER_ORGS: 'Acme, zed' }, logger, interactive: false, prompt: {}, command: 'runner start' });
      const warns = logged.filter((l) => l[0] === 'warn').map((l) => l[1]).join('\n');
      assert.ok(warns.includes('OMEGA_RUNNER_ORGS names Acme, zed'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('OMEGA_RUNNER_ORGS names Acme, zed')}`);
      assert.ok(warns.includes('registered acme'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('registered acme')}`);
      assert.ok(warns.includes('npx omega runner install'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('npx omega runner install')}`);

      // The same set spelled differently is the same set: nothing to say.
      logged.length = 0;
      await runner.startPreflight({ home, env: { ...filled, OMEGA_RUNNER_ORGS: 'ACME' }, logger, interactive: false, prompt: {}, command: 'runner start' });
      assert.deepStrictEqual(logged.filter((l) => l[0] === 'warn'), []);

      // Blank means every admin org, which no registered list contradicts.
      await runner.startPreflight({ home, env: { ...filled }, logger, interactive: false, prompt: {}, command: 'runner start' });
      assert.deepStrictEqual(logged.filter((l) => l[0] === 'warn'), []);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('`start` brings EVERY registered org online, detached, in Startup-shortcut order', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // The hole this closes: `start` brought up the FIRST shortcut only, in
    // the calling terminal, and every other registered org stayed offline
    // until the next logon. It now walks them all, through the injected
    // spawn so a case never runs cmd.exe.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs      = ['acme', 'zeta'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      for (const org of orgs) jetpack.dir(path.join(home, `actions-runner-${org}`));
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners: () => [],
        _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 1000 + spawned.length }; },
      });

      // One spawn per shortcut, in the order the shortcuts are listed.
      assert.deepStrictEqual(spawned, orgs.map((org) => path.join(home, `actions-runner-${org}`)));
      const lines = logged.map((l) => l[1]).join('\n');
      for (const org of orgs) assert.ok(lines.includes(`${hostPrefix}${org}`), `expected ${JSON.stringify(lines)} to include ${JSON.stringify(`${hostPrefix}${org}`)}`);
      assert.ok(lines.includes('PID=1001'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('PID=1001')}`);
      assert.ok(lines.includes('PID=1002'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('PID=1002')}`);
      // Every org online: the run is a success.
      assert.strictEqual(code, undefined);
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('`start` skips the org whose listener is already alive, naming its PID, and starts the rest', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // Idempotent: running it twice is running it once. A second listener on
    // one registration is the session-takeover storm, so an alive org is
    // named and left alone rather than refused or duplicated.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs      = ['acme', 'zeta'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const aliveDir = path.join(home, 'actions-runner-acme');
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      for (const org of orgs) jetpack.dir(path.join(home, `actions-runner-${org}`));
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners: (dir) => (dir === aliveDir ? [{ pid: 4242, sessionId: 1, execPath: path.join(aliveDir, 'bin', 'Runner.Listener.exe') }] : []),
        _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 7777 }; },
      });

      assert.deepStrictEqual(spawned, [path.join(home, 'actions-runner-zeta')]);
      const lines = logged.map((l) => l[1]).join('\n');
      assert.ok(lines.includes('acme'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('acme')}`);
      assert.ok(lines.includes('PID=4242'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('PID=4242')}`);           // the skip names the live listener
      assert.ok(lines.includes('PID=7777'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('PID=7777')}`);           // and the one it did start
      assert.strictEqual(code, undefined);       // a skip is not a failure
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('a spawn that failed leaves that org offline and the run exits non-zero', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A partial start is a failure: the exit code is what a script or a
    // logon task reads.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs      = ['acme', 'zeta'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      for (const org of orgs) jetpack.dir(path.join(home, `actions-runner-${org}`));
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners: () => [],
        _spawn: (dir) => (dir.endsWith('actions-runner-zeta') ? { ok: false, message: 'run.cmd not found', pid: null } : { ok: true, pid: 1001 }),
      });

      assert.strictEqual(code, 1);
      const lines = logged.map((l) => l[1]).join('\n');
      assert.ok(lines.includes('run.cmd not found'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('run.cmd not found')}`);
      assert.ok(lines.includes('PID=1001'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('PID=1001')}`);           // the org that did come up is still reported
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('`restart` stops first, then starts every org', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // One command for the loop an operator ran by hand. The order is the
    // whole point: a start before the stop is the takeover storm.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      jetpack.dir(path.join(home, 'actions-runner-acme'));
      jetpack.write(shortcut, '@echo off\r\n');

      await runner({
        _: ['runner', 'restart'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners: () => [],
        _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 2222 }; },
      });

      const lines   = logged.map((l) => l[1]);
      const stopped = lines.findIndex((l) => l.includes('already stopped'));
      const started = lines.findIndex((l) => l.includes('PID=2222'));
      assert.strictEqual(stopped >= 0, true);
      assert.strictEqual(started >= 0, true);
      assert.strictEqual(stopped < started, true);
      assert.deepStrictEqual(spawned, [path.join(home, 'actions-runner-acme')]);
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`restart` settles the box config BEFORE it kills anything', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // Preflight lived inside `start`, so a box missing a required key was
    // stopped, then refused: every listener dead and nothing to bring them
    // back. It now runs first, and the refusal costs nothing.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const killed  = [];
    try {
      jetpack.dir(path.join(home, 'actions-runner-acme'));
      jetpack.write(shortcut, '@echo off\r\n');

      let threw;
      try {
        await runner({
          _: ['runner', 'restart'], _home: home, _env: {}, _logger: logger, _interactive: false, _prompt: {},
          _listeners: (dir) => { killed.push(dir); return []; },
          _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 3333 }; },
        });
      } catch (e) { threw = e; }

      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('GH_TOKEN'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('GH_TOKEN')}`);
      // Nothing was stopped and nothing was started: the box is as it was.
      assert.ok(!logged.map((l) => l[1]).join('\n').includes('already stopped'), `expected ${JSON.stringify(logged.map((l) => l[1]).join('\n'))} not to include ${JSON.stringify('already stopped')}`);
      assert.deepStrictEqual(spawned, []);
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`restart` waits for the killed listener to actually go, then starts', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // taskkill returns before the process leaves the table. A start that
    // raced it read the dying listener as "already running" and called the
    // box online while it was on its way down.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const waits   = [];
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      jetpack.dir(path.join(home, 'actions-runner-acme'));
      jetpack.write(shortcut, '@echo off\r\n');

      // Alive for the first two polls, gone on the third.
      let looks = 0;
      const code = await runner({
        _: ['runner', 'restart'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _delay: async (ms) => { waits.push(ms); },
        _listeners: () => (++looks <= 2 ? [{ pid: 909, sessionId: 1, execPath: 'C:/x/Runner.Listener.exe' }] : []),
        _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 4444 }; },
      });

      assert.strictEqual(waits.length, 2);                  // it polled rather than trusting taskkill
      assert.strictEqual(waits[0], 250);
      assert.deepStrictEqual(spawned, [path.join(home, 'actions-runner-acme')]);
      const lines = logged.map((l) => l[1]).join('\n');
      assert.ok(lines.includes('PID=4444'), `expected ${JSON.stringify(lines)} to include ${JSON.stringify('PID=4444')}`);           // the fresh listener, not the dying one
      assert.ok(!lines.includes('already running'), `expected ${JSON.stringify(lines)} not to include ${JSON.stringify('already running')}`);
      assert.strictEqual(code, undefined);
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('a listener that outlives the stop fails the `restart` loudly', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // The poll is bounded: a listener still standing after it is reported,
    // never started over the top of, and the run exits non-zero.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const waits   = [];
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      jetpack.dir(path.join(home, 'actions-runner-acme'));
      jetpack.write(shortcut, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'restart'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _delay: async (ms) => { waits.push(ms); },
        _listeners: () => [{ pid: 909, sessionId: 1, execPath: 'C:/x/Runner.Listener.exe' }],
        _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 4444 }; },
      });

      assert.strictEqual(waits.length, 20);                 // bounded, not forever
      assert.strictEqual(code, 1);
      const warns = logged.filter((l) => l[0] === 'warn').map((l) => l[1]).join('\n');
      assert.ok(warns.includes('still has a listener after stop'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('still has a listener after stop')}`);
      assert.ok(warns.includes('PID=909'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('PID=909')}`);
      assert.deepStrictEqual(spawned, []);                   // never a second one on that registration
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`start` never takes the terminal over: no inherited stdio in it', step(() => {
    // Source-text guard on the branch that was deleted. A reintroduced
    // foreground start would hang the box's install and every script.
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'), 'utf8');
    const from = src.indexOf('async function startServices');
    const to   = src.indexOf('async function restartServices');
    assert.strictEqual(from > 0 && to > from, true);
    const startSrc = src.slice(from, to);
    assert.ok(!startSrc.includes("stdio: 'inherit'"), `expected ${JSON.stringify(startSrc)} not to include ${JSON.stringify("stdio: 'inherit'")}`);
    assert.ok(!startSrc.includes('spawnSync'), `expected ${JSON.stringify(startSrc)} not to include ${JSON.stringify('spawnSync')}`);
    // ...and install hands off to it rather than foregrounding one org.
    assert.ok(src.includes('return startServices({ ...options, _home: home, _reconcileDone: true })'), `expected ${JSON.stringify(src)} to include ${JSON.stringify('return startServices({ ...options, _home: home, _reconcileDone: true })')}`);

    // The spawn's own options: the listener is handed the runner's private HOME,
    // so its jobs never read the box's symlinked `~/.gitconfig` and the detached
    // child does not hang on the `.env` read alone. Only a real Windows spawn
    // proves it, which no case may do, so the wiring is read off the source.
    const spawnSrc = src.slice(src.indexOf('function spawnRunnerDetached'), src.indexOf('function listRunnerListenerProcessesUnder'));
    assert.ok(spawnSrc.length > (0));
    assert.ok(spawnSrc.includes('HOME: runnerPrivateHome('), `expected ${JSON.stringify(spawnSrc)} to include ${JSON.stringify('HOME: runnerPrivateHome(')}`);
  }));

  test('a live listener belongs to the org dir it is INSIDE, never the one its name starts with', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // `acme` and `acme-2` on one box: a bare prefix match read acme-2's
    // listener as acme's, so acme was skipped as "already running" and
    // never came up.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs      = ['acme', 'acme-2'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      for (const org of orgs) jetpack.dir(path.join(home, `actions-runner-${org}`));
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');

      // The rule itself, on the two names.
      const longDir  = path.join(home, 'actions-runner-acme-2');
      const shortDir = path.join(home, 'actions-runner-acme');
      const live     = { pid: 55, sessionId: 1, execPath: path.join(longDir, 'bin', 'Runner.Listener.exe') };
      assert.strictEqual(runner.isListenerUnder(live.execPath, longDir), true);
      assert.strictEqual(runner.isListenerUnder(live.execPath, shortDir), false);
      assert.strictEqual(runner.isListenerUnder(longDir, longDir), false);
      // Windows spells its paths the other way, whichever OS is asking.
      assert.strictEqual(runner.isListenerUnder('C:\\r\\actions-runner-acme-2\\bin\\Runner.Listener.exe', 'C:\\r\\actions-runner-acme'), false);
      assert.strictEqual(runner.isListenerUnder('C:\\r\\actions-runner-acme\\bin\\Runner.Listener.exe', 'C:\\r\\actions-runner-acme'), true);

      // …and `start` reading through that rule brings the short org up.
      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners: (dir) => [live].filter((p) => runner.isListenerUnder(p.execPath, dir)),
        _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 6060 }; },
      });

      assert.deepStrictEqual(spawned, [shortDir]);
      assert.strictEqual(code, undefined);
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('`start` warns about a session-0 listener, skips it, and still exits 0', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A session-0 listener is alive but cannot see the cert store, so it
    // fails every job. `start` says so and names `restart`; killing is
    // `stop`'s job, never a start's.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const spawned = [];
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      jetpack.dir(path.join(home, 'actions-runner-acme'));
      jetpack.write(shortcut, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners: () => [{ pid: 12, sessionId: 0, execPath: 'C:/r/actions-runner-acme/bin/Runner.Listener.exe' }],
        _spawn: (dir) => { spawned.push(dir); return { ok: true, pid: 7070 }; },
      });

      const warns = logged.filter((l) => l[0] === 'warn').map((l) => l[1]).join('\n');
      assert.ok(warns.includes('SESSION 0'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('SESSION 0')}`);
      assert.ok(warns.includes('PID=12'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('PID=12')}`);
      assert.ok(warns.includes('runner restart'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('runner restart')}`);
      assert.deepStrictEqual(spawned, []);                   // skipped, never killed and never doubled
      assert.strictEqual(code, undefined);       // still a clean run
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`start` heals a private HOME the install never had, for every registered org, before a listener comes up', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A box installed without a private home and a HOME line has its first
    // job die in `actions/checkout`. The preflight writes both, so bringing
    // the box online is the whole fix.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs = ['acme', 'zeta'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged = [];
    const logger = { log: (m) => logged.push(String(m)), warn: (m) => logged.push(String(m)), error: (m) => logged.push(String(m)) };
    const filled = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      // Installed and current, so `start` goes straight to its spawns.
      jetpack.write(path.join(home, '_template', 'config.cmd'), '@echo off\r\n');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION });
      for (const org of orgs) jetpack.write(path.join(home, `actions-runner-${org}`, 'config.cmd'), '@echo off\r\n');
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');
      assert.strictEqual(jetpack.exists(path.join(home, 'home')), false);

      await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners: () => [],
        _spawn: () => ({ ok: true, pid: 1000 }),
      });

      assert.strictEqual(fs.readFileSync(path.join(home, 'home', '.gitconfig'), 'utf8'), '[core]\n\tautocrlf = false\n');
      // The job guard is healed on the same pass: a box without it would
      // come online signing for anything. Both lines, in one `<runner dir>\.env`.
      const hook = path.join(home, 'job-started.js');
      assert.strictEqual(jetpack.exists(hook), 'file');
      for (const org of orgs) {
        assert.strictEqual(fs.readFileSync(path.join(home, `actions-runner-${org}`, ENV_FILE), 'utf8'), `HOME=${path.join(home, 'home')}\nACTIONS_RUNNER_HOOK_JOB_STARTED=${hook}\n`);
        assert.ok(logged.join('\n').includes(`HOME for ${org}: ${path.join(home, 'home')}`), `expected ${JSON.stringify(logged.join('\n'))} to include ${JSON.stringify(`HOME for ${org}: ${path.join(home, 'home')}`)}`);
        assert.ok(logged.join('\n').includes(`Job guard for ${org}: ${hook}`), `expected ${JSON.stringify(logged.join('\n'))} to include ${JSON.stringify(`Job guard for ${org}: ${hook}`)}`);
      }
      // `start` asks GitHub nothing, so the actor list is the operator's to
      // fill: the file is there with its header, and an empty list refuses.
      assert.strictEqual(jetpack.exists(path.join(home, 'allowed-repos.txt')), 'file');
      assert.strictEqual(jetpack.exists(path.join(home, 'allowed-actors.txt')), 'file');
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('`start` on a bare box installs: a home with no `_template/config.cmd` hands the whole run to install, once', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // `start` is the one command. A box with nothing installed gets
    // the install, which itself ends by bringing every org online, so
    // nothing else of `start` runs: no config walk of its own, no refresh,
    // no org check, no spawn.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const logged = [];
    const logger = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const installs = [];
    const spawned  = [];
    let downloads = 0;
    let discovers = 0;
    let registers = 0;
    try {
      const options = {
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    () => [],
        _spawn:        (dir) => { spawned.push(dir); return { ok: true, pid: 1 }; },
        _install:      async (o) => { installs.push(o); },
        _download:     async () => { downloads++; },
        _discoverOrgs: async () => { discovers++; return []; },
        _registerOrg:  async () => { registers++; },
      };
      await runner(options);

      assert.strictEqual(installs.length, 1);
      assert.strictEqual(installs[0], options);                          // the same options, untouched
      assert.deepStrictEqual(spawned, []);
      assert.strictEqual(downloads, 0);
      assert.strictEqual(discovers, 0);
      assert.strictEqual(registers, 0);
      assert.strictEqual(jetpack.exists(path.join(home, ENV_FILE)), false); // start's own config walk never ran
    } finally {
      jetpack.remove(home);
    }
  })));

  test('`start` refreshes a stale actions/runner in place: the template is re-downloaded and copied over each stopped org, its registration kept', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A bumped ACTIONS_RUNNER_VERSION never tears the box down: the template
    // is re-downloaded and laid over each org dir. `.runner`, `.credentials`
    // and `.env` are the registration and the template never carries them,
    // so they come through byte-identical.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const templateDir = path.join(home, '_template');
    const orgDir      = path.join(home, 'actions-runner-acme');
    const downloads = [];
    const spawned   = [];
    // The registration files, exactly as the preflight leaves `.env`, so a
    // byte change can only have come from the copy.
    const kept = {
      '.runner':      '{"agentName":"omega-runner-box-acme"}',
      '.credentials': '{"scheme":"OAuth"}',
      [ENV_FILE]:         `https_proxy=http://proxy\nHOME=${path.join(home, 'home')}\nACTIONS_RUNNER_HOOK_JOB_STARTED=${path.join(home, 'job-started.js')}\n`,
    };
    try {
      jetpack.write(path.join(templateDir, 'config.cmd'), 'old config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: '2.300.0', registeredOrgs: ['acme'] });
      jetpack.write(path.join(orgDir, 'config.cmd'), 'old config');
      jetpack.write(path.join(orgDir, 'bin', 'Runner.Listener.exe'), 'old listener');
      for (const [name, content] of Object.entries(kept)) jetpack.write(path.join(orgDir, name), content);
      jetpack.write(shortcut, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    () => [],
        _spawn:        (dir) => { spawned.push(dir); return { ok: true, pid: 5150 }; },
        _download:     async (dir, h) => {
          downloads.push([dir, h]);
          jetpack.write(path.join(dir, 'config.cmd'), 'new config');
          jetpack.write(path.join(dir, 'bin', 'Runner.Listener.exe'), 'new listener');
        },
        _discoverOrgs: async () => ['acme'],
        _registerOrg:  async () => { throw new Error('nothing to register'); },
      });

      assert.deepStrictEqual(downloads, [[templateDir, home]]);
      assert.strictEqual(fs.readFileSync(path.join(orgDir, 'config.cmd'), 'utf8'), 'new config');
      assert.strictEqual(fs.readFileSync(path.join(orgDir, 'bin', 'Runner.Listener.exe'), 'utf8'), 'new listener');
      for (const [name, content] of Object.entries(kept)) {
        assert.strictEqual(fs.readFileSync(path.join(orgDir, name), 'utf8'), content);
      }
      assert.strictEqual(jetpack.read(path.join(home, 'config.json'), 'json').actionsRunnerVersion, runner.ACTIONS_RUNNER_VERSION);
      assert.deepStrictEqual(spawned, [orgDir]);                          // and the org still comes online
      assert.strictEqual(code, undefined);
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`start` never refreshes an org whose listener is alive: its binaries are locked, so it names `restart` and the version stays unrecorded', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A live listener holds its dir's binaries open. Copying over them is a
    // half-updated runner, so that org is skipped with the command that
    // stops it first, and the box is not called refreshed until every org
    // dir took the new version.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs      = ['acme', 'zeta'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const templateDir = path.join(home, '_template');
    const aliveDir    = path.join(home, 'actions-runner-acme');
    const stoppedDir  = path.join(home, 'actions-runner-zeta');
    try {
      jetpack.write(path.join(templateDir, 'config.cmd'), 'old config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: '2.300.0', registeredOrgs: orgs });
      for (const dir of [aliveDir, stoppedDir]) jetpack.write(path.join(dir, 'config.cmd'), 'old config');
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');

      await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    (dir) => (dir === aliveDir ? [{ pid: 4242, sessionId: 1, execPath: path.join(aliveDir, 'bin', 'Runner.Listener.exe') }] : []),
        _spawn:        () => ({ ok: true, pid: 6000 }),
        _download:     async (dir) => { jetpack.write(path.join(dir, 'config.cmd'), 'new config'); },
        _discoverOrgs: async () => orgs,
        _registerOrg:  async () => { throw new Error('nothing to register'); },
      });

      assert.strictEqual(fs.readFileSync(path.join(aliveDir, 'config.cmd'), 'utf8'), 'old config');     // untouched
      assert.strictEqual(fs.readFileSync(path.join(stoppedDir, 'config.cmd'), 'utf8'), 'new config');   // the stopped one took it
      const skip = logged.map((l) => l[1]).filter((l) => l.includes('npx omega runner restart'));
      assert.strictEqual(skip.length, 1);
      assert.ok(skip[0].includes('acme'), `expected ${JSON.stringify(skip[0])} to include ${JSON.stringify('acme')}`);
      assert.strictEqual(jetpack.read(path.join(home, 'config.json'), 'json').actionsRunnerVersion, '2.300.0');
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('`start` downloads nothing when the recorded actions/runner version is the pinned one', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // The refresh is for a stale box only: a current one never pays for a
    // 150 MB download on every start.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const orgDir  = path.join(home, 'actions-runner-acme');
    const spawned = [];
    let downloads = 0;
    try {
      jetpack.write(path.join(home, '_template', 'config.cmd'), 'config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION, registeredOrgs: ['acme'] });
      jetpack.write(path.join(orgDir, 'config.cmd'), 'config');
      jetpack.write(shortcut, '@echo off\r\n');

      await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    () => [],
        _spawn:        (dir) => { spawned.push(dir); return { ok: true, pid: 7 }; },
        _download:     async () => { downloads++; },
        _discoverOrgs: async () => ['acme'],
        _registerOrg:  async () => { throw new Error('nothing to register'); },
      });

      assert.strictEqual(downloads, 0);
      assert.deepStrictEqual(spawned, [orgDir]);
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`start` registers an admin org the box does not serve yet, honouring OMEGA_RUNNER_ORGS, and nothing already registered', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A new admin org needs no `install`: `start` registers the missing
    // one itself, named by the filter and not yet in registeredOrgs.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const registered = [];
    try {
      jetpack.write(path.join(home, '_template', 'config.cmd'), 'config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION, registeredOrgs: ['acme'] });
      jetpack.write(path.join(home, 'actions-runner-acme', 'config.cmd'), 'config');
      jetpack.write(shortcut, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: { ...filled, OMEGA_RUNNER_ORGS: 'acme, Beta' }, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    () => [],
        _spawn:        () => ({ ok: true, pid: 8 }),
        _download:     async () => { throw new Error('the version matches: no download'); },
        _discoverOrgs: async () => ['acme', 'beta', 'gamma'],
        _registerOrg:  async (o) => { registered.push({ org: o._[2], home: o._home }); },
      });

      // beta is named and new; acme is already served; gamma is not named.
      assert.deepStrictEqual(registered, [{ org: 'beta', home }]);
      assert.strictEqual(code, undefined);
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`start` works offline: an org discovery that throws is ONE skip line, and every registered org still comes up', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // The org check is the only part of `start` that needs GitHub. A box
    // with no network still gets its listeners.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs      = ['acme', 'zeta'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const spawned = [];
    let registers = 0;
    try {
      jetpack.write(path.join(home, '_template', 'config.cmd'), 'config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION, registeredOrgs: orgs });
      for (const org of orgs) jetpack.write(path.join(home, `actions-runner-${org}`, 'config.cmd'), 'config');
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    () => [],
        _spawn:        (dir) => { spawned.push(dir); return { ok: true, pid: 9 }; },
        _download:     async () => { throw new Error('the version matches: no download'); },
        _discoverOrgs: async () => { throw new Error('getaddrinfo ENOTFOUND api.github.com'); },
        _registerOrg:  async () => { registers++; },
      });

      const skips = logged.map((l) => l[1]).filter((l) => /org check skipped/i.test(l));
      assert.strictEqual(skips.length, 1);
      assert.ok(skips[0].includes('ENOTFOUND'), `expected ${JSON.stringify(skips[0])} to include ${JSON.stringify('ENOTFOUND')}`);
      assert.strictEqual(registers, 0);
      assert.deepStrictEqual(spawned, orgs.map((org) => path.join(home, `actions-runner-${org}`)));
      assert.strictEqual(code, undefined);
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('`start` in a test run never asks GitHub unless both GitHub seams are injected', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // Registration is not home-scoped: a real `registerOrg` with a real token
    // registers on GitHub whatever scratch home the case made. A test run without
    // `_discoverOrgs` AND `_registerOrg` skips the org check on one line, the
    // way `uninstall` skips the surfaces no path redirects.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    let discovers = 0;
    try {
      jetpack.write(path.join(home, '_template', 'config.cmd'), 'config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION, registeredOrgs: [] });

      await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    () => [],
        _spawn:        () => ({ ok: true, pid: 10 }),
        _discoverOrgs: async () => { discovers++; return ['acme']; },   // no _registerOrg
      });

      assert.strictEqual(discovers, 0);
      const skips = logged.map((l) => l[1]).filter((l) => /org check skipped/i.test(l));
      assert.strictEqual(skips.length, 1);
      assert.ok(skips[0].includes('_registerOrg'), `expected ${JSON.stringify(skips[0])} to include ${JSON.stringify('_registerOrg')}`);
    } finally {
      jetpack.remove(home);
    }
  })));

  test('`start` called from install (`_reconcileDone`) skips the reconcile: no download and no org check, even on a stale version with a missing org', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // install has just downloaded the template and registered every org, so
    // its closing start has nothing to reconcile, and a retry of an org that
    // failed there would print its error a second time.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const orgDir  = path.join(home, 'actions-runner-acme');
    const spawned = [];
    let downloads = 0;
    let discovers = 0;
    let registers = 0;
    try {
      jetpack.write(path.join(home, '_template', 'config.cmd'), 'config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: '2.300.0', registeredOrgs: ['acme'] });
      jetpack.write(path.join(orgDir, 'config.cmd'), 'config');
      jetpack.write(shortcut, '@echo off\r\n');

      await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _reconcileDone: true,
        _listeners:    () => [],
        _spawn:        (dir) => { spawned.push(dir); return { ok: true, pid: 11 }; },
        _download:     async () => { downloads++; },
        _discoverOrgs: async () => { discovers++; return ['acme', 'beta']; },
        _registerOrg:  async () => { registers++; },
      });

      assert.strictEqual(downloads, 0);
      assert.strictEqual(discovers, 0);
      assert.strictEqual(registers, 0);
      assert.strictEqual(jetpack.read(path.join(home, 'config.json'), 'json').actionsRunnerVersion, '2.300.0');
      assert.deepStrictEqual(spawned, [orgDir]);                          // the spawns still run
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));

  test('`start` survives a refresh download that fails: one warn, no version recorded, every org still comes up', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // A stale box with no network must still come online: the refresh is
    // skipped until the next start, never the whole run.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const orgs      = ['acme', 'zeta'];
    const shortcuts = orgs.map((org) => path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}${org}.cmd`));
    const logged  = [];
    const logger  = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const spawned = [];
    try {
      jetpack.write(path.join(home, '_template', 'config.cmd'), 'old config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: '2.300.0', registeredOrgs: orgs });
      for (const org of orgs) jetpack.write(path.join(home, `actions-runner-${org}`, 'config.cmd'), 'old config');
      for (const file of shortcuts) jetpack.write(file, '@echo off\r\n');

      const code = await runner({
        _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _listeners:    () => [],
        _spawn:        (dir) => { spawned.push(dir); return { ok: true, pid: 12 }; },
        _download:     async () => { throw new Error('curl exit 6'); },
        _discoverOrgs: async () => orgs,
        _registerOrg:  async () => { throw new Error('nothing to register'); },
      });

      const warns = logged.filter((l) => l[0] === 'warn' && l[1].includes('curl exit 6'));
      assert.strictEqual(warns.length, 1);
      assert.strictEqual(jetpack.read(path.join(home, 'config.json'), 'json').actionsRunnerVersion, '2.300.0');
      for (const org of orgs) assert.strictEqual(fs.readFileSync(path.join(home, `actions-runner-${org}`, 'config.cmd'), 'utf8'), 'old config');
      assert.deepStrictEqual(spawned, orgs.map((org) => path.join(home, `actions-runner-${org}`)));
      assert.strictEqual(code, undefined);
    } finally {
      for (const file of shortcuts) jetpack.remove(file);
      jetpack.remove(home);
    }
  })));

  test('`start` on a bare box in a test run refuses without an injected `_install`, and installs nothing', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // The real install downloads, discovers and registers against GitHub.
    // A test run reaches it only through the seam, the way deregistration
    // refuses without its own.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const logger = { log: () => {}, warn: () => {}, error: () => {} };
    const filled = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    try {
      let threw;
      try {
        await runner({ _: ['runner', 'start'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {}, _listeners: () => [], _spawn: () => ({ ok: true, pid: 13 }) });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('_install'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('_install')}`);
      assert.strictEqual(jetpack.exists(path.join(home, '_template')), false);
      assert.strictEqual(jetpack.exists(path.join(home, ENV_FILE)), false);
    } finally {
      jetpack.remove(home);
    }
  })));

  test('`restart` refreshes a stale actions/runner AFTER its stop, once the listener is gone, and records the version', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // The reconcile is not gated on restart's preflight: after the stop is
    // exactly when an org's binaries are free to be replaced.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const hostPrefix = `omega-runner-${os.hostname().toLowerCase()}-`;
    const shortcut = path.join(SCRATCH_STARTUP_DIR, `${hostPrefix}acme.cmd`);
    const order   = [];
    const logger  = {
      log:   (m) => { if (String(m).includes('already stopped')) order.push('stop'); },
      warn:  () => {},
      error: () => {},
    };
    const filled  = { GH_TOKEN: 'ghp_from_the_box', WIN_EV_TOKEN_PATH: 'a'.repeat(40), WIN_CSC_KEY_PASSWORD: '1234', SIGNTOOL_PATH: 'C:/sdk/signtool.exe' };
    const orgDir  = path.join(home, 'actions-runner-acme');
    const spawned = [];
    try {
      jetpack.write(path.join(home, '_template', 'config.cmd'), 'old config');
      jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: '2.300.0', registeredOrgs: ['acme'] });
      jetpack.write(path.join(orgDir, 'config.cmd'), 'old config');
      jetpack.write(shortcut, '@echo off\r\n');

      // Alive for the first two polls, gone after.
      let looks = 0;
      const code = await runner({
        _: ['runner', 'restart'], _home: home, _env: filled, _logger: logger, _interactive: false, _prompt: {},
        _delay:        async () => {},
        _listeners:    () => {
          const alive = ++looks <= 2;
          order.push(alive ? 'alive' : 'gone');
          return alive ? [{ pid: 909, sessionId: 1, execPath: path.join(orgDir, 'bin', 'Runner.Listener.exe') }] : [];
        },
        _spawn:        (dir) => { spawned.push(dir); return { ok: true, pid: 14 }; },
        _download:     async (dir) => { order.push('download'); jetpack.write(path.join(dir, 'config.cmd'), 'new config'); },
        _discoverOrgs: async () => ['acme'],
        _registerOrg:  async () => { throw new Error('nothing to register'); },
      });

      assert.ok(order.indexOf('stop') > (-1));
      assert.ok(order.indexOf('download') > order.indexOf('stop'));
      assert.ok(order.indexOf('download') > order.lastIndexOf('alive'));
      assert.strictEqual(fs.readFileSync(path.join(orgDir, 'config.cmd'), 'utf8'), 'new config');
      assert.strictEqual(jetpack.read(path.join(home, 'config.json'), 'json').actionsRunnerVersion, runner.ACTIONS_RUNNER_VERSION);
      assert.deepStrictEqual(spawned, [orgDir]);
      assert.strictEqual(code, undefined);
    } finally {
      jetpack.remove(shortcut);
      jetpack.remove(home);
    }
  })));
});
