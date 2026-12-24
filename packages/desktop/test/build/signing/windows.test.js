// Build-layer tests for the Windows signer. signtool only exists on Windows, so
// what we prove here is everything AROUND it: the exact command line each cert
// mode produces, which env keys are read, and the retry policy on the sign call.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv, withEnv, writeTree } = require('@omega.js/desktop/test');

const signWindows = require(path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');

// For the whole file: the process names no runner home, as on a machine that is no box.
applyEnv(['OMEGA_RUNNER_HOME']);

/**
 * A program in `dir` that stands in for signtool, which only Windows has: it writes its
 * arguments down and says a file is signed. `calls()` answers one line per call, unquoted.
 */
function standInSigntool(dir) {
  const windows = process.platform === 'win32';
  const written = path.join(dir, 'calls.txt');
  const signtool = path.join(dir, windows ? 'signtool.cmd' : 'signtool');
  fs.writeFileSync(signtool, windows
    ? `@echo %* >> "${written}"\r\n@echo Successfully verified\r\n`
    : `#!/bin/sh\necho "$*" >> "${written}"\necho "Successfully verified"\n`, { mode: 0o755 });

  const calls = () => fs.readFileSync(written, 'utf8').trim().split('\n').map((line) => line.replaceAll('"', '').trim());
  return { signtool, calls };
}

describe('sign-windows: signtool command construction + retry policy', () => {
  test('this suite can never sign for real: every call that reaches signtool injects its exec', () => {
    // The box runs this lane too. `signWithRetry` shells out to signtool by
    // DEFAULT, so a case that forgets `exec:` would drive the real EV token
    // (and its PIN retries) on the signing box; the deliberate signing
    // lives in windows-e2e.test.js, gated. This pins the invariant.
    const fs = require('fs');
    const source = fs.readFileSync(__filename, 'utf8');
    // Both entry points reach signtool: the retry wrapper directly, and the
    // signing loop through it plus its own verify call.
    for (const entry of ['signWithRetry', 'signWithSigntool']) {
      // The needle is assembled so this case's own text is not one of its hits.
      const calls = source.split(`${entry}${'('}`).slice(1);
      assert.ok(calls.length > (0));
      for (const call of calls) {
        const body = call.slice(0, call.indexOf('});'));
        if (!body.includes('exec:')) {
          throw new Error(`a ${entry} call in this suite does not inject exec, it would run the real signtool:\n${body.slice(0, 200)}`);
        }
      }
    }
  });

  test('the box log is never written from a test run unless its home is a scratch', async () => {
    // `sign-windows` tees to `<runner home>/logs/runner.log`. On the box that
    // IS the file to write; from a test process pointed at a real home it is
    // the box's own record, and a test may not touch it: so the tee target
    // resolves to null and nothing attaches.
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const signer = require(path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'sign-windows.js'));

    const scratch = mkTmp('omega-sign-home-');
    const realish = path.join(os.homedir(), `omega-runner-fake-${process.pid}`);
    try {
      // Pure half: the decision, with the home coming from the passed env and
      // the "is this a test" answer from the process, which no `env` can change.
      const production = { OMEGA_ENVIRONMENT: 'production' };
      assert.strictEqual(signer.boxLogTarget({ env: { ...production, OMEGA_RUNNER_HOME: scratch } }), path.join(scratch, 'logs', 'runner.log'));
      assert.strictEqual(signer.boxLogTarget({ env: { ...production, OMEGA_RUNNER_HOME: realish } }), null);
      // Fallback: only the process itself can say it is no test run, the box's own answer.
      withEnv(production, () => {
        assert.strictEqual(signer.boxLogTarget({ env: { OMEGA_RUNNER_HOME: realish } }), path.join(realish, 'logs', 'runner.log'));
      });

      // And the command itself: pointed at a real home from a test run, it
      // leaves no runner.log behind (it refuses --smoke off Windows).
      let threw;
      try {
        await signer({ smoke: true, env: ownEnv({ OMEGA_RUNNER_HOME: realish }) });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.strictEqual(jetpack.exists(path.join(realish, 'logs', 'runner.log')), false);
    } finally {
      jetpack.remove(realish);
    }
  });

  // A Windows machine is the box itself, so there the default home answers (sign-events.test.js).
  const onWindows = process.platform === 'win32' && 'a Windows machine has a default runner home';
  test('off Windows an env that names no runner home has no box log', { skip: onWindows }, () => {
    assert.strictEqual(signWindows.boxLogTarget({ env: {} }), null);
  });

  test('the job-start event carries the options a run was given and never its env', async () => {
    // The event log outlives the job on the box, so the PIN an `env` holds must not reach it.
    const scratch = mkTmp('omega-sign-job-start-');
    const log = path.join(scratch, 'events', 'omega-signing.log');
    const missing = path.join(scratch, 'never-built');
    const env = ownEnv({ OMEGA_SIGN_LOG: log, OMEGA_RUNNER_HOME: scratch, WIN_CSC_KEY_PASSWORD: 'the-token-pin' });

    await assert.rejects(() => signWindows({ _: ['sign-windows'], in: missing, env }), /Input directory does not exist/);

    const written = fs.readFileSync(log, 'utf8');
    const [start] = written.trim().split('\n').map((line) => JSON.parse(line));
    assert.strictEqual(start.event, 'job-start');
    // Names first: comparing the options whole would print a leaked env
    assert.deepStrictEqual(Object.keys(start.options), ['in']);
    assert.strictEqual(start.options.in, missing);
    assert.ok(!written.includes('the-token-pin'), 'the PIN is in the event log');
  });

  test('--verify-only verifies the file and signs nothing', async () => {
    const { BOOLEAN_FLAGS } = require(path.join(__dirname, '..', '..', '..', 'dist', 'cli-run.js'));
    const { parseArgv } = require('../../../dist/vendor/devkit/argv.js');
    const scratch = mkTmp('omega-verify-only-');
    const file = path.join(scratch, 'App.exe');
    const out = path.join(scratch, 'signed');
    const { signtool, calls } = standInSigntool(scratch);
    fs.writeFileSync(file, 'MZ');

    const argv = parseArgv(['sign-windows', '--target', file, '--out', out, '--verify-only'], { booleans: BOOLEAN_FLAGS });
    const answer = await signWindows({ ...argv, env: ownEnv({
      OMEGA_RUNNER_HOME: path.join(scratch, 'home'),
      OMEGA_SIGN_LOG: path.join(scratch, 'omega-signing.log'),
      SIGNTOOL_PATH: signtool,
      WIN_EV_TOKEN_PATH: 'a'.repeat(40),
      WIN_CSC_KEY_PASSWORD: '1234',
    }) });

    assert.deepStrictEqual(calls().map((line) => line.split(' ')[0]), ['verify']);
    assert.deepStrictEqual(answer, { signed: 1, unsigned: 0, errored: 0, total: 1 });
    assert.strictEqual(fs.existsSync(out), false, 'the output folder was never made');
  });

  test('a signing job signs with the certificate and password it brings, on a box whose file holds neither', async () => {
    // A .pfx on purpose: a thumbprint starts the helper that types a PIN. An .msi needs no latest.yml.
    const scratch = writeTree({
      'release/App.msi': 'unsigned bytes',
      [`home/${ENV_FILE}`]: 'GH_TOKEN="ghp_from_the_box"\n',
    }, 'omega-sign-job-');
    const release = path.join(scratch, 'release');
    const certificate = path.join(scratch, 'ev.pfx');
    const { signtool, calls } = standInSigntool(scratch);

    await signWindows({ _: ['sign-windows'], in: release, out: path.join(release, 'signed'), env: ownEnv({
      OMEGA_RUNNER_HOME: path.join(scratch, 'home'),
      OMEGA_SIGN_LOG: path.join(scratch, 'omega-signing.log'),
      SIGNTOOL_PATH: signtool,
      WIN_EV_TOKEN_PATH: certificate,
      WIN_CSC_KEY_PASSWORD: 'the-token-pin',
    }) });

    const [signed, verified, ...more] = calls();
    assert.ok(signed.startsWith(`sign /f ${certificate} /p the-token-pin `), signed);
    assert.ok(verified.startsWith('verify '), verified);
    assert.deepStrictEqual(more, []);

    // Where both keys are read is said before anything is signed.
    const log = fs.readFileSync(path.join(scratch, 'home', 'logs', 'runner.log'), 'utf8');
    const read = log.indexOf('Reading WIN_EV_TOKEN_PATH and WIN_CSC_KEY_PASSWORD from the shell environment.');
    const proved = log.indexOf('Signed and verified: signtool verify /pa accepts App.msi.');
    assert.ok(read !== -1 && read < proved, log);
  });

  test('a 40-hex value is a thumbprint, a path is not', () => {
    assert.strictEqual(signWindows.isThumbprint('a'.repeat(40)), true);
    assert.strictEqual(signWindows.isThumbprint(`AB CD ${'e'.repeat(36)}`), true);   // signtool copy/paste spacing
    assert.strictEqual(signWindows.isThumbprint('C:\\certs\\ev.pfx'), false);
    assert.strictEqual(signWindows.isThumbprint(''), false);
    assert.strictEqual(signWindows.isThumbprint(undefined), false);
  });

  test('thumbprint mode signs with /sha1 and never puts the PIN on the command line', () => {
    const cmd = signWindows.buildSignCommand({
      signtool:     'C:\\sdk\\signtool.exe',
      tokenRef:     `AA BB ${'c'.repeat(36)}`,
      password:     'hunter2',
      timestampUrl: 'http://timestamp.sectigo.com',
      outPath:      'C:\\out\\App Setup.exe',
    });

    assert.strictEqual(cmd, `"C:\\sdk\\signtool.exe" sign /sha1 AABB${'c'.repeat(36)}`
      + ' /tr "http://timestamp.sectigo.com" /td sha256 /fd sha256 "C:\\out\\App Setup.exe" 2>&1');
    // SafeNet holds the PIN in thumbprint mode: it must never reach argv.
    assert.ok(!cmd.includes('hunter2'), `expected ${JSON.stringify(cmd)} not to include ${JSON.stringify('hunter2')}`);
  });

  test('pfx mode signs with /f + /p', () => {
    const cmd = signWindows.buildSignCommand({
      signtool:     'signtool',
      tokenRef:     'C:\\certs\\ev.pfx',
      password:     'hunter2',
      timestampUrl: 'http://timestamp.digicert.com',
      outPath:      'C:\\out\\App.exe',
    });

    assert.strictEqual(cmd, '"signtool" sign /f "C:\\certs\\ev.pfx" /p "hunter2"'
      + ' /tr "http://timestamp.digicert.com" /td sha256 /fd sha256 "C:\\out\\App.exe" 2>&1');
  });

  test('the sign command redirects stderr into stdout so the classifier sees signtool text', () => {
    // signtool writes its diagnosis to stderr; execute() surfaces whichever
    // stream it captured. Without 2>&1 a wrong PIN can arrive as a bare exit
    // code, which the classifier reads as transient and retries.
    const cmd = signWindows.buildSignCommand({
      signtool: 'signtool', tokenRef: 'f'.repeat(40), timestampUrl: 'http://ts', outPath: 'C:\\out\\App.exe',
    });
    assert.strictEqual(cmd.endsWith(' 2>&1'), true);
    // verify parses its own output and stays untouched.
    const verify = signWindows.buildVerifyCommand({ signtool: 'signtool', outPath: 'C:\\out\\App.exe' });
    assert.ok(!verify.includes('2>&1'), `expected ${JSON.stringify(verify)} not to include ${JSON.stringify('2>&1')}`);
  });

  test('verify is one shape, /pa, single-shot', () => {
    assert.strictEqual(signWindows.buildVerifyCommand({ signtool: 'signtool', outPath: 'C:\\out\\App.exe' }), '"signtool" verify /pa "C:\\out\\App.exe"');
  });

  test('a signed artifact prints the proof line in the mac shape, after verify passes', async () => {
    // The mac lane ends with `Stapled and verified: ...` (hooks/notarize.js);
    // Windows runs the same kind of proof (`signtool verify /pa`) and says so in
    // the same shape. Driven through the injected signtool: the ORDER (sign,
    // then verify, THEN the line) is what makes the line true.
    const jetpack = require('fs-jetpack');

    const tmp = mkTmp('omega-sign-proof-');
    const inDir = path.join(tmp, 'release');
    const outDir = path.join(inDir, 'signed');
    const target = path.join(inDir, 'App-windows.msi');
    // .msi on purpose: it needs no latest.yml, so the loop is the whole test.
    jetpack.write(target, 'unsigned bytes');

    const eventLog = path.join(tmp, 'omega-signing.log');
    const commands = [];
    const lines = [];
    const fakeLogger = {
      log:   (m) => lines.push(String(m)),
      warn:  (m) => lines.push(String(m)),
      error: (m) => lines.push(String(m)),
    };

    // Thumbprint mode with no PIN: SafeNet owns it, so no console-lock check.
    await signWindows.signWithSigntool([target], inDir, outDir, {
      exec:   (cmd) => { commands.push(cmd); return Promise.resolve('Successfully signed'); },
      logger: fakeLogger,
      env:    ownEnv({ WIN_EV_TOKEN_PATH: 'f'.repeat(40), WIN_CSC_KEY_PASSWORD: undefined, OMEGA_SIGN_LOG: eventLog }),
    });

    assert.strictEqual(commands.length, 2);
    assert.ok(commands[0].includes(' sign /sha1 '), `expected ${JSON.stringify(commands[0])} to include ${JSON.stringify(' sign /sha1 ')}`);
    assert.ok(commands[1].includes('verify /pa'), `expected ${JSON.stringify(commands[1])} to include ${JSON.stringify('verify /pa')}`);
    // The proof line is the LAST thing this file's turn prints, and it names
    // the check as well as the artifact: mac punctuation, basename, period.
    assert.strictEqual(lines[lines.length - 1], 'Signed and verified: signtool verify /pa accepts App-windows.msi.');
    // A line claiming only a signature would leave the check unsaid.
    assert.strictEqual(lines.some((line) => line.includes('Signed: ')), false);
    // The whole trail, the retry wrapper's line included, is in the log the env names.
    const events = fs.readFileSync(eventLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line).event);
    assert.deepStrictEqual(events, ['sign-start', 'sign-attempt', 'sign-done']);
  });

  test('WIN_EV_TOKEN_PATH is the ONE cert-reference key: WIN_CSC_LINK is not read', () => {
    let threw;
    try {
      signWindows.resolveSigntoolEnv({ env: { WIN_CSC_LINK: 'C:\\certs\\ev.pfx', WIN_CSC_KEY_PASSWORD: 'hunter2' } });
    } catch (e) { threw = e; }

    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /WIN_EV_TOKEN_PATH/);
    assert.doesNotMatch(threw.message, /WIN_CSC_LINK/);
  });

  test('signtool path + timestamp url come from env with documented defaults', () => {
    const bare = signWindows.resolveSigntoolEnv({ env: { WIN_EV_TOKEN_PATH: 'f'.repeat(40) } });
    assert.strictEqual(bare.signtool, 'signtool');
    assert.strictEqual(bare.timestampUrl, 'http://timestamp.sectigo.com');
    assert.strictEqual(bare.useThumbprint, true);

    const set = signWindows.resolveSigntoolEnv({
      env: {
        WIN_EV_TOKEN_PATH: 'f'.repeat(40),
        SIGNTOOL_PATH:     'C:\\sdk\\signtool.exe',
        WIN_TIMESTAMP_URL: 'http://timestamp.digicert.com',
      },
    });
    assert.strictEqual(set.signtool, 'C:\\sdk\\signtool.exe');
    assert.strictEqual(set.timestampUrl, 'http://timestamp.digicert.com');
  });

  test('with no certificate named it refuses, naming both signing keys and the shell environment they are read from', () => {
    assert.throws(() => signWindows.resolveSigntoolEnv({ env: {} }), (error) => {
      for (const said of ['WIN_EV_TOKEN_PATH is not set', 'WIN_CSC_KEY_PASSWORD', 'shell environment']) assert.ok(error.message.includes(said), error.message);
      return true;
    });
  });

  test('a .pfx without WIN_CSC_KEY_PASSWORD refuses, naming both keys and the shell environment; a thumbprint without one is fine', () => {
    assert.throws(() => signWindows.resolveSigntoolEnv({ env: { WIN_EV_TOKEN_PATH: 'C:\\certs\\ev.pfx' } }), (error) => {
      for (const said of ['WIN_CSC_KEY_PASSWORD is not set', 'WIN_EV_TOKEN_PATH', 'shell environment']) assert.ok(error.message.includes(said), error.message);
      return true;
    });

    // Thumbprint mode: SafeNet owns the PIN, so no password is required here.
    assert.strictEqual(signWindows.resolveSigntoolEnv({ env: { WIN_EV_TOKEN_PATH: 'f'.repeat(40) } }).password, undefined);
  });

  test('a timestamp-server failure is retried three times, then throws', async () => {
    const events = [];
    const slept  = [];
    let calls = 0;

    let threw;
    try {
      await signWindows.signWithRetry('signtool sign ...', {
        file:  'App.exe',
        exec:  () => { calls += 1; throw new Error('SignTool Error: The timestamp signature could not be verified'); },
        sleep: (ms) => { slept.push(ms); return Promise.resolve(); },
        emit:  (event, data) => events.push({ event, ...data }),
      });
    } catch (e) { threw = e; }

    assert.strictEqual(calls, 3);
    assert.match(threw.message, /timestamp signature/);
    // Two backoffs between three attempts, and every attempt on the event log.
    assert.strictEqual(slept.length, 2);
    assert.strictEqual(slept.every((ms) => ms > 0), true);
    assert.deepStrictEqual(events.filter((e) => e.event === 'sign-attempt').map((e) => e.attempt), [1, 2, 3]);
    assert.strictEqual(events.filter((e) => e.event === 'sign-retry').length, 2);
  });

  test('the first attempt succeeding is the only attempt', async () => {
    const events = [];
    let calls = 0;

    await signWindows.signWithRetry('signtool sign ...', {
      file:  'App.exe',
      exec:  () => { calls += 1; return Promise.resolve('Successfully signed'); },
      sleep: () => { throw new Error('should not back off on success'); },
      emit:  (event, data) => events.push({ event, ...data }),
    });

    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(events.map((e) => e.event), ['sign-attempt']);
  });

  test('a wrong PIN or a missing cert stops after ONE attempt (never walk the token to a lockout)', async () => {
    for (const message of [
      'SignTool Error: The specified network password is not correct.',
      'SignTool Error: No certificates were found that met all the given criteria.',
    ]) {
      const events = [];
      let calls = 0;
      let threw;
      try {
        await signWindows.signWithRetry('signtool sign ...', {
          file:  'App.exe',
          exec:  () => { calls += 1; throw new Error(message); },
          sleep: () => { throw new Error('should not back off on a non-transient failure'); },
          emit:  (event, data) => events.push({ event, ...data }),
        });
      } catch (e) { threw = e; }

      assert.strictEqual(calls, 1);
      assert.strictEqual(threw.message, message);
      assert.strictEqual(events.filter((e) => e.event === 'sign-retry').length, 0);
    }
  });

  test('every signtool attempt gets its OWN SafeNet PIN watcher, stopped after it', async () => {
    // The SafeNet Token Logon dialog reappears on EVERY signtool call, and
    // the watcher returns once it has typed. One watcher around the whole
    // retry loop leaves attempts 2 and 3 facing the dialog unattended.
    const watchers = [];

    let threw;
    try {
      await signWindows.signWithRetry('signtool sign ...', {
        file:  'App.exe',
        exec:  () => { throw new Error('SignTool Error: The timestamp signature could not be verified'); },
        sleep: () => Promise.resolve(),
        emit:  () => {},
        startUnlock: () => {
          const watcher = { stopped: false };
          watchers.push(watcher);
          return { stop: () => { watcher.stopped = true; } };
        },
      });
    } catch (e) { threw = e; }

    assert.notStrictEqual(threw, undefined);
    assert.strictEqual(watchers.length, 3);
    assert.strictEqual(watchers.every((w) => w.stopped), true);
  });

  test('the PIN watcher is stopped before the backoff, not held across it', async () => {
    const events = [];
    let live = 0;

    await signWindows.signWithRetry('signtool sign ...', {
      file:  'App.exe',
      exec:  () => { events.push(`exec(live=${live})`); return Promise.resolve('ok'); },
      sleep: () => Promise.resolve(),
      emit:  () => {},
      startUnlock: () => { live += 1; return { stop: () => { live -= 1; } }; },
    });

    assert.deepStrictEqual(events, ['exec(live=1)']);
    assert.strictEqual(live, 0);
  });

  test('a failure signtool does not name is treated as transient', () => {
    assert.strictEqual(signWindows.isTransientSignFailure(new Error('exit status 1')), true);
    assert.strictEqual(signWindows.isTransientSignFailure(new Error('SignTool Error: No certificates were found')), false);
    assert.strictEqual(signWindows.isTransientSignFailure(new Error('The specified network password is not correct')), false);
  });

  test('a terminated attempt reads as transient, so the next one gets a fresh PIN watcher', async () => {
    // The wording is execWithLimit's (exec-with-limit.test.js proves the
    // mechanism); here it only matters that nothing classifies it as final.
    const limitError = new Error('signtool produced no verdict within 180s and was terminated');
    assert.strictEqual(signWindows.isTransientSignFailure(limitError), true);
    assert.strictEqual(signWindows.SIGN_TIME_LIMIT_MS, 3 * 60 * 1000);

    let watchers = 0;
    let calls = 0;
    let threw;
    try {
      await signWindows.signWithRetry('signtool sign ...', {
        file:  'App.exe',
        exec:  () => { calls += 1; throw limitError; },
        sleep: () => Promise.resolve(),
        emit:  () => {},
        startUnlock: () => { watchers += 1; return { stop: () => {} }; },
      });
    } catch (e) { threw = e; }

    assert.strictEqual(calls, 3);
    assert.strictEqual(watchers, 3);
    assert.match(threw.message, /no verdict within 180s/);
  });
});
