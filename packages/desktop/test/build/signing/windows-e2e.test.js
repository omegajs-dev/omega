// End-to-end tests for the Windows signer: the REAL signtool against the REAL EV
// token, on the box that has them. Nothing is mocked, so every case gates on the
// platform, signtool, a configured token and a self-hosted strategy, and on the
// `--extended` opt-in first; the one case that runs everywhere pins the gate.

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, after, steps, withEnv, applyEnv } = require('@omega.js/desktop/test');

const signerPath = path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'sign-windows.js');
const eventsPath = path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'sign-events.js');
const signWindows = require(signerPath);
const build = require(path.join(__dirname, '..', '..', '..', 'dist', 'build.js'));

const NOT_WINDOWS  = 'Windows-only: signtool + the EV token live on the signing box';
const NO_SIGNTOOL  = 'signtool is not reachable: install the Windows SDK / VS Build Tools, or set SIGNTOOL_PATH';
const CLOUD        = 'strategy=cloud: the windows-sign job runs on hosted windows-latest, not against this box\'s token';
const NOT_EXTENDED = 'extended tests skipped: pass --extended or set TEST_EXTENDED_MODE=true';

// Why this run cannot sign for real, or null when it can. Pure: the platform,
// the environment, whether signtool was found, and the configured signing
// strategy all arrive as arguments, so the gate is provable on a Mac even
// though nothing it guards is.
function gateReason(platform, env, hasSigntool, strategy) {
  if (platform !== 'win32') return NOT_WINDOWS;
  if (!hasSigntool) return NO_SIGNTOOL;

  // A cloud-strategy project signs on a hosted windows-latest through a
  // provider's CLI, so these cases have nothing to prove. Decided BEFORE the
  // token: a cloud box is not supposed to have one.
  if (strategy === 'cloud') return CLOUD;

  try {
    signWindows.resolveSigntoolEnv(env);
  } catch (e) {
    return `no EV token configured on this box: ${e.message}`;
  }

  return null;
}

// Only ever called on Windows (the platform arm short-circuits first), where an
// explicit SIGNTOOL_PATH is the binary itself and anything else has to be on PATH.
function signtoolOnPath(env) {
  env = env || process.env;
  if (env.SIGNTOOL_PATH) return jetpack.exists(env.SIGNTOOL_PATH) === 'file';
  return spawnSync('where', ['signtool'], { encoding: 'utf8' }).status === 0;
}

function currentGate() {
  // Extended mode FIRST: these cases sign for real against the EV token, so the
  // opt-in decides before anything about the box does. Read from the
  // environment at call time, never a module const, so the gate case can take
  // the variable away and prove this arm.
  const extended = process.env.TEST_EXTENDED_MODE === 'true' || process.env.TEST_EXTENDED_MODE === '1';
  if (!extended) return NOT_EXTENDED;

  // The strategy comes from the project's own config, the same call the signer
  // makes, and is only worth resolving where the rest of the gate has passed.
  if (process.platform !== 'win32') return gateReason(process.platform, process.env, false, null);
  return gateReason(process.platform, process.env, signtoolOnPath(process.env), build.getWindowsSignStrategy());
}

// What the signing cases share, filled by the first one that signs.
const state = {};

// The signer, loaded with its event log pointed inside this file's scratch tree.
// sign-events resolves that path ONCE, at require time, so the redirect happens
// before the signer pulls it in, or a test run would append to the box's real
// signing trail. The `after` hook restores the process-wide instances.
function signerFor() {
  if (state.signer) return state.signer;

  state.scratch    = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-sign-e2e-'));
  state.logPath    = path.join(state.scratch, 'events', 'omega-signing.log');
  state.restoreEnv = applyEnv({ OMEGA_SIGN_LOG: state.logPath });

  delete require.cache[require.resolve(eventsPath)];
  delete require.cache[require.resolve(signerPath)];
  state.signer = require(signerPath);

  return state.signer;
}

function readEvents(logPath) {
  if (!jetpack.exists(logPath)) return [];
  return String(jetpack.read(logPath) || '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe('sign-windows (e2e): real signtool against the EV token [Windows only]', () => {
  const step = steps();

  after(() => {
    // Nothing was loaded when every case skipped: leave the environment alone.
    if (!state.scratch) return;

    state.restoreEnv();
    delete require.cache[require.resolve(eventsPath)];
    delete require.cache[require.resolve(signerPath)];
    require(signerPath);

    jetpack.remove(state.scratch);
  });

  test('the gate names why a run cannot sign: platform, signtool, the strategy, the token', step(() => {
    // The only case that runs everywhere: it asserts the skip reasons the
    // rest of this file reports, so a Mac run proves the gate rather than
    // proving nothing.
    const token = { WIN_EV_TOKEN_PATH: 'f'.repeat(40) };

    assert.strictEqual(gateReason('darwin', token, true, 'self-hosted'), NOT_WINDOWS);
    assert.strictEqual(gateReason('linux', token, true, 'self-hosted'), NOT_WINDOWS);

    // On Windows the box still has to have the tool and the cert.
    assert.strictEqual(gateReason('win32', token, false, 'self-hosted'), NO_SIGNTOOL);
    assert.match(gateReason('win32', {}, true, 'self-hosted'), /WIN_EV_TOKEN_PATH/);
    assert.match(gateReason('win32', { WIN_EV_TOKEN_PATH: 'C:\\certs\\ev.pfx' }, true, 'self-hosted'), /WIN_CSC_KEY_PASSWORD/);

    // A cloud project signs on hosted windows-latest, so even a fully
    // equipped box skips, and a cloud box with no token says the same thing,
    // since the strategy is decided before the token it was never meant to hold.
    assert.strictEqual(gateReason('win32', token, true, 'cloud'), CLOUD);
    assert.match(gateReason('win32', token, true, 'cloud'), /cloud/);
    assert.strictEqual(gateReason('win32', {}, true, 'cloud'), CLOUD);

    // Windows + signtool + a configured token, signing on this box, is the
    // one combination that runs: self-hosted and local both sign here.
    assert.strictEqual(gateReason('win32', token, true, 'self-hosted'), null);
    assert.strictEqual(gateReason('win32', token, true, 'local'), null);

    // And before any of that: these five drive the REAL token, so the bare
    // lane never reaches them. currentGate reads the opt-in at call time,
    // which is what lets this case take it away and see the reason change.
    withEnv(['TEST_EXTENDED_MODE'], () => {
      assert.strictEqual(currentGate(), NOT_EXTENDED);
    });

    // And every OTHER case in this file asks the gate before it does
    // anything: on the box these drive the real token, so an ungated one
    // would sign (or fail a PIN) whenever the lane runs.
    const source = fs.readFileSync(__filename, 'utf8');
    // Needles assembled so this case's own text is not one of their hits.
    const cases  = source.split(`\n  ${'test'}(`).slice(1);
    assert.strictEqual(cases.length, 6);
    for (const body of cases.slice(1)) {
      if (!body.includes(`if (reason) return t.${'skip'}(reason)`)) {
        throw new Error(`an e2e case does not gate before it signs: ${body.slice(0, 120)}`);
      }
    }
  }));

  test('signs an unsigned exe through the real signtool path', step(async (t) => {
    const reason = currentGate();
    if (reason) return t.skip(reason);

    const signer = signerFor();
    const inDir  = path.join(state.scratch, 'in');
    const outDir = path.join(state.scratch, 'out');
    jetpack.dir(inDir);

    // The same sample binary `--smoke` signs, from the signer's own helper.
    const target = signer.copySampleExe(path.join(inDir, 'omega-sign-e2e.exe'));
    const before = fs.readFileSync(target);

    await signer.signWithSigntool([target], inDir, outDir);

    const signedPath = path.join(outDir, 'omega-sign-e2e.exe');
    assert.strictEqual(fs.existsSync(signedPath), true);

    // A signature is appended to the PE, so the output is bigger than the
    // input and never byte-identical to it; the input is left untouched.
    const after = fs.readFileSync(signedPath);
    assert.ok(after.length > before.length);
    assert.strictEqual(after.equals(before), false);
    assert.strictEqual(fs.readFileSync(target).equals(before), true);

    state.unsignedPath = target;
    state.signedPath   = signedPath;
  }));

  test('signtool verify reports the signed copy as signed', step(async (t) => {
    const reason = currentGate();
    if (reason) return t.skip(reason);

    const result = await state.signer.verifyOnly([state.signedPath]);

    assert.strictEqual(result.signed, 1);
    assert.strictEqual(result.unsigned, 0);
    assert.strictEqual(result.total, 1);
  }));

  test('signtool verify rejects the unsigned original', step(async (t) => {
    const reason = currentGate();
    if (reason) return t.skip(reason);

    // The other half of the proof: verify has to say no to the copy that was
    // never signed, or a green verify means nothing.
    const result = await state.signer.verifyOnly([state.unsignedPath]);

    assert.strictEqual(result.signed, 0);
    assert.strictEqual(result.unsigned, 1);
  }));

  test('the sign-events log carries the attempt trail for that file', step((t) => {
    const reason = currentGate();
    if (reason) return t.skip(reason);

    const events = readEvents(state.logPath).filter((e) => e.file === 'omega-sign-e2e.exe');
    const names  = events.map((e) => e.event);

    assert.ok(names.includes('sign-start'), `expected ${JSON.stringify(names)} to include ${JSON.stringify('sign-start')}`);
    assert.ok(names.includes('sign-attempt'), `expected ${JSON.stringify(names)} to include ${JSON.stringify('sign-attempt')}`);
    assert.ok(names.includes('sign-done'), `expected ${JSON.stringify(names)} to include ${JSON.stringify('sign-done')}`);
    assert.ok(!names.includes('sign-fail'), `expected ${JSON.stringify(names)} not to include ${JSON.stringify('sign-fail')}`);

    const attempts = events.filter((e) => e.event === 'sign-attempt');
    assert.strictEqual(attempts[0].attempt, 1);
    assert.strictEqual(attempts[0].of, signWindows.SIGN_ATTEMPTS);

    const start = events.find((e) => e.event === 'sign-start');
    assert.strictEqual(start.mode, signWindows.resolveSigntoolEnv().useThumbprint ? 'thumbprint' : 'pfx');
    assert.strictEqual(typeof start.ts, 'string');
  }));

  test('one windows-sign job end to end: --in release --out release/signed', { timeout: 180000 }, step(async (t) => {
    const reason = currentGate();
    if (reason) return t.skip(reason);

    // The CI job runs `npx omega sign-windows --in release --out release/signed`.
    // The runner only hosts the job, so this drives the command module the CLI
    // dispatches to, with the flags parsed the way the router hands them over.
    const signer     = signerFor();
    const releaseDir = path.join(state.scratch, 'job', 'release');
    const signedDir  = path.join(releaseDir, 'signed');
    jetpack.dir(releaseDir);
    signer.copySampleExe(path.join(releaseDir, 'omega-runner-job.exe'));

    await signer({ _: ['sign-windows'], in: releaseDir, out: signedDir });

    const signedPath = path.join(signedDir, 'omega-runner-job.exe');
    assert.strictEqual(fs.existsSync(signedPath), true);

    const result = await signer.verifyOnly([signedPath]);
    assert.strictEqual(result.signed, 1);

    // The job's own bookends, which is what `runner monitor` renders per job.
    const events    = readEvents(state.logPath);
    const jobEvents = events.filter((e) => e.event === 'job-end');
    const eventNames = events.map((e) => e.event);
    assert.ok(eventNames.includes('job-end'), `expected ${JSON.stringify(eventNames)} to include ${JSON.stringify('job-end')}`);
    assert.strictEqual(jobEvents[jobEvents.length - 1].ok, true);
  }));
});
