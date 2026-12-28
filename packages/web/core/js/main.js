// Static imports for core modules (bundled together for efficiency)
import analyticsLoaderModule from '__main_assets__/js/core/analytics-loader.js';
import authModule from '__main_assets__/js/core/auth.js';
import lazyLoadingModule from '__main_assets__/js/core/lazy-loading.js';
import queryStringsModule from '__main_assets__/js/core/query-strings.js';
import serviceWorkerModule from '__main_assets__/js/core/service-worker.js';
import languageSwitcherModule from '__main_assets__/js/core/language-switcher.js';
import topbarSearchModule from '__main_assets__/js/core/topbar-search.js';
import completeModule from '__main_assets__/js/core/complete.js';
import { setupPasswordToggle } from '__main_assets__/js/libs/auth/password-toggle.js';
import { setupAlertDismiss } from '__main_assets__/js/libs/alert-dismiss.js';
import { setupCopy } from '__main_assets__/js/libs/omega-copy.js';
import { configureAnalytics } from '__main_assets__/js/libs/analytics.js';
import { onUnlessOff } from '@omega.js/client/modules/switches.js';

/**
 * A `when` for a config-gated module: loads when the rule says its section is on,
 * and logs the truthful reason when it is not.
 * @param {string} configKey - the client config section that switches the module
 * @param {function(object): boolean} [on] - a rule over the client config; left
 *   out, the section is off until its `enabled` is set
 * @returns {function({ omega: object }, string): boolean}
 */
function configured(configKey, on = (config) => !!config[configKey]?.enabled) {
  return ({ omega }, name) => {
    const enabled = on(omega.config);

    if (!enabled) {
      // Truthful either way: an absent section and a section that says it is off
      // (`false`, or `enabled: false`) are different answers, so they get different words.
      const why = omega.config[configKey] == null ? `${configKey} is not configured` : `${configKey} is disabled`;
      console.log(`Skipping ${name} (${why})`);
    }

    return enabled;
  };
}

/**
 * The site-wide wiring, in order. Each entry is `{ name, load, when }`: `when`
 * (optional) decides whether it runs, and `load({ omega, options })` runs it.
 * A load that returns a promise (a dynamic import: static paths only, so
 * esbuild resolves and splits each one) does not hold up the next entry; the
 * last entry, complete, runs once every one of them has settled.
 */
const MODULES = [
  // FIRST: the consent gate queues Google Consent Mode's default before
  // any provider script can load, and nothing else may count an event ahead of
  // that decision.
  { name: 'analytics-loader.js', load: (context) => analyticsLoaderModule(context) },
  // …and the page's own analytics seams go in beside it, so an event
  // fired by shared client code (a vert click, a notification prompt) is
  // gated on this visitor's consent and carries their attribution, on a page
  // whose own call sites never loaded.
  { name: 'configure-analytics', load: () => configureAnalytics() },
  // `client.auth: false` is the short form of its `disabled` policy. The section
  // has no `enabled`, so an `auth.enabled` changes nothing.
  { name: 'auth.js', when: configured('auth', onUnlessOff('auth')), load: (context) => authModule(context) },
  { name: 'lazy-loading.js', when: configured('lazyLoading'), load: (context) => lazyLoadingModule(context) },
  { name: 'query-strings.js', load: (context) => queryStringsModule(context) },
  { name: 'service-worker.js', load: (context) => serviceWorkerModule(context) },
  { name: 'language-switcher.js', load: (context) => languageSwitcherModule(context) },

  // Web's own click trigger on the shared registry, registered here so
  // every page has it (the auth pages and the styleguide both carry the eye)
  { name: 'password-toggle', load: ({ omega }) => setupPasswordToggle(omega) },

  // The site alerts' ×: delegated, so the banners body.html ships
  // hidden are dismissible on every page with no per-alert wiring
  { name: 'alert-dismiss', load: () => setupAlertDismiss() },

  // Every copy control on the site: one delegated handler, so a
  // `data-omega-copy` button is wired on every page, including the rows a
  // page module renders after boot
  { name: 'copy', load: () => setupCopy() },

  // The app top bar's search box, on a page whose top bar data asks for one
  { name: 'topbar-search.js', load: (context) => topbarSearchModule(context) },

  // Dev palette: the yellow DEV pull-tab (persona switcher + quick links).
  // Development only, and never INSIDE a frame: the showcase gallery stacks one
  // embedded document per demo variant. core/_includes/core/body.html stamps the
  // iframe mark before first paint.
  {
    name: 'dev-palette.js',
    when: ({ omega }) => omega.isDevelopment() && document.documentElement.getAttribute('data-iframed') !== 'true',
    load: () => import('__main_assets__/js/core/dev-palette.js').then(({ default: devPalette }) => devPalette()),
  },

  // Missing-icon loudness: every icon the build could not
  // resolve becomes a console.error in dev
  {
    name: 'dev-icon-audit.js',
    when: ({ omega }) => omega.isDevelopment(),
    load: () => import('__main_assets__/js/core/dev-icon-audit.js').then(({ default: devIconAudit }) => devIconAudit()),
  },

  // The consent gate is DEFAULT-ON (`client.consent.enabled`): a
  // config that never mentions it still ships the banner, and only an explicit
  // `false` drops it. Never read it strict-truthy, or a config built outside
  // loadConfig() would ship a site with no consent gate.
  {
    name: 'consent.js',
    when: configured('consent', onUnlessOff('consent.enabled')),
    load: (context) => import('__main_assets__/js/core/consent.js').then(({ default: consentModule }) => consentModule(context)),
  },
  {
    name: 'exit-popup.js',
    when: configured('exitPopup'),
    load: ({ omega }) => import('__main_assets__/js/core/exit-popup.js').then(({ createExitPopup }) => {
      omega.exitPopup = createExitPopup(omega);
    }),
  },
  {
    name: 'social-sharing.js',
    when: configured('socialSharing'),
    load: (context) => import('__main_assets__/js/core/social-sharing.js').then(({ default: socialSharingModule }) => socialSharingModule(context)),
  },

  // The theme's own script (a dynamic import, since the active theme varies)
  { name: 'theme', load: ({ omega, options }) => import('__theme__/_theme.js').then((mod) => mod.default({ omega, options })) },

  // Finalize the page load state
  { name: 'complete.js', load: (context) => completeModule(context) },
];

// Global web module
export default async function ({ omega, options }) {
  const context = { omega, options };
  const pending = [];

  // Log
  console.log('Global module loaded successfully (assets/js/main.js)');

  for (const [index, module] of MODULES.entries()) {
    if (module.when && !module.when(context, module.name)) {
      continue;
    }

    // The last entry (complete) finalizes the page, so it waits for every
    // load still in flight
    if (index === MODULES.length - 1) {
      await Promise.all(pending);
    }

    const result = module.load(context);

    if (result instanceof Promise) {
      pending.push(result.catch((error) => console.error(`Failed to load ${module.name}:`, error)));
    }
  }
}
