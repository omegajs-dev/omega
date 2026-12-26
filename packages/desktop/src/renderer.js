// The renderer runtime: ONE ready-made `omega` instance per view, built on @omega.js/client.
// Consumer entry (per view): `import omega from '@omega.js/desktop/renderer'; omega.initialize()`.
// Reads window.OMEGA_BUILD_JSON.config (the dist/build.js the view's shell loads), boots the
// client it extends, then wires the desktop surfaces.
//
// Auth: main is the source of truth for the session and renderers reflect it; only the account
// crosses the other way. The bridge and its channels: docs/desktop/auth.md.

const { identityOf } = require('@omega.js/account/profile');
const { Omega: ClientOmega } = require('@omega.js/client');
const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');
const { mergeValue } = require('@omega.js/config/merge');
const { createShell } = require('./assets/js/core/app-shell.js');
const LoggerLite = require('./lib/logger-lite.js');
const { getVersion } = require('./utils/mode-helpers.js');
const { getWebsiteUrl } = require('./utils/url-helpers.js');

/**
 * The renderer runtime: @omega.js/client's base class (`auth`, `storage`,
 * `analytics`, `bindings`, ...) plus `desktop`, the preload's bridge to the main
 * process. This module exports ONE instance of it; a consumer never writes
 * `new`, and awaits `initialize()` or `ready`.
 */
class Omega extends ClientOmega {
  constructor() {
    // The preload exposes the bridge before any page script runs, so its absence
    // is a window built without @omega.js/desktop/preload: a programmer error
    if (typeof window === 'undefined' || !window.desktop) {
      throw new Error('@omega.js/desktop/renderer: window.desktop is missing, so this window did not load the @omega.js/desktop preload (src/preload.js).');
    }

    super();

    // Everything that crosses to the main process, under main's names: ipc,
    // storage (the APP store; `omega.storage` stays the client's page store),
    // theme, fontawesome, autoUpdater, analytics, context, usage, remoteConfig
    this.desktop = window.desktop;
    this.logger = new LoggerLite('renderer');
  }

  /**
   * Boot the client from the view's build snapshot plus `overrides`, then wire
   * the desktop surfaces: the auth bridge, theme controls, the app shell,
   * icons, tooltips and verts.
   * @param {object} [overrides] - runtime config merged over the build snapshot.
   * @returns {Promise<Omega>} the instance.
   */
  async initialize(overrides) {
    // Merge runtime overrides on top of build-time config, into a fresh object.
    // OMEGA_BUILD_JSON comes off the window: the view's shell loads the ONE
    // `dist/build.js` ahead of this bundle, which is also what makes it
    // readable from DevTools.
    const config = mergeValue(window.OMEGA_BUILD_JSON?.config || {}, overrides || {});

    // The RUNNING environment beats the baked one, exactly as it does in main. A page has no
    // `process`, so the preload hands the word over on the bridge, and a test lane booting a
    // production artifact gets main's answer here too.
    if (this.desktop.environment) {
      config.environment = this.desktop.environment;
    }

    this.logger.log('Initializing @omega.js/desktop (renderer)...');

    // A renderer NEVER sends analytics itself: the client forwards every event through this
    // bridge to main's one sender, and only THIS key can bridge it. 🚫 The GA Measurement
    // Protocol secret must NEVER go into this config: a second sender would split one
    // install into two GA clients.
    await super.initialize(Object.assign({}, config, {
      analyticsBridge: this.desktop.analytics,
    }));

    // Wire the auth bridge: listen for broadcasts, sync with main. Nobody waits for the sync:
    // both sides may still be restoring their session, which can take a slow network's time.
    this._wireAuthBridge();

    // Wire declarative theme controls ([data-omega-theme-set]).
    this._wireThemeControls();

    // The vendored app shell (@omega.js/web's core/js/core/app-shell.js), built
    // from this instance exactly as web builds it
    this.shell = createShell(this);

    // Auto-render FontAwesome icons (<i class="fa-solid fa-*">) and Bootstrap
    // tooltips ([data-bs-toggle="tooltip"]): presence-driven, live via
    // MutationObserver, zero consumer setup.
    this.enableFontAwesome();
    this._wireTooltips();

    // Auto-bind [data-omega-vert] elements to the client verts module
    // (house/company lane only, no AdSense in desktop surfaces).
    this._wireAds();

    this.logger.log('@omega.js/desktop (renderer) initialized.');

    return this;
  }

  // Declarative theme switching: a click on any element with
  // `data-omega-theme-set="system|light|dark"` calls main's theme setter. The `<html>`
  // attribute itself is the preload's. Delegated on document, so a control rendered after
  // initialize works too.
  _wireThemeControls() {
    if (typeof document === 'undefined') {
      return;
    }

    document.addEventListener('click', (event) => {
      const control = event.target.closest('[data-omega-theme-set]');
      if (!control) {
        return;
      }
      const source = control.getAttribute('data-omega-theme-set');
      this.desktop.theme.set(source).catch((e) => {
        this.logger.warn(`theme set '${source}' failed:`, e?.message);
      });
    });
  }

  // FontAwesome auto-render: every `<i class="fa-...">`, now or later, gets its SVG inline.
  // The DOM half is @omega.js/client's icon renderer; desktop only supplies the transport
  // (IPC to main's icon server). An unknown name leaves the element empty. Public, because a
  // surface that skips initialize() can still turn it on.
  enableFontAwesome() {
    if (typeof document === 'undefined') {
      return;
    }

    this.icons.start({
      resolve: (name, style) => this.desktop.fontawesome.get(name, style),
    }, document);
  }

  // Auto-initialize every `[data-bs-toggle="tooltip"]`, live through a MutationObserver: a
  // later element gets its tooltip, a title change updates it, a removed element's is
  // disposed (docs/desktop/tooltips.md). Only tooltips need this: Bootstrap makes them
  // opt-in, and its other components run off their own data-api.
  _wireTooltips() {
    if (typeof document === 'undefined') {
      return;
    }

    // Everything, including the require, is deferred until the document
    // exists: the Bootstrap bundle reads document.documentElement at import
    // time, which is null when this runs from a preload (the @omega.js/desktop test harness
    // does) before the DOM is built.
    const start = () => {
      let Tooltip;
      try {
        // Prebuilt UMD (Popper inlined): loads through the bundle task AND plain require().
        const bootstrap = require('./assets/js/bootstrap.bundle.js');
        Tooltip = bootstrap.Tooltip;
        window.bootstrap = Object.assign(window.bootstrap || {}, bootstrap);
      } catch (e) {
        this.logger.warn('bootstrap Tooltip unavailable: tooltips disabled.', e?.message);
        return;
      }

      this.bootstrap = window.bootstrap;

      const SELECTOR = '[data-bs-toggle="tooltip"]';

      const init = (el) => {
        Tooltip.getOrCreateInstance(el);
      };

      const scan = (root) => {
        if (root.matches?.(SELECTOR)) {
          init(root);
        }
        root.querySelectorAll?.(SELECTOR).forEach(init);
      };

      const dispose = (root) => {
        if (root.nodeType !== 1) {
          return;
        }
        const candidates = [root, ...(root.querySelectorAll?.(SELECTOR) || [])];
        for (const el of candidates) {
          Tooltip.getInstance(el)?.dispose();
        }
      };

      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === 'childList') {
            mutation.addedNodes.forEach((node) => {
              if (node.nodeType === 1) {
                scan(node);
              }
            });
            mutation.removedNodes.forEach(dispose);
            continue;
          }

          // Attribute change on a (potential) tooltip host.
          const el = mutation.target;
          const instance = Tooltip.getInstance(el);
          if (!el.matches(SELECTOR)) {
            instance?.dispose();
            continue;
          }
          if (!instance) {
            init(el);
            continue;
          }
          if (mutation.attributeName !== 'data-bs-toggle') {
            // data-bs-original-title must be read too: the Tooltip constructor
            // MOVES a plain `title` there. Without it this handler sees no title
            // and disposes, dispose RESTORES `title`, that re-inits, and the
            // endless loop freezes the page.
            const title = el.getAttribute('data-bs-title') || el.getAttribute('title') || el.getAttribute('data-bs-original-title');
            if (title) {
              instance.setContent({ '.tooltip-inner': title });
            } else {
              instance.dispose();
            }
          }
        }
      }).observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-bs-toggle', 'data-bs-title', 'title'],
      });

      scan(document.documentElement);
    };

    this.dom.whenParsed(start);
  }

  // Vert auto-bind: every `[data-omega-vert]`, now or later, goes to the client's verts
  // module, which owns the whole lifecycle (docs/desktop/verts.md). The type is PINNED to
  // 'house': AdSense policy wants a web context, so desktop never runs it, and mount()
  // merges these options OVER the element's attributes, so nothing unpins it.
  _wireAds() {
    if (this._adsWired || typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    this._adsWired = true;

    const SELECTOR = '[data-omega-vert]';

    const mount = (el) => {
      this.verts.mount(el, { type: 'house' });
      el.setAttribute('data-omega-vert-bound', 'house');
    };

    const scan = (root) => {
      if (root.matches?.(SELECTOR)) {
        mount(root);
      }
      root.querySelectorAll?.(SELECTOR).forEach(mount);
    };

    const start = () => {
      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === 1) {
              scan(node);
            }
          });
        }
      }).observe(document.documentElement, { childList: true, subtree: true });

      scan(document.documentElement);
    };

    this.dom.whenParsed(start);
  }

  // Bridge between this renderer's auth and main's lib/auth.js. It is wired when this returns;
  // the promise settles once the sync with main is done.
  _wireAuthBridge() {
    const { ipc } = this.desktop;

    // How often main has told this window to sign in or out: an answer that is older than
    // the last time says nothing (_syncWithMain)
    this._mainSpoke = 0;

    // The auth click triggers the extension's pages carry, both opening in the user's
    // browser. `omega-signout` is the client's: main signs out, and this window's own
    // sign-out arrives on the broadcast below.
    this.triggers.register('signin', () => this.signIn());
    this.triggers.register('account', () => ipc.invoke('desktop:auth:open-account'));

    // Warm the backend before the sync with main: its request ends in main's first backend
    // call, on a function that is cold at every launch. Fire-and-forget and unauthenticated,
    // because the backend answers a wakeup before it authenticates. No API base (a dev build
    // with no stack) is only a warning.
    try {
      this.request(WAKEUP_ROUTE, { wakeup: true });
    } catch (e) {
      this.logger.warn('wakeup ping failed (non-fatal):', e?.message);
    }

    // Listen for sign-in-with-token broadcasts (main signed in via deep link, or another renderer signed in).
    ipc.on('desktop:auth:sign-in-with-token', async ({ token }) => {
      if (!token) return;
      this._mainSpoke += 1;
      try {
        await this.auth.signInWithCustomToken(token);
        this.logger.log('signed in via broadcast token.');
      } catch (e) {
        this.logger.error('signInWithCustomToken (broadcast) failed:', e?.message);
      }
    });

    // Listen for sign-out broadcasts.
    ipc.on('desktop:auth:sign-out', async () => {
      this._mainSpoke += 1;
      try {
        await this.auth.signOut();
        this.logger.log('signed out via broadcast.');
      } catch (e) {
        this.logger.error('signOut (broadcast) failed:', e?.message);
      }
    });

    // Main tells every window when a sign-in begins to wait, and when it waits no more.
    ipc.on('desktop:auth:sign-in-waiting', ({ waiting }) => this.auth.setSignInWaiting(waiting));

    // Every change of the signed-in account is pushed to main, which follows no record itself:
    // this is how its `auth.user` hears of one. Main uid-guards the push.
    let last = null;

    const push = async (state) => {
      if (!state?.user.authenticated) return;
      const { user, denied } = state;
      try {
        await ipc.invoke('desktop:auth:account-resolved', {
          uid: user.uid,
          document: user.toJSON(),
          identity: identityOf(user),
          denied,
        });
      } catch (e) {
        this.logger.warn('account-resolved push failed (non-fatal):', e?.message);
      }
    };

    this.auth.listen((state) => {
      // Never one this window could not read: main keeps its own last one
      last = state.stale ? null : state;
      push(last);
    });

    // Re-push when MAIN's auth state changes: a renderer that resolved BEFORE main
    // signed in had its push uid-rejected (correctly: main was signed out). When
    // main comes up on the same user, offer the account again.
    ipc.on('desktop:auth:state-changed', (identity) => {
      if (identity && last?.user.uid === identity.uid) {
        push(last);
      }
    });

    return this._syncWithMain();
  }

  // Sync with main on load, once this window has restored its own session. If main has a
  // different state, it'll send back instructions.
  async _syncWithMain() {
    const { ipc } = this.desktop;

    try {
      const current = await this.auth.sessionUser();
      const spoke = this._mainSpoke;
      const result = await ipc.invoke('desktop:auth:sync-request', {
        contextUid: current ? current.uid : null,
      });

      // Not in a window about to be signed in: the line would show until it is
      this.auth.setSignInWaiting(result.signInWaiting && !result.customToken);

      // A sign-in or a sign-out that came while main was asked is newer than its answer
      if (!result.needsSync || this._mainSpoke !== spoke) return;

      if (result.signOut) {
        await this.auth.signOut();
        this.logger.log('synced: signed out (main was signed out).');
      } else if (result.customToken) {
        await this.auth.signInWithCustomToken(result.customToken);
        this.logger.log(`synced: signed in as ${result.user?.email || result.user?.uid}.`);
      }
    } catch (e) {
      this.logger.warn('auth sync failed (non-fatal):', e?.message);
    }
  }

  /**
   * Start a sign-in through main: the website opens in the person's browser, and main
   * and every renderer sign in once its answer comes back. The `.omega-signin` trigger
   * runs this.
   * @returns {Promise<string>} the address it opened; rejects when it could open none.
   */
  signIn() {
    return this.desktop.ipc.invoke('desktop:auth:sign-in');
  }

  /**
   * Sign out through main, so main and every renderer sign out together (the
   * desktop:auth:sign-out broadcast). The `.omega-signout` trigger runs this;
   * `omega.auth.signOut()` signs out this renderer alone.
   * @returns {Promise<{ success: true }>} rejects with the Firebase error when the sign-out fails.
   */
  signOut() {
    return this.desktop.ipc.invoke('desktop:auth:sign-out');
  }

  /**
   * Main's account, main's authoritative answer rather than this renderer's own Firebase
   * session. The paid plan of one that main could not read counts until its renewal date.
   * @returns {Promise<User>} the class of `omega.auth.user`, signed out when nobody is signed in.
   */
  async getMainUser() {
    const { document, identity, stale } = await this.desktop.ipc.invoke('desktop:auth:get-user');
    // The client's own class: a second import of it here would be another one
    const { constructor: User } = this.auth.user;

    return new User(document, identity, { stale });
  }

  // Desktop's own helpers beside the client's environment four and
  // getFunctionsUrl/getApiUrl: the same plain functions main and preload call
  getVersion() {
    return getVersion();
  }

  getWebsiteUrl(environment) {
    return getWebsiteUrl(this, environment);
  }
}

// The ONE instance, initialized by the view's entry
const omega = new Omega();

module.exports = omega;
module.exports.Omega = Omega;
