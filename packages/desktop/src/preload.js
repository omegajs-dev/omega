// The preload runtime: ONE ready-made `omega` instance.
// Consumer entry: `const omega = require('@omega.js/desktop/preload'); omega.initialize()`.
// Wires contextBridge so renderer code can call `window.desktop.ipc.invoke(...)` without nodeIntegration.

const LoggerLite = require('./lib/logger-lite.js');
const { ENVIRONMENT_VAR } = require('@omega.js/config/environment');
const { whenParsed } = require('@omega.js/client/modules/dom.js');
const environment = require('./lib/_environment-mixin.js');
const { titleBarFrom } = require('./lib/_title-bar.js');

/**
 * The preload runtime: exposes `window.desktop` to the page. This module
 * exports ONE instance of it; a consumer never writes `new`, and awaits
 * `initialize()` or `ready`.
 */
class Omega {
  constructor() {
    this.logger = new LoggerLite('preload');

    // Settled by initialize() with the instance: a module that did not call
    // initialize() can still await it
    this._readyResolve = null;
    this.ready = new Promise((resolve) => {
      this._readyResolve = resolve;
    });
  }

  /**
   * Expose `window.desktop`, wire the activity pings, the theme applier and
   * the title bar stamp, and settle `ready`. Async even though there's nothing to await: the API
   * stays uniform with main + renderer, so `omega.initialize().then(...)`
   * reads the same in every entry.
   * @returns {Promise<Omega>} the instance.
   */
  async initialize() {
    this._expose();

    this._readyResolve(this);

    return this;
  }

  _expose() {
    const { contextBridge, ipcRenderer } = require('electron');

    // A preload loaded outside a BrowserWindow (the build-layer tests) has no bridge to expose on
    if (!contextBridge || !ipcRenderer) {
      this.logger.warn('contextBridge / ipcRenderer not available: preload running in test mode.');
      return;
    }

    // Expose a stable, namespaced surface to the renderer.
    // Real impl in pass 2 will type the channel list and proxy storage through here.
    contextBridge.exposeInMainWorld('desktop', {
      // The RUNNING environment, for a page, which has no `process` and knows only the
      // word the BUILD was for. The two differ when a test lane boots a production
      // artifact; the renderer bootstrap puts this one over the baked one.
      environment: process.env[ENVIRONMENT_VAR] || null,
      ipc: {
        invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
        // Returns an unsubscribe fn (docs/desktop/ipc.md contract, same shape as the
        // sibling onChange subscriptions below).
        on: (channel, handler) => {
          const wrapped = (_, payload) => handler(payload);
          ipcRenderer.on(channel, wrapped);
          return () => ipcRenderer.removeListener(channel, wrapped);
        },
        send: (channel, payload) => ipcRenderer.send(channel, payload),
      },
      storage: {
        get:    (key, def) => ipcRenderer.invoke('desktop:storage:get',    { key, def }),
        set:    (key, val) => ipcRenderer.invoke('desktop:storage:set',    { key, val }),
        delete: (key)      => ipcRenderer.invoke('desktop:storage:delete', { key }),
        has:    (key)      => ipcRenderer.invoke('desktop:storage:has',    { key }),
        clear:  ()         => ipcRenderer.invoke('desktop:storage:clear'),
        // Subscribe to changes broadcast from main. Returns an unsubscribe fn.
        // Pass '*' as key to receive all changes.
        onChange: (key, handler) => {
          const wrapped = (_, payload) => {
            if (key === '*' || payload?.key === key) {
              handler(payload);
            }
          };
          ipcRenderer.on('desktop:storage:change', wrapped);
          return () => ipcRenderer.removeListener('desktop:storage:change', wrapped);
        },
      },
      // Theme: get/set proxy to main (lib/theme.js). onChange is MATCHMEDIA-powered, never
      // an IPC broadcast, which cannot reach an embedded WebContentsView. Returns an
      // unsubscribe fn.
      theme: {
        get: ()       => ipcRenderer.invoke('desktop:theme:get'),
        set: (source) => ipcRenderer.invoke('desktop:theme:set', { source }),
        onChange: (handler) => {
          const media = window.matchMedia('(prefers-color-scheme: dark)');
          const wrapped = (e) => handler({ resolved: e.matches ? 'dark' : 'light' });
          media.addEventListener('change', wrapped);
          return () => media.removeEventListener('change', wrapped);
        },
      },
      // FontAwesome: resolve a bundled icon to its inline-SVG string (or null).
      // Renderer code rarely needs this directly: @omega.js/desktop's renderer bootstrap
      // auto-renders `<i class="fa-solid fa-*">` elements (see src/renderer.js).
      fontawesome: {
        get: (name, style) => ipcRenderer.invoke('desktop:fontawesome:get', { name, style }).then((r) => r?.svg ?? null),
      },
      // Renderer logger: the DevTools console AND, through main, the one runtime.log every
      // process writes. Each entry is scoped 'renderer', so it can be grepped for.
      logger: makeForwardingLogger('renderer', ipcRenderer),
      autoUpdater: {
        getStatus:  ()  => ipcRenderer.invoke('desktop:auto-updater:status'),
        checkNow:   ()  => ipcRenderer.invoke('desktop:auto-updater:check-now'),
        installNow: ()  => ipcRenderer.invoke('desktop:auto-updater:install-now'),
        // Subscribe to status broadcasts. Returns an unsubscribe fn.
        onStatus: (handler) => {
          const wrapped = (_, payload) => handler(payload);
          ipcRenderer.on('desktop:auto-updater:status', wrapped);
          return () => ipcRenderer.removeListener('desktop:auto-updater:status', wrapped);
        },
      },
      // GA4 analytics: fire-and-forget event sender. Same shape as on main, just
      // routes through IPC so renderer code is identical.
      analytics: {
        event:             (name, params)  => ipcRenderer.send('desktop:analytics:event', { name, params }),
        pageview:          (path)          => ipcRenderer.send('desktop:analytics:event', { name: 'page_view',   params: path ? { page_path: path } : {} }),
        screenview:        (screenName)    => ipcRenderer.send('desktop:analytics:event', { name: 'screen_view', params: screenName ? { screen_name: screenName } : {} }),
        setUserProperties: (props)         => ipcRenderer.send('desktop:analytics:set-user-properties', props),
        getStatus:         ()              => ipcRenderer.invoke('desktop:analytics:status'),
      },
      // Runtime context (geolocation / client / session / app). Read once at
      // renderer init or whenever fresh values are needed.
      context: {
        get: () => ipcRenderer.invoke('desktop:context:get'),
      },
      // Usage stats (opens / hoursTotal / hoursThisSession).
      usage: {
        get: () => ipcRenderer.invoke('desktop:usage:get'),
      },
      // Hot config: same get/refreshNow surface as main, plus an onUpdate
      // subscription that fires whenever main re-fetches successfully.
      remoteConfig: {
        get:        (path) => ipcRenderer.invoke('desktop:remote-config:get', path),
        refreshNow: ()     => ipcRenderer.invoke('desktop:remote-config:refresh-now'),
        onUpdate: (handler) => {
          const wrapped = (_, payload) => handler(payload);
          ipcRenderer.on('desktop:remote-config:update', wrapped);
          return () => ipcRenderer.removeListener('desktop:remote-config:update', wrapped);
        },
      },
    });

    // Auto-updater activity tracking: user input pings main (once per 5s at most), so a
    // downloaded update installs only when the user is idle. The listeners attach in the
    // `capture` phase on `window`, so renderer code can't suppress them by stopPropagation.
    // A preload with no bridge returned above, so `window` and `document` are always here.
    let lastPing = 0;
    const ACTIVITY_DEBOUNCE_MS = 5000;
    const ping = () => {
      const now = Date.now();
      if (now - lastPing < ACTIVITY_DEBOUNCE_MS) return;
      lastPing = now;
      ipcRenderer.send('desktop:auto-updater:activity');
    };
    const events = ['mousedown', 'keydown', 'wheel', 'touchstart', 'focus'];
    for (const ev of events) {
      // `passive: true` so we never accidentally block scrolling; `capture: true` so we
      // see the event before any renderer-side handler can stopPropagation it.
      window.addEventListener(ev, ping, { passive: true, capture: true });
    }

    // Theme applier: keeps `<html data-bs-theme>` on the RESOLVED appearance, live and with
    // no IPC (main flips nativeTheme.themeSource, matchMedia fires here). Only a page that
    // already carries the attribute is managed: an external site in a consumer's web view
    // gets this same preload and must never be touched.
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const root = document.documentElement;
      if (!root || !root.hasAttribute('data-bs-theme')) {
        return;
      }
      root.setAttribute('data-bs-theme', media.matches ? 'dark' : 'light');
    };

    // The stamped attribute only exists once the HTML has parsed.
    whenParsed(apply);
    media.addEventListener('change', apply);

    // Title bar mode: `<html data-title-bar>` from the switch the window manager hands its
    // windows, so a native window's page hides the omega strip. A page with no switch
    // (a consumer's own WebContentsView, a raw BrowserWindow) is left alone.
    const titleBar = titleBarFrom(process.argv);
    if (titleBar) {
      whenParsed(() => document.documentElement.setAttribute('data-title-bar', titleBar));
    }

    this.logger.log('@omega.js/desktop (preload) initialized.');
  }
}

// Build the console+forward logger exposed to the renderer: each call goes to DevTools and
// over 'desktop:log:forward' to main, which writes runtime.log. Args are serialized first,
// because IPC takes only structured-cloneable values: an Error becomes an object with a
// __error flag.
function makeForwardingLogger(scope, ipcRenderer) {
  const FORWARD_CHANNEL = 'desktop:log:forward';
  // Mirror the same keyset as LoggerLite for parity (log/info/warn/error/debug).
  // Renderer code typically only uses log/warn/error so the others are forward-compat.
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const out = {};
  for (const m of methods) {
    const fileLevel = m === 'log' ? 'info' : m;
    out[m] = function () {
      // Console first.
      const args = [`[@omega.js/desktop:${scope}]`, ...Array.from(arguments)];
      const fn = console[m] || console.log;
      try { fn.apply(console, args); } catch (e) { /* ignore */ }
      // Forward to main.
      try {
        ipcRenderer.send(FORWARD_CHANNEL, {
          name: scope,
          level: fileLevel,
          args: serializeForIpc(arguments),
        });
      } catch (e) {
        // Quietly drop — renderer console call above is the fallback.
      }
    };
  }
  return out;
}

// Pre-serialize log args so IPC's structured clone doesn't choke on Errors / circulars.
function serializeForIpc(args) {
  return Array.from(args).map((a) => {
    if (a instanceof Error) return { __error: true, name: a.name, message: a.message, stack: a.stack };
    if (a === undefined)    return { __undefined: true };
    if (a === null)         return null;
    if (typeof a === 'function') return `[Function: ${a.name || 'anonymous'}]`;
    try {
      return JSON.parse(JSON.stringify(a));
    } catch (e) {
      return String(a);
    }
  });
}

// The environment and URL helpers: the same mixin main's instance carries
Object.assign(Omega.prototype, environment);

// The ONE instance, initialized by the consumer's src/preload.js
const omega = new Omega();

module.exports = omega;
module.exports.Omega = Omega;
