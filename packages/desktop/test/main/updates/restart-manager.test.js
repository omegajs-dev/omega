// Main-layer tests for lib/restart-manager: bail matrix, testing-root isolation,
// runtime.json parsing, and REAL register/deregister round-trips against a
// fixture HTTP server that IMPLEMENTS protocol v1 (it validates every incoming
// payload with the protocol SSOT validators: it is the protocol, not a mock).
//
// Test-mode guarantees exercised here: nothing fires on its own (bail 'testing',
// no timers, no quit hook), the root is isolated under the ` (Testing)`
// userData, and install/spawn paths never touch network or real OS state.

const fs = require('fs');
const http = require('http');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { heldQuit, calledOffQuit } = require('../../lib/_held-quit.js');
const protocol = require('../../../dist/lib/restart-manager/protocol.js');

// ─── Fixture: a real protocol-v1 server ───────────────────────────────────────

function startContractServer() {
  const state = {
    apps: new Map(),                 // id → payload
    counts: { register: 0, deregister: 0, health: 0 },
    silent: false,                   // a deregister is taken and never answered
    server: null,
    port: null,
  };

  state.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const json = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      let parsed = null;
      try { parsed = body ? JSON.parse(body) : null; } catch (_) { return json(400, { ok: false, error: 'bad json' }); }

      if (req.method === 'GET' && req.url === protocol.ENDPOINTS.health) {
        state.counts.health++;
        return json(200, { ok: true, version: '9.9.9', protocolVersion: protocol.PROTOCOL_VERSION, uptime: 1, apps: state.apps.size });
      }
      if (req.method === 'POST' && req.url === protocol.ENDPOINTS.register) {
        state.counts.register++;
        const check = protocol.validateRegisterPayload(parsed);
        if (!check.valid) return json(400, { ok: false, errors: check.errors });
        state.apps.set(parsed.id, parsed);       // idempotent upsert by id
        return json(200, { ok: true });
      }
      if (req.method === 'POST' && req.url === protocol.ENDPOINTS.deregister) {
        if (state.silent) return undefined;
        state.counts.deregister++;
        const check = protocol.validateDeregisterPayload(parsed);
        if (!check.valid) return json(400, { ok: false, errors: check.errors });
        state.apps.delete(parsed.id);
        return json(200, { ok: true });
      }
      return json(404, { ok: false, error: 'unknown route' });
    });
  });

  return new Promise((resolve) => {
    state.server.listen(0, '127.0.0.1', () => {
      state.port = state.server.address().port;
      resolve(state);
    });
  });
}

function writeRuntime(root, port, overrides) {
  fs.mkdirSync(root, { recursive: true });
  const runtime = {
    protocolVersion: protocol.PROTOCOL_VERSION,
    port,
    pid: process.pid,                // this test process: always alive
    version: '9.9.9',
    environment: 'testing',
    startedAt: new Date().toISOString(),
    ...overrides,
  };
  fs.writeFileSync(protocol.getRuntimePath(root), JSON.stringify(runtime));
  return runtime;
}

// Run `fn` with the lib started as a packaged app starts it on one `restartManager` value (undefined
// leaves the section out). Stood in for: the environment's word, since under testing it always
// bails. The root is a scratch folder and the first register never comes due.
async function asPackaged(omega, root, restartManager, fn) {
  const { config, isTesting, isProduction, restartManager: rm } = omega;
  const kept = config.restartManager;
  rm.shutdown();
  process.env.OMEGA_RM_ROOT = root;
  omega.isTesting = () => false;
  omega.isProduction = () => true;
  try {
    if (restartManager === undefined) delete config.restartManager;
    else config.restartManager = restartManager;
    rm.initialize(omega);
    // The register is scheduled once the app is ready, a turn after initialize returns.
    await require('electron').app.whenReady();
    return await fn(rm);
  } finally {
    rm.shutdown();
    delete process.env.OMEGA_RM_ROOT;
    omega.isTesting = isTesting;
    omega.isProduction = isProduction;
    config.restartManager = kept;
    rm.initialize(omega);
  }
}

// What a packaged app set going on one `restartManager` value.
const startPackaged = (omega, root, restartManager) => asPackaged(omega, root, restartManager, (rm) => {
  const { bailed, bailReason } = rm.getStatus();
  return { scheduled: rm._registerTimer !== null, quitWired: rm._quitWired, bailed, bailReason };
});

describe('restart-manager (main)', () => {
  inApp('main', ({ test, after, steps, waitFor, omega, scratchDir }) => {
    const step = steps();
    // The protocol-v1 server the round-trip cases share.
    let contract;

    after(async () => {
      if (contract) contract.server.close();
      omega.restartManager.shutdown();
      omega.restartManager.initialize(omega);
    });

    test('wired on omega with the full v2 API surface', step(() => {
      const rm = omega.restartManager;
      const names = ['register', 'unregister', 'ensureInstalled', 'ensureRunning', 'getStatus', 'shutdown'];
      return { wired: typeof rm, api: names.map((fn) => ({ fn, type: typeof rm[fn] })) };
    }), ({ wired, api }) => {
      assert.notStrictEqual(wired, 'undefined');
      for (const { type } of api) {
        assert.strictEqual(type, 'function');
      }
    });

    test('testing bail: bailed with reason, no timer, no quit hook', step(() => {
      const rm = omega.restartManager;
      const status = rm.getStatus();
      return { status, registerTimer: rm._registerTimer, quitWired: rm._quitWired };
    }), ({ status, registerTimer, quitWired }) => {
      assert.strictEqual(status.bailed, true);
      assert.strictEqual(status.bailReason, 'testing');
      assert.strictEqual(registerTimer, null);
      assert.strictEqual(quitWired, false);
    });

    test('testing-root isolation: _root lives under the (Testing) userData, never appData', step(() => {
      const { app } = require('electron');
      const rm = omega.restartManager;
      return {
        underUserData: rm._root.startsWith(app.getPath('userData')),
        root: rm._root,
        sharedRoot: protocol.resolveSharedRoot(app.getPath('appData'), { env: {} }),
      };
    }), ({ underUserData, root, sharedRoot }) => {
      assert.strictEqual(underUserData, true);
      assert.notStrictEqual(root, sharedRoot);
    });

    test('enabled=false bail (reason disabled, no timer)', step(() => {
      const rm = omega.restartManager;
      rm.shutdown();
      const orig = omega.config.restartManager;
      omega.config.restartManager = { enabled: false };
      try {
        rm.initialize(omega);
        // Testing bail fires first in the harness, so force-evaluate the
        // config path: _enabled captured false proves the knob was read.
        return { enabled: rm._enabled, registerTimer: rm._registerTimer };
      } finally {
        rm.shutdown();
        omega.config.restartManager = orig;
        rm.initialize(omega);
      }
    }), ({ enabled, registerTimer }) => {
      assert.strictEqual(enabled, false);
      assert.strictEqual(registerTimer, null);
    });

    test('restartManager: false turns it off in a packaged app: no register, no quit hook', () => startPackaged(omega, scratchDir(), false), (value) => {
      assert.deepStrictEqual(value, { scheduled: false, quitWired: false, bailed: true, bailReason: 'disabled' });
    });

    test('no restartManager section leaves it on in a packaged app: a register is scheduled', () => startPackaged(omega, scratchDir(), undefined), (value) => {
      assert.deepStrictEqual(value, { scheduled: true, quitWired: true, bailed: false, bailReason: null });
    });

    test('brand.id === "restart-manager" bail (RM does not manage itself)', step(() => {
      const rm = omega.restartManager;
      rm.shutdown();
      const origBrand = omega.config.brand;
      omega.config.brand = { ...origBrand, id: 'restart-manager' };
      try {
        rm.initialize(omega);
        return { registerTimer: rm._registerTimer, bailed: rm.getStatus().bailed };
      } finally {
        rm.shutdown();
        omega.config.brand = origBrand;
        rm.initialize(omega);
      }
    }), ({ registerTimer, bailed }) => {
      assert.strictEqual(registerTimer, null);
      assert.strictEqual(bailed, true);
    });

    test('non-production without OMEGA_RESTART_MANAGER_DEV: nothing scheduled', step(() => ({
      devFlag: process.env.OMEGA_RESTART_MANAGER_DEV,
      production: omega.isProduction(),
      registerTimer: omega.restartManager._registerTimer,
    })), ({ devFlag, production, registerTimer }) => {
      assert.notStrictEqual(devFlag, '1');
      assert.strictEqual(production, false);
      assert.strictEqual(registerTimer, null);
    });

    test('_readRuntime: valid file parses; wrong version / malformed / missing → null', step(() => {
      const rm = omega.restartManager;
      const runtimePath = protocol.getRuntimePath(rm._root);

      writeRuntime(rm._root, 4000);
      const good = rm._readRuntime();

      writeRuntime(rm._root, 4000, { protocolVersion: 99 });
      const wrongVersion = rm._readRuntime();

      fs.writeFileSync(runtimePath, '{not json');
      const malformed = rm._readRuntime();

      fs.unlinkSync(runtimePath);
      return { good, wrongVersion, malformed, missing: rm._readRuntime() };
    }), ({ good, wrongVersion, malformed, missing }) => {
      assert.notStrictEqual(good, null);
      assert.strictEqual(good.port, 4000);
      assert.strictEqual(wrongVersion, null);
      assert.strictEqual(malformed, null);
      assert.strictEqual(missing, null);
    });

    test('_pidAlive: own pid alive, absurd pid dead', step(() => {
      const rm = omega.restartManager;
      return { own: rm._pidAlive(process.pid), absurd: rm._pidAlive(999999) };
    }), ({ own, absurd }) => {
      assert.strictEqual(own, true);
      assert.strictEqual(absurd, false);
    });

    test('register round-trip: contract-valid payload lands, pid is ours, status flips', step(async () => {
      const rm = omega.restartManager;
      contract = await startContractServer();
      writeRuntime(rm._root, contract.port);

      const ok = await rm.register();

      const appId = omega.config.brand.id;
      const stored = contract.apps.get(appId);
      return {
        ok,
        stored,
        pid: process.pid,
        valid: protocol.validateRegisterPayload(stored).valid,
        status: rm.getStatus(),
        port: contract.port,
      };
    }), ({ ok, stored, pid, valid, status, port }) => {
      assert.strictEqual(ok, true);
      assert.notStrictEqual(stored, undefined);
      assert.strictEqual(stored.pid, pid);
      assert.strictEqual(valid, true);
      assert.strictEqual(status.registered, true);
      assert.strictEqual(status.running, true);
      assert.strictEqual(status.port, port);
    });

    test('heartbeat: idempotent upsert (1 app, request count climbs), timestamp advances', step(async () => {
      const rm = omega.restartManager;
      const before = contract.counts.register;

      await rm._heartbeatTick();
      await rm._heartbeatTick();

      return {
        before,
        after: contract.counts.register,
        apps: contract.apps.size,
        heartbeat: typeof rm._lastHeartbeatAt,
      };
    }), ({ before, after, apps, heartbeat }) => {
      assert.strictEqual(after, before + 2);
      assert.strictEqual(apps, 1);
      assert.strictEqual(heartbeat, 'number');
    });

    test('quit flush: the quit waits until the deregister has settled', step(async () => {
      const rm = omega.restartManager;
      const before = rm.getStatus().registered;
      // A cap that never comes, so nothing but the deregister can end the wait.
      await rm._quitFlush(new Promise(() => {}));
      return { before, after: rm.getStatus().registered };
    }), ({ before, after }) => {
      assert.strictEqual(before, true);
      assert.strictEqual(after, false);
    });

    test('quit flush: a deregister nobody answers is cut off at the cap, still unsettled', step(async () => {
      const rm = omega.restartManager;
      await rm.register();
      contract.silent = true;
      await rm._quitFlush();
      // The request's own limit is the longer one, and once it settles the app reads unregistered.
      const registered = rm.getStatus().registered;

      contract.silent = false;
      contract.server.closeAllConnections();
      await waitFor(() => !rm.getStatus().registered, { timeout: Infinity });
      return registered;
    }), (registered) => assert.strictEqual(registered, true));

    test('deregister round-trip: fixture saw { id, pid }', step(async () => {
      const rm = omega.restartManager;
      await rm.register();
      const registeredApps = contract.apps.size;

      const ok = await rm.unregister();
      return { registeredApps, ok, apps: contract.apps.size, deregisters: contract.counts.deregister };
    }), ({ registeredApps, ok, apps, deregisters }) => {
      assert.strictEqual(registeredApps, 1);
      assert.strictEqual(ok, true);
      assert.strictEqual(apps, 0);
      assert.ok(deregisters > 0);
    });

    test('dead server: register resolves false, lastError set, no spawn in testing', step(async () => {
      const rm = omega.restartManager;
      // Grab a port that WAS listening and now is not.
      const throwaway = await startContractServer();
      const deadPort = throwaway.port;
      await new Promise((resolve) => throwaway.server.close(resolve));

      writeRuntime(rm._root, deadPort);
      const ok = await rm.register();
      return { ok, lastError: typeof rm.getStatus().lastError };
    }), ({ ok, lastError }) => {
      assert.strictEqual(ok, false);
      assert.strictEqual(lastError, 'string');
    });

    test('smart existence: installed app on disk short-circuits before any network', step(async () => {
      const rm = omega.restartManager;
      const appPath = protocol.getInstalledAppPath(rm._root, process.platform);
      fs.mkdirSync(appPath, { recursive: true });
      try {
        const ok = await rm.ensureInstalled();
        return { ok, installed: rm.getStatus().installed };
      } finally {
        fs.rmSync(protocol.getAppDir(rm._root), { recursive: true, force: true });
      }
    }), ({ ok, installed }) => {
      assert.strictEqual(ok, true); // no feed fetch, no download: file exists
      assert.strictEqual(installed, true);
    });

    // An options skip never runs its step, so it stops none of the steps after it.
    const extendedSkip = process.env.TEST_EXTENDED_MODE ? 'extended mode allows the real download' : false;
    test('not installed in testing: ensureInstalled refuses network and returns false', { skip: extendedSkip }, step(async () => {
      return omega.restartManager.ensureInstalled();
    }), (value) => assert.strictEqual(value, false));

    test('extended: real feed fetch + artifact pick from the published releases', step(async (t) => {
      if (!process.env.TEST_EXTENDED_MODE) return t.skip('requires TEST_EXTENDED_MODE (live GitHub)');
      const install = require('../../../dist/lib/restart-manager/install.js');
      const rm = omega.restartManager;
      try {
        const feed = await install.fetchFeed(rm._feed, process.platform);
        const artifact = install.pickArtifact(feed, process.platform, process.arch);
        return { version: typeof feed.version, artifactLength: artifact.length };
      } catch (e) {
        if (`${e.message}`.includes('404')) return t.skip('restart-manager releases not published yet');
        throw e;
      }
    }), ({ version, artifactLength }) => {
      assert.strictEqual(version, 'string');
      assert.ok(artifactLength > 0);
    });
  });

  // An app of its own: each case quits it for real, up to its last step (test/lib/_held-quit.js).
  inApp('main', ({ test, waitFor, omega, scratchDir }) => {
    /** Run `fn` with the lib on, as a packaged app has it, beside a restart-manager of the case's own. */
    const besideServer = (fn) => asPackaged(omega, scratchDir(), undefined, async (rm) => {
      const contract = await startContractServer();
      writeRuntime(rm._root, contract.port);
      try {
        return await fn(rm, contract);
      } finally {
        contract.server.close();
        contract.server.closeAllConnections();
      }
    });

    test('a quit asks each window first, and one that is called off leaves the app registered, so a later crash is still seen', () => besideServer(async (rm, contract) => {
      await rm.register();
      return calledOffQuit(omega, () => omega.quit(), waitFor, async (ends) => {
        // A forced quit asks no window about what was typed in it
        const isForced = omega._allowQuit;
        // One more round trip, by which a sign-off already on its way has arrived
        await rm._probeRunning();
        return { isForced, ends, registered: rm.getStatus().registered, apps: contract.apps.size };
      });
    }), (value) => assert.deepStrictEqual(value, { isForced: false, ends: [], registered: true, apps: 1 }));

    test('a quit that goes on has signed the app off, once, before it is gone', () => besideServer(async (rm, contract) => {
      await rm.register();
      return heldQuit(omega, () => omega.quit(), async (ends) => {
        await waitFor(() => ends.some(({ isHeld }) => !isHeld));
        return ends.at(-1);
      }, () => ({ apps: contract.apps.size, signOffs: contract.counts.deregister }));
    }), (last) => assert.deepStrictEqual(last, { isHeld: false, apps: 0, signOffs: 1 }));

    // The quit it makes comes to its last step twice: the first is held for the sign-off
    for (const [road, relaunch] of Object.entries({
      'omega.relaunch()': () => omega.relaunch(),
      'the menu\'s Relaunch': () => omega.menu.find('main/relaunch').click(),
    })) {
      test(`${road} of a registered app starts it again once`, () => besideServer(async (rm, contract) => {
        await rm.register();
        return heldQuit(omega, relaunch, async (ends, starts) => {
          await waitFor(() => ends.some(({ isHeld }) => !isHeld));
          return { ends, starts: starts.length, apps: contract.apps.size };
        });
      }), (value) => assert.deepStrictEqual(value, { ends: [{ isHeld: true }, { isHeld: false }], starts: 1, apps: 0 }));
    }

    test('a quit of an app that never registered is not held', () => besideServer(() => heldQuit(omega, () => omega.quit(), async (ends) => {
      await waitFor(() => ends.length > 0);
      return ends;
    })), (ends) => assert.deepStrictEqual(ends, [{ isHeld: false }]));

    test('the quit of an update\'s install is never held', () => besideServer(async (rm) => {
      await rm.register();
      const { app } = require('electron');
      const { _state, _library } = omega.autoUpdater;
      // The install itself would replace this app: only the quit it makes is left of it
      Object.assign(omega.autoUpdater, { _state: { code: 'downloaded', version: '9.9.9' }, _library: { quitAndInstall: () => app.quit() } });
      try {
        return await heldQuit(omega, () => omega.autoUpdater.installNow(), async (ends) => {
          await waitFor(() => ends.length > 0);
          return ends;
        });
      } finally {
        Object.assign(omega.autoUpdater, { _state, _library });
      }
    }), (ends) => assert.deepStrictEqual(ends, [{ isHeld: false }]));
  });
});
