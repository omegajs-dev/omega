// Usage tracking: opens + hours of use. The persisted shape and the steps:
// docs/desktop/usage.md.
//
// A session's hours are credited at the NEXT launch, from lastQuitAt. A null lastQuitAt
// means the last session crashed, so nothing is credited: hoursTotal is a lower bound.
// opens and installedAt are counted here on their own, apart from app-state's.

const LoggerLite = require('./logger-lite.js');
const logger = new LoggerLite('usage');

const STORAGE_KEY = 'usage';

const usage = {
  _initialized: false,
  _omega:       null,
  _sessionStart: null,
  _snapshot:    null,

  initialize(omega) {
    if (usage._initialized) return;
    usage._initialized = true;
    usage._omega = omega;
    usage._sessionStart = Date.now();

    const previous = omega.storage.get(STORAGE_KEY) || {};
    const now = new Date();

    // Step 2: credit prior session if it ended cleanly.
    let hoursTotal = previous.hoursTotal || 0;
    if (previous.lastLaunchAt && previous.lastQuitAt) {
      const launched = new Date(previous.lastLaunchAt).getTime();
      const quit     = new Date(previous.lastQuitAt).getTime();
      if (Number.isFinite(launched) && Number.isFinite(quit) && quit > launched) {
        hoursTotal += (quit - launched) / (1000 * 60 * 60);
      }
    }

    // Step 3: bump opens, refresh launch time, clear quit time.
    const next = {
      opens:        (previous.opens || 0) + 1,
      hoursTotal,
      installedAt:  previous.installedAt || now.toISOString(),
      lastLaunchAt: now.toISOString(),
      lastQuitAt:   null,                                 // cleared; will be set on quit
    };

    omega.storage.set(STORAGE_KEY, next);
    usage._snapshot = next;

    // Wire the quit handler — single registration, idempotent if re-init runs.
    usage._wireQuitHandler();

    // IPC for renderer access to usage stats.
    omega.ipc.unhandle('desktop:usage:get');
    omega.ipc.handle('desktop:usage:get', () => usage.toJSON());

    logger.log(`usage initialized — opens=${next.opens} hoursTotal=${next.hoursTotal.toFixed(2)} installedAt=${next.installedAt}`);
  },

  _wireQuitHandler() {
    if (usage._quitHandlerWired) return;
    usage._quitHandlerWired = true;
    const { app } = require('electron');
    app.on('before-quit', () => {
      const cur = usage._omega.storage.get(STORAGE_KEY) || usage._snapshot || {};
      cur.lastQuitAt = new Date().toISOString();
      usage._omega.storage.set(STORAGE_KEY, cur);
    });
  },

  // ─── Public API ─────────────────────────────────────────────────────────────

  // Total launches across the install lifetime.
  opens() {
    return usage._snapshot?.opens || 0;
  },

  // Cumulative hours-of-use across all clean-exit sessions. Crashed sessions
  // don't contribute (lastQuitAt was never written → no diff to accumulate).
  hoursTotal() {
    return usage._snapshot?.hoursTotal || 0;
  },

  // Hours since this launch. Live computation — never stale.
  hoursThisSession() {
    if (!usage._sessionStart) return 0;
    return (Date.now() - usage._sessionStart) / (1000 * 60 * 60);
  },

  installedAt() {
    return usage._snapshot?.installedAt || null;
  },

  // Plain-JSON snapshot for IPC / analytics user-properties.
  toJSON() {
    return {
      opens:            usage.opens(),
      hoursTotal:       usage.hoursTotal(),
      hoursThisSession: usage.hoursThisSession(),
      installedAt:      usage.installedAt(),
    };
  },

  // Test teardown.
  shutdown() {
    usage._initialized = false;
    usage._omega       = null;
    usage._sessionStart = null;
    usage._snapshot    = null;
    // Note: we don't unwire `app.on('before-quit')` — Electron has no listener
    // remover for app events that's worth the complexity. The handler is
    // idempotent-guarded so re-init won't double-register.
  },
};

module.exports = usage;
