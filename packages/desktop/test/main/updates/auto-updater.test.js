// Main-process tests for lib/auto-updater.js: state machine, dev simulation,
// 30-day pending-update gate (first-download-wins).
//
// Each test resets the updater + clears storage so we get clean state.

const assert = require('node:assert/strict');
const util = require('node:util');
const { describe, inApp } = require('@omega.js/desktop/test');
const { ownEnv } = require('../../../dist/vendor/devkit/test/with-env.js');

const STORAGE_KEY = 'autoUpdater';
const DAY_MS = 24 * 60 * 60 * 1000;
// A pending timer's delay that never comes due within a run.
const NEVER_DUE_MS = 1000000;
// How often a case marks "the user" active: well inside the 3 s testing idle threshold.
const ACTIVITY_BUMP_MS = 500;
// A value only a case's own env holds.
const ENV_MARKER = 'marker-only-the-env-holds';

// Shut the updater down on a clean store, boot it again on an env of its own holding
// `vars` (an undefined value clears the var), and answer the function that reboots it
// on the process's env.
async function reinit(omega, vars) {
  const updater = omega.autoUpdater;
  updater.shutdown();
  omega.storage.set(STORAGE_KEY, null);

  await updater.initialize(omega, { env: ownEnv(vars) });
  return async () => {
    updater.shutdown();
    // Subsequent tests get a working updater + IPC handlers.
    await updater.initialize(omega);
  };
}

// Boot the updater on one `autoUpdate` value (undefined leaves the section out) with an update
// waiting in the simulator, ask it for a check, and answer what it wired and whether it checked.
async function bootWith(omega, autoUpdate) {
  const { config, autoUpdater: updater } = omega;
  const kept = config.autoUpdate;
  let restore = null;
  try {
    if (autoUpdate === undefined) delete config.autoUpdate;
    else config.autoUpdate = autoUpdate;
    restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
    const wired = {
      library: updater._library !== null,
      startupCheck: updater._pendingTimers.length > 0,
      feedCheck: updater._feedCheckIntervalId !== null,
      idleEval: updater._idleEvalIntervalId !== null,
    };
    await updater.checkNow({ userInitiated: true });
    return { wired, checked: updater.getStatus().code !== 'idle' };
  } finally {
    config.autoUpdate = kept;
    if (restore) await restore();
  }
}

// The plain fields of the updater's status a case reads back.
const statusFacts = (s) => ({
  code: s.code, version: s.version, percent: s.percent, downloadedAt: s.downloadedAt,
  error: s.error && { message: s.error.message },
});

// A stand-in for the electron-updater library: counts or records each check.
const stubLibrary = (onCheck) => ({
  checkForUpdates: async () => { onCheck(); },
  quitAndInstall: () => {},
  autoDownload: true,
  on: () => {},
});

describe('auto-updater (main)', () => {
  inApp('main', ({ test, after, steps, waitFor, thrownBy, omega }) => {
    const step = steps();
    after(async () => {
      omega.autoUpdater.shutdown();
      omega.storage.set(STORAGE_KEY, null);
      await omega.autoUpdater.initialize(omega);
    });

    test('initialize ran during boot: initial status is idle', step(() => {
      return statusFacts(omega.autoUpdater.getStatus());
    }), (status) => {
      assert.strictEqual(status.code, 'idle');
      assert.strictEqual(status.percent, 0);
      assert.strictEqual(status.error, null);
    });

    // Booleans alone leave the app: a failure must not print what this case guards.
    test('a printed updater or app never shows the env the updater reads', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available', GH_TOKEN: ENV_MARKER });
      const prints = (value) => util.inspect(value, { depth: Infinity, maxArrayLength: null, maxStringLength: null }).includes(ENV_MARKER);
      try {
        return { onThatEnv: omega.autoUpdater._isSimulating(), updater: prints(omega.autoUpdater), app: prints(omega) };
      } finally { await restore(); }
    }), ({ onThatEnv, updater, app }) => {
      assert.strictEqual(onThatEnv, true, 'the updater runs on that env');
      assert.strictEqual(updater, false, 'a printed updater holds no env value');
      assert.strictEqual(app, false, 'nor does the printed app that holds it');
    });

    test('dev simulation: available scenario walks state through downloaded', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
      try {
        await omega.autoUpdater.checkNow({ userInitiated: true });
        await waitFor(() => omega.autoUpdater.getStatus().code === 'downloaded', { timeout: 5000 });

        return statusFacts(omega.autoUpdater.getStatus());
      } finally { await restore(); }
    }), (s) => {
      assert.strictEqual(s.code, 'downloaded');
      assert.strictEqual(s.version, '999.0.0');
      assert.strictEqual(s.percent, 100);
      assert.strictEqual(typeof s.downloadedAt, 'number');
    });

    test('dev simulation: unavailable scenario lands in not-available', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'unavailable' });
      try {
        await omega.autoUpdater.checkNow({ userInitiated: false });
        await waitFor(() => omega.autoUpdater.getStatus().code === 'not-available');

        return statusFacts(omega.autoUpdater.getStatus());
      } finally { await restore(); }
    }), (s) => {
      assert.strictEqual(s.code, 'not-available');
      assert.strictEqual(s.error, null);
    });

    test('dev simulation: error scenario lands in error', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'error' });
      try {
        await omega.autoUpdater.checkNow({ userInitiated: false });
        await waitFor(() => omega.autoUpdater.getStatus().code === 'error');

        return statusFacts(omega.autoUpdater.getStatus());
      } finally { await restore(); }
    }), (s) => {
      assert.strictEqual(s.code, 'error');
      assert.notStrictEqual(s.error, undefined);
      assert.match(s.error.message, /Simulated/);
    });

    test('simulate(): available scenario walks state through downloaded with no env var set', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      try {
        await omega.autoUpdater.simulate('available');
        await waitFor(() => omega.autoUpdater.getStatus().code === 'downloaded', { timeout: 5000 });

        return statusFacts(omega.autoUpdater.getStatus());
      } finally { await restore(); }
    }), (s) => {
      assert.strictEqual(s.code, 'downloaded');
      assert.strictEqual(s.version, '999.0.0');
      assert.strictEqual(s.percent, 100);
    });

    test('simulate(): unavailable scenario lands in not-available', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      try {
        await omega.autoUpdater.simulate('unavailable');
        await waitFor(() => omega.autoUpdater.getStatus().code === 'not-available');

        return statusFacts(omega.autoUpdater.getStatus()).error;
      } finally { await restore(); }
    }), (error) => assert.strictEqual(error, null));

    test('simulate(): error scenario lands in error', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      try {
        await omega.autoUpdater.simulate('error');
        await waitFor(() => omega.autoUpdater.getStatus().code === 'error');

        return omega.autoUpdater.getStatus().error.message;
      } finally { await restore(); }
    }), (message) => assert.match(message, /Simulated/));

    test('simulate(): unknown scenario throws', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      try {
        return {
          unknown: await thrownBy(() => omega.autoUpdater.simulate('sideways')),
          missing: await thrownBy(() => omega.autoUpdater.simulate()),
        };
      } finally { await restore(); }
    }), ({ unknown, missing }) => {
      assert.match(unknown, /unknown scenario/i);
      assert.match(missing, /scenario required/i);
    });

    test('simulate(): refuses in a production build unless OMEGA_DEV_UPDATE is set', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      const origIsProduction = omega.isProduction;
      omega.isProduction = () => true;
      try {
        const refusal = await thrownBy(() => omega.autoUpdater.simulate('available'));
        const code = omega.autoUpdater.getStatus().code;

        // ...but a packaged QA build launched with the env var set may still simulate.
        omega.autoUpdater.shutdown();
        await omega.autoUpdater.initialize(omega, { env: ownEnv({ OMEGA_DEV_UPDATE: 'available' }) });
        await omega.autoUpdater.simulate('unavailable');
        await waitFor(() => omega.autoUpdater.getStatus().code === 'not-available');
        return { refusal, code };
      } finally {
        omega.isProduction = origIsProduction;
        await restore();
      }
    }), ({ refusal, code }) => {
      assert.match(refusal, /production/i);
      assert.strictEqual(code, 'idle');
    });

    // The whole point of the session flag: simulate() leaves the synthetic library
    // wired, so every LATER trigger (the hourly feed tick) drives the simulator too.
    // Without _isSimulating() latching, that fake 'downloaded' walks into the real
    // install path and flips the omega instance's quit latch.
    test('simulate(): latches the session so a later feed tick cannot reach the real install path', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      const u = omega.autoUpdater;
      const origPrompt = u._promptToInstall;
      let promptCalls = 0;
      u._promptToInstall = async () => { promptCalls++; };
      try {
        await u.simulate('unavailable');
        await waitFor(() => u.getStatus().code === 'not-available');
        const simulating = u._isSimulating();

        // The feed tick calls checkForUpdates() with no scenario: the simulator falls
        // back to 'available' and lands on a fake downloaded v999.0.0.
        await u._feedCheckTick();
        await waitFor(() => u.getStatus().code === 'downloaded', { timeout: 5000 });

        // User idle well past the threshold, background check: only the simulation
        // guard stands between this and a real install.
        u._userInitiated = false;
        u._lastActivityAt = Date.now() - (10 * 60 * 1000);
        u._evaluateIdleInstall();

        return { simulating, allowQuit: omega._allowQuit, promptCalls };
      } finally {
        u._promptToInstall = origPrompt;
        omega._allowQuit = false;
        await restore();
      }
    }), ({ simulating, allowQuit, promptCalls }) => {
      assert.strictEqual(simulating, true);
      assert.strictEqual(allowQuit, false);
      assert.strictEqual(promptCalls, 0);
    });

    test('simulate(): shutdown clears the session flag', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      const u = omega.autoUpdater;
      try {
        await u.simulate('unavailable');
        const simulating = u._isSimulating();

        u.shutdown();
        return { simulating, afterShutdown: u._isSimulating() };
      } finally { await restore(); }
    }), ({ simulating, afterShutdown }) => {
      assert.strictEqual(simulating, true);
      assert.strictEqual(afterShutdown, false);
    });

    test('simulate(): refuses while a cascade is already running', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      const u = omega.autoUpdater;
      try {
        await u.simulate('available');
        const devSimulating = u._devSimulating;

        const refusal = await thrownBy(() => u.simulate('error'));
        // The refused call must not have reset the running cascade's state.
        const code = u.getStatus().code;
        await waitFor(() => u.getStatus().code === 'downloaded', { timeout: 5000 });
        return { devSimulating, refusal, code };
      } finally { await restore(); }
    }), ({ devSimulating, refusal, code }) => {
      assert.strictEqual(devSimulating, true);
      assert.match(refusal, /already running/i);
      assert.notStrictEqual(code, 'idle');
    });

    test('dev simulation: the env-var cascade never writes the pendingUpdate storage key', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
      try {
        await omega.autoUpdater.checkNow({ userInitiated: false });
        await waitFor(() => omega.autoUpdater.getStatus().code === 'downloaded', { timeout: 5000 });

        // The fake download stamps memory (the in-session UI flow reads the
        // same as a real one) but must leave the production record alone.
        return {
          downloadedAtType: typeof omega.autoUpdater.getStatus().downloadedAt,
          pendingType: typeof omega.storage.get(`${STORAGE_KEY}.pendingUpdate`),
        };
      } finally { await restore(); }
    }), ({ downloadedAtType, pendingType }) => {
      assert.strictEqual(downloadedAtType, 'number');
      assert.strictEqual(pendingType, 'undefined');
    });

    test('simulate(): the cascade never writes the pendingUpdate storage key', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      try {
        await omega.autoUpdater.simulate('available');
        await waitFor(() => omega.autoUpdater.getStatus().code === 'downloaded', { timeout: 5000 });

        return {
          downloadedAtType: typeof omega.autoUpdater.getStatus().downloadedAt,
          pendingType: typeof omega.storage.get(`${STORAGE_KEY}.pendingUpdate`),
        };
      } finally { await restore(); }
    }), ({ downloadedAtType, pendingType }) => {
      assert.strictEqual(downloadedAtType, 'number');
      assert.strictEqual(pendingType, 'undefined');
    });

    // Heals profiles an older build already polluted: a simulated record
    // whose version can never be applied would otherwise seed the 30-day
    // gate and force-install the first REAL download on the spot.
    test('a stale simulated pendingUpdate cannot seed a real download (30-day gate does not force install)', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      const updater = omega.autoUpdater;
      let quitCalled = false;
      let origQuit;
      try {
        // A 40-day-old simulator record, then a boot so the reconciler sees it.
        const staleTs = Date.now() - (40 * DAY_MS);
        omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, { version: '999.0.0', downloadedAt: staleTs });
        updater.shutdown();
        await updater.initialize(omega);

        const healed = {
          pending: omega.storage.get(`${STORAGE_KEY}.pendingUpdate`),
          downloadedAt: updater._state.downloadedAt,
        };

        // A real update downloads: it starts its OWN 30-day clock.
        const before = Date.now();
        origQuit = updater._library.quitAndInstall;
        updater._library.quitAndInstall = () => { quitCalled = true; };
        updater._library.emit('update-downloaded', { version: '2.0.0' });

        return {
          healed,
          before,
          stored: omega.storage.get(`${STORAGE_KEY}.pendingUpdate`),
          stateDownloadedAt: updater._state.downloadedAt,
          quitCalled,
        };
      } finally {
        // The spy sat on the shared electron-updater singleton.
        if (origQuit) updater._library.quitAndInstall = origQuit;
        omega._allowQuit = false;
        await restore();
      }
    }), ({ healed, before, stored, stateDownloadedAt, quitCalled }) => {
      assert.strictEqual(healed.pending, null);
      assert.strictEqual(healed.downloadedAt, null);
      assert.strictEqual(stored.version, '2.0.0');
      assert.ok(stored.downloadedAt >= before);
      assert.strictEqual(stateDownloadedAt, stored.downloadedAt);
      assert.strictEqual(quitCalled, false);
    });

    // A REAL download, not the simulator: the simulator deliberately never
    // writes this key (see the two cases above).
    test('first download persists pendingUpdate to storage', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      const updater = omega.autoUpdater;
      try {
        updater._library.emit('update-downloaded', { version: '2.0.0' });
        return { code: updater.getStatus().code, stored: omega.storage.get(`${STORAGE_KEY}.pendingUpdate`) };
      } finally { await restore(); }
    }), ({ code, stored }) => {
      assert.strictEqual(code, 'downloaded');
      assert.notStrictEqual(stored, undefined);
      assert.strictEqual(stored.version, '2.0.0');
      assert.strictEqual(typeof stored.downloadedAt, 'number');
    });

    test('subsequent download keeps downloadedAt but tracks the NEW version (first timer wins, clear-on-apply matches)', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      try {
        // Plant an older pending-update record manually.
        const oldTs = Date.now() - (10 * DAY_MS);  // 10 days ago
        omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, { version: '888.0.0', downloadedAt: oldTs });

        // Call _recordDownloadedAt for a "new" download.
        omega.autoUpdater._recordDownloadedAt('2.0.0');

        return { oldTs, stored: omega.storage.get(`${STORAGE_KEY}.pendingUpdate`) };
      } finally { await restore(); }
    }), ({ oldTs, stored }) => {
      // Timer unchanged (first-download-wins), but the version must track
      // the newest download: after installing 2.0.0, the clear-on-apply
      // check (pending.version === getVersion()) has to match, or the stale
      // flag would force-install every future download instantly forever.
      assert.strictEqual(stored.downloadedAt, oldTs);
      assert.strictEqual(stored.version, '2.0.0');
    });

    test('30-day gate: pending update older than maxAgeMs forces installNow', step(async () => {
      const restore = await reinit(omega, {});
      let installCalled = false;
      try {
        // Override installNow to capture the trigger without actually quitting.
        const origInstall = omega.autoUpdater.installNow;
        omega.autoUpdater.installNow = async () => { installCalled = true; return true; };

        // Plant an old pending-update.
        omega.autoUpdater._state.downloadedAt = Date.now() - (31 * DAY_MS);
        omega.autoUpdater._options.maxAgeMs = 30 * DAY_MS;

        const triggered = omega.autoUpdater._enforceMaxAgeGate();

        omega.autoUpdater.installNow = origInstall;
        return { triggered, installCalled };
      } finally { await restore(); }
    }), ({ triggered, installCalled }) => {
      assert.strictEqual(triggered, true);
      assert.strictEqual(installCalled, true);
    });

    // At reconcile the gate provably CANNOT install (state is 'idle' and installNow
    // requires 'downloaded'): the install must fire when the startup re-download
    // lands, via the update-downloaded handler.
    test('30-day gate: carried-over stale pending installs when update-downloaded fires (real installNow state guard)', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: undefined });
      const updater = omega.autoUpdater;
      let quitCalled = false;
      let origQuit;
      try {
        // Plant a >30-day pending update, then reconcile like a fresh boot.
        const oldTs = Date.now() - (31 * DAY_MS);
        omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, { version: '777.0.0', downloadedAt: oldTs });
        updater._options.maxAgeMs = 30 * DAY_MS;
        updater._reconcilePendingUpdate();

        // Reconcile alone cannot install: the REAL installNow refuses on 'idle'.
        const reconciled = { code: updater._state.code, installed: await updater.installNow() };

        // The startup re-download lands: the wired update-downloaded handler
        // must enforce the gate against the restored ORIGINAL downloadedAt.
        origQuit = updater._library.quitAndInstall;
        updater._library.quitAndInstall = () => { quitCalled = true; };
        updater._library.emit('update-downloaded', { version: '777.0.0' });
        return {
          reconciled, oldTs, code: updater._state.code, downloadedAt: updater._state.downloadedAt, quitCalled,
        };
      } finally {
        // The spy sat on the shared electron-updater singleton; the install
        // path also flipped the omega instance's quit latch: undo both.
        if (origQuit) updater._library.quitAndInstall = origQuit;
        omega._allowQuit = false;
        await restore();
      }
    }), ({ reconciled, oldTs, code, downloadedAt, quitCalled }) => {
      assert.strictEqual(reconciled.code, 'idle');
      assert.strictEqual(reconciled.installed, false);
      assert.strictEqual(code, 'downloaded');
      assert.strictEqual(downloadedAt, oldTs); // first-download-wins
      assert.strictEqual(quitCalled, true);
    });

    test('30-day gate: fresh pending update does NOT force install', step(async () => {
      const restore = await reinit(omega, {});
      try {
        omega.autoUpdater._state.downloadedAt = Date.now() - (5 * DAY_MS);
        omega.autoUpdater._options.maxAgeMs = 30 * DAY_MS;

        return omega.autoUpdater._enforceMaxAgeGate();
      } finally { await restore(); }
    }), (triggered) => assert.strictEqual(triggered, false));

    test('pendingUpdate cleared when current version matches (update was applied)', step(async () => {
      const restore = await reinit(omega, {});
      try {
        // Stash a pending-update entry whose version matches our current package version.
        const currentVersion = omega.getVersion();

        omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, {
          version: currentVersion,
          downloadedAt: Date.now() - (5 * DAY_MS),
        });

        // Re-init triggers the reconciler.
        omega.autoUpdater.shutdown();
        await omega.autoUpdater.initialize(omega);

        return { currentVersion, stillThere: omega.storage.get(`${STORAGE_KEY}.pendingUpdate`) };
      } finally { await restore(); }
    }), ({ currentVersion, stillThere }) => {
      assert.strictEqual(typeof currentVersion, 'string');
      assert.strictEqual(stillThere, null);
    });

    test('checkNow returns current status object', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'unavailable' });
      try {
        const result = await omega.autoUpdater.checkNow();
        return { codeType: typeof result.code, hasPercent: 'percent' in result };
      } finally { await restore(); }
    }), ({ codeType, hasPercent }) => {
      assert.strictEqual(codeType, 'string');
      assert.strictEqual(hasPercent, true);
    });

    test('IPC handler registered: desktop:auto-updater:status returns status', step(async () => {
      const result = await omega.ipc.invoke('desktop:auto-updater:status');
      return typeof result.code;
    }), (codeType) => assert.strictEqual(codeType, 'string'));

    test('enabled=false: skip wiring, no library, no interval', step(async () => {
      omega.autoUpdater.shutdown();
      const cfg = omega.config;
      const orig = cfg.autoUpdate;
      cfg.autoUpdate = { enabled: false };
      try {
        await omega.autoUpdater.initialize(omega);
        return {
          feedCheck: omega.autoUpdater._feedCheckIntervalId,
          idleEval: omega.autoUpdater._idleEvalIntervalId,
          library: omega.autoUpdater._library,
        };
      } finally {
        cfg.autoUpdate = orig;
        omega.autoUpdater.shutdown();
        await omega.autoUpdater.initialize(omega);
      }
    }), ({ feedCheck, idleEval, library }) => {
      assert.strictEqual(feedCheck, null);
      assert.strictEqual(idleEval, null);
      assert.strictEqual(library, null);
    });

    test('autoUpdate: false turns the updater off: nothing wired, nothing checked', () => bootWith(omega, false), (value) => {
      assert.deepStrictEqual(value, { wired: { library: false, startupCheck: false, feedCheck: false, idleEval: false }, checked: false });
    });

    test('an updater turned off still answers a page: the status is idle, a check checks nothing, an install does nothing', async () => {
      const { config, autoUpdater: updater, ipc } = omega;
      const requests = ['status', 'check-now', 'install-now'];
      const kept = config.autoUpdate;
      let restore = null;
      updater.shutdown();
      // The harness's own boot answered these with the updater on: only this start may answer now.
      for (const request of requests) ipc.unhandle(`desktop:auto-updater:${request}`);
      config.autoUpdate = { enabled: false };
      try {
        // An update waits in the simulator, so a check that ran would show in the code it answers.
        restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
        const answers = {};
        for (const request of requests) {
          answers[request] = await ipc.invoke(`desktop:auto-updater:${request}`).then((answer) => answer.code ?? answer, (e) => e.message);
        }
        return answers;
      } finally {
        config.autoUpdate = kept;
        if (restore) await restore();
      }
    }, (answers) => assert.deepStrictEqual(answers, { status: 'idle', 'check-now': 'idle', 'install-now': false }));

    test('no autoUpdate section leaves the updater on: wired, and it checks', () => bootWith(omega, undefined), (value) => {
      assert.deepStrictEqual(value, { wired: { library: true, startupCheck: true, feedCheck: true, idleEval: true }, checked: true });
    });

    // Idle-aware install: the post-download install path is centralized in the periodic
    // tick. These cases call _evaluateIdleInstall() directly with stubbed installNow and
    // _promptToInstall, so no real BrowserWindow or dialog is needed and nothing quits.

    test('markActive() bumps _lastActivityAt to current time', step(() => {
      const u = omega.autoUpdater;
      u._lastActivityAt = 0;
      const before = Date.now();
      u.markActive();
      const after = Date.now();
      return { lastActivityAt: u._lastActivityAt, before, after };
    }), ({ lastActivityAt, before, after }) => {
      assert.strictEqual(lastActivityAt >= before, true);
      assert.strictEqual(lastActivityAt <= after, true);
    });

    test('_onActivityIpc routes through to markActive', step(() => {
      const u = omega.autoUpdater;
      u._lastActivityAt = 0;
      u._onActivityIpc();
      return u._lastActivityAt;
    }), (lastActivityAt) => assert.strictEqual(lastActivityAt > 0, true));

    test('IPC channel desktop:auto-updater:activity is registered + bumps activity timestamp', step(() => {
      const u = omega.autoUpdater;
      // initialize() registered the listener: verify presence + simulate an inbound
      // renderer message by invoking each registered listener directly. In-process
      // this matches what `ipcMain.on(channel, ...)` does on a real `ipcRenderer.send`.
      const listeners = omega.ipc._listeners['desktop:auto-updater:activity'];
      const registered = listeners !== undefined;
      const size = listeners.size;
      u._lastActivityAt = 0;
      listeners.forEach((fn) => fn());
      return { registered, size, lastActivityAt: u._lastActivityAt };
    }), ({ registered, size, lastActivityAt }) => {
      assert.strictEqual(registered, true);
      assert.strictEqual(size > 0, true);
      assert.strictEqual(lastActivityAt > 0, true);
    });

    test('idle-install: when idle ≥ threshold + state=downloaded, installNow fires', step(() => {
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      let installCalled = false;
      u.installNow = async () => { installCalled = true; return true; };
      try {
        // Force state into "downloaded", non-user-initiated, with idle past threshold.
        u._state = { ...u._state, code: 'downloaded', version: '1.2.3' };
        u._userInitiated = false;
        u._promptedForVersion = null;
        // Simulate 16 minutes of idle.
        u._lastActivityAt = Date.now() - (16 * 60 * 1000);
        // Bypass dev-mode bail so we exercise the real path.
        const origIsSimulating = u._isSimulating;
        u._isSimulating = () => false;
        try {
          u._evaluateIdleInstall();
        } finally { u._isSimulating = origIsSimulating; }
        return installCalled;
      } finally { u.installNow = origInstall; }
    }), (installCalled) => assert.strictEqual(installCalled, true));

    test('idle-install: when active, prompt fires once per version (no install)', step(() => {
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      const origPrompt  = u._promptToInstall;
      let installCalled = false;
      let promptCalls   = 0;
      u.installNow = async () => { installCalled = true; return true; };
      u._promptToInstall = async () => { promptCalls++; };
      try {
        u._state = { ...u._state, code: 'downloaded', version: '1.2.3' };
        u._userInitiated = false;
        u._promptedForVersion = null;
        u._lastActivityAt = Date.now();   // active right now
        const origIsSimulating = u._isSimulating;
        u._isSimulating = () => false;
        try {
          u._evaluateIdleInstall();
          u._evaluateIdleInstall();
          u._evaluateIdleInstall();
        } finally { u._isSimulating = origIsSimulating; }
        return { installCalled, promptCalls, promptedForVersion: u._promptedForVersion };
      } finally {
        u.installNow = origInstall;
        u._promptToInstall = origPrompt;
      }
    }), ({ installCalled, promptCalls, promptedForVersion }) => {
      assert.strictEqual(installCalled, false);     // user is active: no surprise install
      assert.strictEqual(promptCalls, 1);           // dedup'd by _promptedForVersion
      assert.strictEqual(promptedForVersion, '1.2.3');
    });

    test('idle-install: a NEW downloaded version re-arms the prompt', step(() => {
      const u = omega.autoUpdater;
      const origPrompt = u._promptToInstall;
      let promptCalls  = 0;
      u._promptToInstall = async () => { promptCalls++; };
      try {
        u._userInitiated = false;
        u._promptedForVersion = null;
        u._lastActivityAt = Date.now();
        const origIsSimulating = u._isSimulating;
        u._isSimulating = () => false;
        try {
          u._state = { ...u._state, code: 'downloaded', version: '1.2.3' };
          u._evaluateIdleInstall();
          u._evaluateIdleInstall();
          const firstPrompts = promptCalls;

          // Newer download: version flips. _promptedForVersion still 1.2.3, so 1.2.4 should re-prompt.
          u._state = { ...u._state, code: 'downloaded', version: '1.2.4' };
          u._evaluateIdleInstall();
          return { firstPrompts, promptCalls, promptedForVersion: u._promptedForVersion };
        } finally { u._isSimulating = origIsSimulating; }
      } finally { u._promptToInstall = origPrompt; }
    }), ({ firstPrompts, promptCalls, promptedForVersion }) => {
      assert.strictEqual(firstPrompts, 1);
      assert.strictEqual(promptCalls, 2);
      assert.strictEqual(promptedForVersion, '1.2.4');
    });

    test('idle-install: skipped entirely when state !== downloaded', step(() => {
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      const origPrompt  = u._promptToInstall;
      let installCalled = false;
      let promptCalls   = 0;
      u.installNow = async () => { installCalled = true; return true; };
      u._promptToInstall = async () => { promptCalls++; };
      try {
        for (const code of ['idle', 'checking', 'available', 'downloading', 'not-available', 'error']) {
          u._state = { ...u._state, code, version: '1.2.3' };
          u._userInitiated = false;
          u._lastActivityAt = Date.now() - (16 * 60 * 1000);   // idle, but state isn't downloaded
          const origIsSimulating = u._isSimulating;
          u._isSimulating = () => false;
          try { u._evaluateIdleInstall(); } finally { u._isSimulating = origIsSimulating; }
        }
        return { installCalled, promptCalls };
      } finally {
        u.installNow = origInstall;
        u._promptToInstall = origPrompt;
      }
    }), ({ installCalled, promptCalls }) => {
      assert.strictEqual(installCalled, false);
      assert.strictEqual(promptCalls, 0);
    });

    test('idle-install: skipped when _userInitiated=true (consumer UI owns the path)', step(() => {
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      const origPrompt  = u._promptToInstall;
      let installCalled = false;
      let promptCalls   = 0;
      u.installNow = async () => { installCalled = true; return true; };
      u._promptToInstall = async () => { promptCalls++; };
      try {
        u._state = { ...u._state, code: 'downloaded', version: '1.2.3' };
        u._userInitiated = true;
        u._promptedForVersion = null;
        u._lastActivityAt = Date.now() - (16 * 60 * 1000);   // idle
        const origIsSimulating = u._isSimulating;
        u._isSimulating = () => false;
        try { u._evaluateIdleInstall(); } finally { u._isSimulating = origIsSimulating; }
        return { installCalled, promptCalls };
      } finally {
        u.installNow = origInstall;
        u._promptToInstall = origPrompt;
      }
    }), ({ installCalled, promptCalls }) => {
      assert.strictEqual(installCalled, false);
      assert.strictEqual(promptCalls, 0);
    });

    test('idle-install: dev mode bails out (no install, no prompt)', step(() => {
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      const origPrompt  = u._promptToInstall;
      let installCalled = false;
      let promptCalls   = 0;
      u.installNow = async () => { installCalled = true; return true; };
      u._promptToInstall = async () => { promptCalls++; };
      try {
        u._state = { ...u._state, code: 'downloaded', version: '1.2.3' };
        u._userInitiated = false;
        u._lastActivityAt = Date.now() - (16 * 60 * 1000);
        const origIsSimulating = u._isSimulating;
        u._isSimulating = () => true;   // simulate OMEGA_DEV_UPDATE set
        try { u._evaluateIdleInstall(); } finally { u._isSimulating = origIsSimulating; }
        return { installCalled, promptCalls };
      } finally {
        u.installNow = origInstall;
        u._promptToInstall = origPrompt;
      }
    }), ({ installCalled, promptCalls }) => {
      assert.strictEqual(installCalled, false);
      assert.strictEqual(promptCalls, 0);
    });

    // checkNow() concurrency and dedup.

    test('checkNow: dedupes: second call while state=checking returns without re-checking', step(async () => {
      const u = omega.autoUpdater;
      // Stub the underlying library so we can count calls.
      const origLib = u._library;
      let checkCalls = 0;
      u._library = stubLibrary(() => { checkCalls++; });
      try {
        // Force state to "checking": _readyToCheck() should refuse new checks.
        u._state = { ...u._state, code: 'checking' };
        await u.checkNow({ userInitiated: false });
        await u.checkNow({ userInitiated: false });
        await u.checkNow({ userInitiated: false });
        return checkCalls;
      } finally { u._library = origLib; }
    }), (checkCalls) => assert.strictEqual(checkCalls, 0));

    test('checkNow: dedupes from each non-ready state (downloading, available, downloaded)', step(async () => {
      const u = omega.autoUpdater;
      const origLib = u._library;
      let checkCalls = 0;
      u._library = stubLibrary(() => { checkCalls++; });
      try {
        for (const code of ['available', 'downloading', 'downloaded']) {
          u._state = { ...u._state, code };
          await u.checkNow({ userInitiated: false });
        }
        return checkCalls;
      } finally { u._library = origLib; }
    }), (checkCalls) => assert.strictEqual(checkCalls, 0));

    test('checkNow: _userInitiated does NOT leak when state is non-ready', step(async () => {
      // A background periodic check sets _userInitiated=false and starts downloading;
      // a user's "Check for Updates" then calls checkNow({userInitiated: true}), whose
      // check is skipped, so the flag must stay false or idle-install breaks.
      const u = omega.autoUpdater;
      u._state = { ...u._state, code: 'downloading' };   // mid-flight
      u._userInitiated = false;                          // initial periodic check

      await u.checkNow({ userInitiated: true });          // user clicks: should be ignored

      return u._userInitiated;
    }), (userInitiated) => assert.strictEqual(userInitiated, false)); // still false: leak prevented

    test('checkNow: _userInitiated DOES flip when the call actually performs a check', step(async () => {
      const u = omega.autoUpdater;
      const origLib = u._library;
      u._library = stubLibrary(() => {});   // no-op so the test runs synchronously
      try {
        u._state = { ...u._state, code: 'idle' };
        u._userInitiated = false;
        await u.checkNow({ userInitiated: true });
        return u._userInitiated;
      } finally { u._library = origLib; }
    }), (userInitiated) => assert.strictEqual(userInitiated, true));

    test('checkNow: lastCheckedAt updates even when call is deduped', step(async () => {
      // Behavior contract: the timestamp tracks "we considered checking at this moment,"
      // not "we successfully checked." A user click that hits the dedup guard still updates
      // the timestamp so UI surfaces show fresh "checked just now" feedback.
      const u = omega.autoUpdater;
      u._state = { ...u._state, code: 'checking', lastCheckedAt: 0 };
      const before = Date.now();
      await u.checkNow({ userInitiated: true });
      const after = Date.now();
      return { lastCheckedAt: u._state.lastCheckedAt, before, after };
    }), ({ lastCheckedAt, before, after }) => {
      assert.strictEqual(lastCheckedAt >= before, true);
      assert.strictEqual(lastCheckedAt <= after, true);
    });

    // Two-timer separation: feed-check (HTTP, expensive, hourly) and idle-eval
    // (in-process, cheap, every minute) MUST stay separate timers, or the feed-check
    // at idle-eval cadence hammers the GitHub release feed at 60× the necessary rate.

    test('feed-check tick: hits the library + runs 30-day gate (no idle eval)', step(async () => {
      const u = omega.autoUpdater;
      const origLib = u._library;
      const origGate = u._enforceMaxAgeGate;
      const origIdle = u._evaluateIdleInstall;
      const calls = [];
      u._library = stubLibrary(() => { calls.push('check'); });
      u._enforceMaxAgeGate    = () => { calls.push('gate'); return false; };
      u._evaluateIdleInstall  = () => { calls.push('idle'); };
      try {
        u._state = { ...u._state, code: 'idle' };
        await u._feedCheckTick();
        return calls;
      } finally {
        u._library = origLib;
        u._enforceMaxAgeGate = origGate;
        u._evaluateIdleInstall = origIdle;
      }
    }), (calls) => assert.deepStrictEqual(calls, ['check', 'gate']));

    test('idle-eval tick: only runs idle eval (no HTTP, no gate)', step(() => {
      const u = omega.autoUpdater;
      const origLib = u._library;
      const origGate = u._enforceMaxAgeGate;
      const origIdle = u._evaluateIdleInstall;
      const calls = [];
      u._library = stubLibrary(() => { calls.push('check'); });
      u._enforceMaxAgeGate    = () => { calls.push('gate'); return false; };
      u._evaluateIdleInstall  = () => { calls.push('idle'); };
      try {
        u._idleEvalTick();
        return calls;
      } finally {
        u._library = origLib;
        u._enforceMaxAgeGate = origGate;
        u._evaluateIdleInstall = origIdle;
      }
    }), (calls) => assert.deepStrictEqual(calls, ['idle']));

    test('feed-check default cadence is 1h (production), not 1m', step(() => {
      const u = omega.autoUpdater;
      // Sanity-guard: if someone re-merges the timers or drops the cadence to
      // 60s again, this test fails. Production builds must not hammer the feed.
      return { feedCheck: u._options.feedCheckIntervalMs, idleEval: u._options.idleEvalIntervalMs };
    }), ({ feedCheck, idleEval }) => {
      assert.strictEqual(feedCheck, 60 * 60 * 1000);
      assert.strictEqual(idleEval, 1 * 60 * 1000);
    });

    test('full update sequence: download → idle wait → auto-install fires', step(async () => {
      // Drive a real update through the dev simulator, then exercise the
      // post-download decision path with stubbed installNow.
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      const origIsSimulating = u._isSimulating;
      let installCalled = false;
      u.installNow = async () => { installCalled = true; return true; };
      try {
        await u.checkNow({ userInitiated: false });
        await waitFor(() => u.getStatus().code === 'downloaded', { timeout: 5000 });

        // Now at "downloaded". Force user-idle past threshold + take dev-mode out of the picture.
        u._lastActivityAt = Date.now() - (16 * 60 * 1000);
        u._isSimulating = () => false;
        // Run the same evaluation the periodic tick would.
        u._evaluateIdleInstall();
        return installCalled;
      } finally {
        u.installNow = origInstall;
        u._isSimulating = origIsSimulating;
        await restore();
      }
    }), (installCalled) => assert.strictEqual(installCalled, true));

    test('full update sequence: download → user-active → prompt fires (no install)', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      const origPrompt  = u._promptToInstall;
      const origIsSimulating = u._isSimulating;
      let installCalled = false;
      let promptedVersion = null;
      u.installNow = async () => { installCalled = true; return true; };
      u._promptToInstall = async (v) => { promptedVersion = v; };
      try {
        await u.checkNow({ userInitiated: false });
        await waitFor(() => u.getStatus().code === 'downloaded', { timeout: 5000 });

        u._lastActivityAt = Date.now();   // active
        u._isSimulating = () => false;
        u._evaluateIdleInstall();

        return { installCalled, promptedVersion, promptedForVersion: u._promptedForVersion };
      } finally {
        u.installNow = origInstall;
        u._promptToInstall = origPrompt;
        u._isSimulating = origIsSimulating;
        await restore();
      }
    }), ({ installCalled, promptedVersion, promptedForVersion }) => {
      assert.strictEqual(installCalled, false);
      assert.strictEqual(promptedVersion, '999.0.0');
      assert.strictEqual(promptedForVersion, '999.0.0');
    });

    // Real time: these drive a REAL update through the dev simulator AND let the actual
    // periodic tick fire. Under omega.isTesting() the tick runs every 500ms and the idle
    // threshold is 3s, so the sequence completes in seconds. installNow is stubbed so
    // nothing quits, and the dev-mode bail is lifted so the real decision path runs.

    test('real-time end-to-end: download fires, threshold elapses, install triggers via periodic tick', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
      const u = omega.autoUpdater;
      const origInstall   = u.installNow;
      const origIsSimulating = u._isSimulating;
      let installCalled = false;
      u.installNow  = async () => { installCalled = true; return true; };
      u._isSimulating  = () => false;   // pretend we're in production so the eval runs
      try {
        // Drive the dev simulator to "downloaded".
        await u.checkNow({ userInitiated: false });
        await waitFor(() => u.getStatus().code === 'downloaded', { timeout: 5000 });

        // Mark idle: _lastActivityAt was bumped by checkNow paths, push it back
        // past the testing threshold (3s + small margin).
        u._lastActivityAt = Date.now() - 4000;

        // Wait for the real periodic tick (500ms cadence in tests) to fire and
        // call our stubbed installNow. Bound at 3s to keep the test fast.
        await waitFor(() => installCalled, { timeout: 3000 });
        return installCalled;
      } finally {
        u.installNow  = origInstall;
        u._isSimulating  = origIsSimulating;
        await restore();
      }
    }), (installCalled) => assert.strictEqual(installCalled, true));

    test('real-time end-to-end: download fires while user-active → prompt fires, install does NOT', step(async () => {
      const restore = await reinit(omega, { OMEGA_DEV_UPDATE: 'available' });
      const u = omega.autoUpdater;
      const origInstall   = u.installNow;
      const origPrompt    = u._promptToInstall;
      const origIsSimulating = u._isSimulating;
      let installCalled = false;
      let promptedVersion = null;
      u.installNow  = async () => { installCalled = true; return true; };
      u._promptToInstall = async (v) => { promptedVersion = v; };
      u._isSimulating  = () => false;
      // Keep "the user" active throughout: the dev simulator takes ~2s to download, and the
      // activity timer must stay under the 3s threshold at all times.
      const keepActive = setInterval(() => u.markActive(), ACTIVITY_BUMP_MS);
      try {
        await u.checkNow({ userInitiated: false });
        await waitFor(() => u.getStatus().code === 'downloaded', { timeout: 5000 });

        // Bump once explicitly the moment download lands: guarantees fresh activity
        // when the next periodic tick (500ms) evaluates.
        u.markActive();

        // Wait for the prompt to fire. The first periodic tick after download lands
        // sees "active + state=downloaded" → calls _promptToInstall.
        await waitFor(() => promptedVersion !== null, { timeout: 2500 });

        return { promptedVersion, installCalled, promptedForVersion: u._promptedForVersion };
      } finally {
        clearInterval(keepActive);
        u.installNow  = origInstall;
        u._promptToInstall = origPrompt;
        u._isSimulating  = origIsSimulating;
        await restore();
      }
    }), ({ promptedVersion, installCalled, promptedForVersion }) => {
      assert.strictEqual(promptedVersion, '999.0.0');
      assert.strictEqual(installCalled, false);
      assert.strictEqual(promptedForVersion, '999.0.0');
    });

    // Mode helpers (the @omega.js/backend pattern: isDevelopment / isProduction / isTesting).

    test('omega.isTesting() returns true under OMEGA_ENVIRONMENT=testing (named by the test runner)', step(() => ({
      type: typeof omega.isTesting,
      testing: omega.isTesting(),
    })), ({ type, testing }) => {
      assert.strictEqual(type, 'function');
      assert.strictEqual(testing, true);
    });

    test('omega.isDevelopment() is false during tests (testing takes precedence)', step(() => ({
      // The test runs unpackaged, but the lane named testing, so this is a
      // TEST environment, not development. isDevelopment() is therefore false.
      type: typeof omega.isDevelopment,
      development: omega.isDevelopment(),
      testing: omega.isTesting(),
    })), ({ type, development, testing }) => {
      assert.strictEqual(type, 'function');
      assert.strictEqual(development, false);
      assert.strictEqual(testing, true);
    });

    test('omega environments are mutually exclusive (exactly one true)', step(() => ({
      flags: [omega.isDevelopment(), omega.isTesting(), omega.isProduction()],
      production: omega.isProduction(),
    })), ({ flags, production }) => {
      assert.strictEqual(flags.filter(Boolean).length, 1);
      assert.strictEqual(production, false);
    });

    test('auto-updater._idleThresholdMs() returns 3s in tests, 15min in prod', step(() => {
      const u = omega.autoUpdater;
      // Test mode currently active (omega.isTesting() === true).
      const testing = u._idleThresholdMs();

      // Stub omega.isTesting() to simulate prod and verify the threshold flips.
      const origIsTesting = omega.isTesting;
      omega.isTesting = () => false;
      try {
        return { testing, production: u._idleThresholdMs() };
      } finally { omega.isTesting = origIsTesting; }
    }), ({ testing, production }) => {
      assert.strictEqual(testing, 3000);
      assert.strictEqual(production, 15 * 60 * 1000);
    });

    // Misc internals.

    test('shutdown clears pending timers + interval + idle-install state', step(async () => {
      const restore = await reinit(omega, {});
      const u = omega.autoUpdater;
      try {
        u._pendingTimers.push(setTimeout(() => {}, NEVER_DUE_MS));
        u._promptedForVersion = '1.2.3';
        u.shutdown();
        return {
          feedCheck: u._feedCheckIntervalId,
          idleEval: u._idleEvalIntervalId,
          pendingTimers: u._pendingTimers.length,
          initialized: u._initialized,
          library: u._library,
          userInitiated: u._userInitiated,
          promptedForVersion: u._promptedForVersion,
          activityHooksWired: u._activityHooksWired,
        };
      } finally { await restore(); }
    }), (s) => {
      assert.strictEqual(s.feedCheck, null);
      assert.strictEqual(s.idleEval, null);
      assert.strictEqual(s.pendingTimers, 0);
      assert.strictEqual(s.initialized, false);
      assert.strictEqual(s.library, null);
      assert.strictEqual(s.userInitiated, false);
      assert.strictEqual(s.promptedForVersion, null);
      assert.strictEqual(s.activityHooksWired, false);
    });

    test('_menuItemFieldsForState produces correct label per state', step(() => {
      const u = omega.autoUpdater;
      const fieldsAt = (state) => {
        u._state = { ...u._state, ...state };
        const { label, enabled } = u._menuItemFieldsForState();
        return { label, enabled };
      };
      return {
        plain: ['idle', 'error', 'not-available', 'checking'].map((code) => fieldsAt({ code, version: null, percent: 0 })),
        // version-bearing states
        available: fieldsAt({ code: 'available', version: '2.0.0' }),
        downloaded: fieldsAt({ code: 'downloaded', version: '2.0.0' }),
        downloading: fieldsAt({ code: 'downloading', percent: 42 }),
      };
    }), ({ plain, available, downloaded, downloading }) => {
      const wanted = [
        ['Check for Updates...',    true],
        ['Check for Updates...',    true],
        ["You're up to date",       true],
        ['Checking for Updates...', false],
      ];
      wanted.forEach(([label, enabled], index) => {
        assert.strictEqual(plain[index].label, label);
        assert.strictEqual(plain[index].enabled, enabled);
      });
      assert.strictEqual(available.label, 'Downloading Update v2.0.0...');
      assert.strictEqual(available.enabled, false);
      assert.strictEqual(downloaded.label, 'Restart to Update v2.0.0');
      assert.strictEqual(downloaded.enabled, true);
      assert.strictEqual(downloading.label, 'Downloading Update (42%)');
      assert.strictEqual(downloading.enabled, false);
    });

    test('IPC: desktop:auto-updater:check-now invokes checkNow with userInitiated=true', step(async () => {
      const u = omega.autoUpdater;
      const origCheck = u.checkNow;
      let receivedOpts;
      u.checkNow = async (opts) => { receivedOpts = opts; return u.getStatus(); };
      try {
        await omega.ipc.invoke('desktop:auto-updater:check-now');
        return { received: receivedOpts !== undefined, userInitiated: receivedOpts && receivedOpts.userInitiated };
      } finally { u.checkNow = origCheck; }
    }), ({ received, userInitiated }) => {
      assert.strictEqual(received, true);
      assert.strictEqual(userInitiated, true);
    });

    test('IPC: desktop:auto-updater:install-now invokes installNow', step(async () => {
      const u = omega.autoUpdater;
      const origInstall = u.installNow;
      let installCalled = false;
      u.installNow = async () => { installCalled = true; return false; };
      try {
        await omega.ipc.invoke('desktop:auto-updater:install-now');
        return installCalled;
      } finally { u.installNow = origInstall; }
    }), (installCalled) => assert.strictEqual(installCalled, true));

    test('installNow: returns false when state is not "downloaded"', step(async () => {
      const u = omega.autoUpdater;
      u._state = { ...u._state, code: 'idle' };
      return u.installNow();
    }), (installed) => assert.strictEqual(installed, false));
  });
});
