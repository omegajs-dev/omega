/**
 * Context logging: every level in LOG_LEVELS becomes a ctx method. Console outside
 * production, the Firebase Cloud logger in production for levels console lacks.
 *
 * `debug` writes nothing unless `OMEGA_DEBUG` is set, so a fat payload (a full
 * UserRecord, a raw webhook body) belongs there; every other level always writes.
 * Every line opens with `[@omega.js/backend:<module>] <invocation id>`, the module being
 * the invocation's function name, then `uid=<id>` once the account it is about is known
 * (ctx.uid). The contract: docs/shared/logging.md.
 */
const { instanceEnv } = require('../libraries/env.js');

const LOG_LEVELS = {
  error: 'error',
  warn: 'warn',
  info: 'info',
  debug: 'debug',
  log: 'log',
  notice: 'NOTICE',
  critical: 'CRITICAL',
  emergency: 'EMERGENCY',
};

// The ONE identity tag. The module segment is the function name the ctx resolved
// at init (options.functionName || FUNCTION_TARGET || 'manager').
function identityTag(ctx) {
  return `[@omega.js/backend:${ctx.meta?.name || 'unnamed'}]`;
}

// The local time bracket that opens a line outside production, or '' in production,
// where Cloud Logging stamps the entry. The emulator wants it too: its `>` functions
// prefix carries no time.
function localTimestamp(ctx) {
  if (ctx.isProduction()) {
    return '';
  }

  const time = new Date().toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return `[${time}] `;
}

// The debug switch, read LIVE on every line off the instance's env: flipping
// OMEGA_DEBUG mid-run answers immediately.
function isDebugEnabled(ctx) {
  return !!instanceEnv(ctx.omega).OMEGA_DEBUG;
}

const methods = {
  _log() {
    const self = this;
    const logs = [...arguments];

    // Opt-in level: a debug line is dropped whole (console AND wonderful-log)
    // unless the switch is on. First thing, before any formatting work.
    if (logs[0] === 'debug' && !isDebugEnabled(self)) {
      return;
    }

    const who = self.uid ? ` uid=${self.uid}` : '';
    const prefix = self.logPrefix ? ` ${self.logPrefix}:` : ':';

    // Prepend the local time bracket (outside production only), the identity tag,
    // the invocation id, the account it is about, and the log prefix
    logs.unshift(`${localTimestamp(self)}${identityTag(self)} ${self.id}${who}${prefix}`);

    // Get the log level
    const level = logs[1];

    // Pass along arguments to console.log
    if (LOG_LEVELS[level]) {
      logs.splice(1, 1);

      // Determine how to log. Console for any non-production environment (development OR
      // testing); the Firebase Cloud logger only in production.
      if (level in console) {
        console[level].apply(console, logs);
      } else if (!self.isProduction()) {
        console.log.apply(console, logs);
      } else {
        // Production alone writes through it, a custom server's too, so it loads here
        require('firebase-functions/logger').write({
          severity: LOG_LEVELS[level].toUpperCase(),
          message: logs,
        });
      }

      // Write with wonderful-log (the logSavePath option)
      const fileLogger = self.omega.fileLogger;

      if (fileLogger && fileLogger[level]) {
        fileLogger[level](...logs);
      }
    } else {
      console.log.apply(console, logs);
    }
  },

  setLogPrefix(s) {
    const self = this;

    self.logPrefix = s;

    return self;
  },

  clearLogPrefix() {
    const self = this;

    self.logPrefix = '';

    return self;
  },

  getLogPrefix() {
    return this.logPrefix;
  },
};

// One method per level, defined ONCE at module load (the legacy constructor
// re-defined these on every instantiation)
Object.keys(LOG_LEVELS).forEach((level) => {
  methods[level] = function () {
    const self = this;
    const args = Array.prototype.slice.call(arguments);

    args.unshift(level);
    self._log.apply(self, args);
  };
});

module.exports = { methods, LOG_LEVELS };
