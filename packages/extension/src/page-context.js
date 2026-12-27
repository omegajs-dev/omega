// The page contexts' runtime: popup, options, sidepanel and page are ONE class,
// told apart by the context name. It extends @omega.js/client's base class, so a
// page carries the client's modules (`auth`, `storage`, `analytics`,
// `bindings`, ...) as properties, plus the extension's context members.

// Libraries
import { Omega as ClientOmega } from '@omega.js/client';
import { contextMembers } from './omega.js';
import { getVersion } from './utils/mode-helpers.js';
import { getWebsiteUrl } from './utils/url-helpers.js';
import { syncWithBackground, setupAccountListener, setupAuthBroadcastListener, setupSignOutListener, setupAuthEventListeners } from './lib/auth-helpers.js';
import { wireAds } from './lib/verts.js';
import { trackAppLaunch } from './lib/analytics.js';

// The theme module (its import exposes Bootstrap to window.bootstrap; the page
// boot calls its default export with this instance)
import theme from '__theme__/_theme.js';

// Icon auto-render (fa-* markup, static or JS-set): the shared client watcher
import './lib/icons.js';

/* @dev-only:start */
import { createDevPalette } from '__main_assets__/js/core/dev-palette-core.js';
/* @dev-only:end */

/**
 * One page context's runtime: the @omega.js/client base class, the extension's
 * context members, and the sign-in and sign-out that background runs.
 */
class Omega extends ClientOmega {
  /**
   * @param {string} name - the context: popup, options, sidepanel or page.
   */
  constructor(name) {
    super();

    Object.assign(this, contextMembers(name));

    // The extension's version, from the manifest
    this.version = getVersion();
  }

  /**
   * Boot the client from the page's build snapshot, then the theme module,
   * then the extension's page boot: the launch event, the auth listeners and
   * triggers, the vert binding, and the auth sync with background.
   * @returns {Promise<Omega>} the instance, the sync still running: a page that needs the
   *   person listens (`omega.auth.listen()`).
   */
  async initialize() {
    await super.initialize(window.OMEGA_BUILD_JSON?.config);

    // The theme module boots with this instance, like every other module
    await theme({ omega: this, options: {} });

    // This surface opened: the extension's own launch event, for
    // the launch contexts only (lib/analytics.js says which).
    // login/logout ride the shared client's auth wiring.
    trackAppLaunch(this);

    // Set up broadcast listener for sign-in/sign-out from background
    setupAuthBroadcastListener(this);

    // Set up account listener to tell background when the account changes
    setupAccountListener(this);

    // Set up sign-out listener to notify background when user signs out
    setupSignOutListener(this);

    // Set up the extension's own auth trigger (the account button)
    setupAuthEventListeners(this);

    // Auto-bind [data-omega-vert] elements (house/company lane only, lib/verts.js)
    wireAds(this);

    /* @dev-only:start */
    // The DEV tab, in a development run alone. A popup is narrow: the open panel fills it.
    if (this.isDevelopment()) {
      createDevPalette(this, {
        styles: '@media (max-width: 30rem) { .omega-devbar { box-sizing: border-box; width: 100vw; } }',
      });
    }
    /* @dev-only:end */

    // Sync auth with background.js, once the listeners above hear what happens meanwhile.
    // Nobody waits for it: with no connection the page's own account takes ten seconds to land.
    syncWithBackground(this);

    // Never the instance: it holds the signed-in account
    this.logger.log('Initialized!');

    return this;
  }

  // `omega.auth.signIn()`, through background: the website opens in a new tab, and background
  // and every open page sign in once its answer comes back. Resolves the address it opened.
  async _signIn() {
    const answer = await this.messenger.send({ destination: 'background', command: 'omega:signIn' });

    if (!answer?.url) {
      throw new Error(answer?.error || 'background did not answer omega:signIn');
    }

    return answer.url;
  }

  // `omega.auth.signOut()`, through background: background signs out, and has every open page
  // end its own session a moment later (its `omega:signOut` broadcast). Rejects when it could not.
  async _signOut() {
    const answer = await this.messenger.send({ destination: 'background', command: 'omega:signOut' });

    if (!answer?.success) {
      throw new Error(answer?.error || 'background did not answer omega:signOut');
    }
  }

  // The extension's own beside the client's environment four, getFunctionsUrl and getApiUrl:
  // the same plain function the other contexts call
  getWebsiteUrl(environment, options) {
    return getWebsiteUrl(this, environment, options);
  }
}

export default Omega;
export { Omega };
