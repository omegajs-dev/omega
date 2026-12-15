// Usage tracking: opens + hours of use. The persisted shape and the steps:
// docs/desktop/usage.md.
//
// Only hoursTotal is stored here; opens, the install date and the last launch and quit
// times are app-state's. A session's hours are credited at the NEXT launch from those
// times, and a crashed session has no quit time, so hoursTotal is a lower bound.

const LoggerLite = require('./logger-lite.js');
const logger = new LoggerLite('usage');

const STORAGE_KEY = 'usage';
const HOUR_MS = 1000 * 60 * 60;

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
    const launched = omega.appState.getLastLaunchAt();
    const quit     = omega.appState.getLastQuitAt();

    let hoursTotal = previous.hoursTotal || 0;
    if (launched && quit && quit > launched) {
      hoursTotal += (quit - launched) / HOUR_MS;
    }

    const next = { hoursTotal };
    omega.storage.set(STORAGE_KEY, next);
    usage._snapshot = next;

    // IPC for renderer access to usage stats.
    omega.ipc.unhandle('desktop:usage:get');
    omega.ipc.handle('desktop:usage:get', () => usage.toJSON());

    logger.log(`usage initialized: opens=${usage.opens()} hoursTotal=${hoursTotal.toFixed(2)} installedAt=${usage.installedAt()}`);
  },

  // ─── Public API ─────────────────────────────────────────────────────────────

  // Total launches across the install lifetime.
  opens() {
    return usage._omega.appState.getLaunchCount();
  },

  // Cumulative hours-of-use across all clean-exit sessions. Crashed sessions
  // don't contribute (app-state has no quit time for them).
  hoursTotal() {
    return usage._snapshot?.hoursTotal || 0;
  },

  // Hours since this launch, computed live.
  hoursThisSession() {
    if (!usage._sessionStart) return 0;
    return (Date.now() - usage._sessionStart) / HOUR_MS;
  },

  installedAt() {
    const at = usage._omega.appState.getInstalledAt();
    return at ? at.toISOString() : null;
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
  },
};

module.exports = usage;
