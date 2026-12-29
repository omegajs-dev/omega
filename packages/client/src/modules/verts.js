/**
 * The fallback-ladder ad engine every surface shares (docs/web/ads-system.md):
 *   1. Provider (web only): AdSense, once the visitor allows marketing. A script that
 *      fails to load IS the adblock detector, so no bait divs.
 *   2. House: a sandboxed iframe to the in-house source's /omega/verts/serve.
 *   3. Promo: a srcdoc unit with zero network, so a unit NEVER renders empty.
 *
 * This file is the ladder and the slots it runs in. The two units it mounts, each with
 * its own lifecycle, are vert-units.js.
 */

import { createLogger } from './logger.js';
import { replaceChildren } from './dom.js';
import { allowsTracking, onTrackingAnswer } from './tracking-consent.js';
import { VertUnit, PromoUnit, DEFAULT_FILL_TIMEOUT, resolveSizePx, emitVertEvent } from './vert-units.js';

const logger = createLogger('verts');

// AdSense unit attributes per type, the in-feed layout keys among them: the ONE table.
const ADSENSE_FORMATS = {
  display: { style: 'display:block', attributes: { 'data-ad-format': 'auto', 'data-full-width-responsive': 'true' }, slotKey: 'displaySlot' },
  'in-article': { style: 'display:block; text-align:center', attributes: { 'data-ad-layout': 'in-article', 'data-ad-format': 'fluid' }, slotKey: 'inArticleSlot' },
  'in-feed': { style: 'display:block', attributes: { 'data-ad-format': 'fluid' }, slotKey: 'inFeedSlot', layoutKeys: { 'image-above': '-6t+ed+2x-11-88', 'image-side': '-fb+5w+4e-db+86' } },
  multiplex: { style: 'display:block', attributes: { 'data-ad-format': 'autorelaxed' }, slotKey: 'multiplexSlot' },
};

class Verts {
  /**
   * @param {object} omega - the Omega instance, whose page every unit is built on
   */
  constructor(omega) {
    this.omega = omega;

    // The AdSense script loads ONCE: the cached promise keeps a rejection
    // (adblock) sticky for every later unit on the page
    this._adsenseScript = null;

    // Host → its options, for each slot that waits for a yes to marketing. Made by the
    // first one, which starts to listen for the page
    this._waiting = null;

    // Live promo units + the one observer that re-themes them on a page flip
    this._promoUnits = new Set();
    this._themeObserver = null;
  }

  /**
   * The page's current theme, the frame's theme SSOT. `data-bs-theme` on the
   * root element is what the appearance module stamps; when it says nothing the
   * frame follows the OS through its own prefers-color-scheme branch.
   * @returns {string} 'light' | 'dark', or '' to follow the OS
   */
  pageTheme() {
    const theme = this.omega.doc?.documentElement?.getAttribute('data-bs-theme');

    return theme === 'light' || theme === 'dark' ? theme : '';
  }

  /**
   * Resolve the in-house ad source to a base URL.
   * @param {string} [source] - override; defaults to advertising.providers.inhouse.source
   * @returns {string|null} base URL (no trailing slash), or null when unconfigured
   */
  resolveSource(source) {
    const configured = source
      || this.omega.config.advertising?.providers?.inhouse?.source;

    if (!configured) {
      return null;
    }

    if (/^https?:\/\//i.test(configured)) {
      return configured.replace(/\/+$/, '');
    }

    if (configured === 'self') {
      return this.omega.getApiUrl();
    }

    if (configured === 'company') {
      const companyUrl = this.omega.config.company?.url;
      if (!companyUrl) {
        logger.warn('inhouse source is "company" but no company url resolved (the brand names none, or its company is not reachable)');
        return null;
      }
      // A company on a default Pages host whose config carries no project id has no address
      try {
        return this.omega.getApiUrl(null, companyUrl);
      } catch (e) {
        logger.warn(`inhouse source is "company" but ${e.message}`);
        return null;
      }
    }

    logger.warn('Unsupported inhouse source:', configured);
    return null;
  }

  /**
   * Read a host element's data-omega-vert* attributes into render options. The
   * theme is the one option with a fallback chain: the host's own
   * data-omega-vert-theme pin wins, else the page's theme, else the OS.
   * @param {Element} $el - element carrying the data-omega-vert vocabulary
   * @returns {object} { type, size, vertId, tags, theme }
   */
  parseElementOptions($el) {
    const attr = (name) => (typeof $el.getAttribute === 'function' && $el.getAttribute(name)) || '';

    return {
      type: attr('data-omega-vert') || 'display',
      size: attr('data-omega-vert-size'),
      vertId: attr('data-omega-vert-id'),
      theme: attr('data-omega-vert-theme') || this.pageTheme(),
      tags: attr('data-omega-vert-tags')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    };
  }

  /**
   * Arm one host element lazily: the ladder runs only near the viewport.
   * Options are read from the element's data-omega-vert* attributes; passed
   * options win. Idempotent: a mounted element never mounts twice.
   * @param {Element} $el - host element
   * @param {object} [options] - overrides merged over the element attributes
   * @returns {Promise<object|null>|null} the render result when armed
   *   immediately (no observer), null otherwise (armed lazily or repeat call)
   */
  mount($el, options = {}) {
    if (!$el || $el.__omegaVertMounted) {
      return null;
    }
    $el.__omegaVertMounted = true;

    const merged = { ...this.parseElementOptions($el), ...options };

    return this._whenNear($el, () => this.render($el, merged));
  }

  /**
   * End one slot: its live unit, a run of the ladder still under way, and its wait for the
   * view or for a yes. The element is empty after it, and can be mounted again.
   * @param {Element} $el - host element
   */
  unmount($el) {
    this._waiting?.delete($el);
    this._end($el);
    $el.__omegaVertMounted = false;
  }

  /**
   * Run something once a host comes near the viewport (no observer support → immediately).
   * @param {Element} $el - host element
   * @param {Function} run
   * @returns {*} what an immediate run gave, null while it waits
   */
  _whenNear($el, run) {
    if (typeof IntersectionObserver === 'undefined') {
      return run();
    }

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) {
        return;
      }
      observer.disconnect();
      run();
    }, { rootMargin: '200px 0px' });

    // Kept on the host, so the end of its slot ends the wait too
    $el.__omegaVertObserver = observer;
    observer.observe($el);
    return null;
  }

  /**
   * End whatever runs in a host and leave it empty.
   * @param {Element} $el - host element
   */
  _end($el) {
    $el.__omegaVertObserver?.disconnect();
    // A unit's listeners and timers outlive the DOM, so it is ended before its frame goes
    $el.__omegaVertUnit?.destroy();
    $el.__omegaVertObserver = null;
    $el.__omegaVertUnit = null;
    $el.__omegaVertRun = null;
    this._empty($el);
  }

  /**
   * Clear what a lane left in a host: its markup, and the display, cap and clip it set.
   * @param {Element} $el - host element
   */
  _empty($el) {
    replaceChildren($el);
    $el.style.removeProperty('display');
    $el.style.removeProperty('max-height');
    $el.style.removeProperty('overflow');
  }

  /**
   * Auto-bind every [data-omega-vert] element under a root: the surface hook
   * desktop and extension call; the web section mounts per element.
   * @param {Element|Document} [root] - scan scope (defaults to the instance's page, `omega.doc`)
   * @returns {Element[]} the elements newly mounted by this call
   */
  bind(root) {
    const scope = root || this.omega.doc;
    if (!scope || typeof scope.querySelectorAll !== 'function') {
      return [];
    }

    const mounted = [];
    scope.querySelectorAll('[data-omega-vert]').forEach(($el) => {
      if ($el.__omegaVertMounted) {
        return;
      }
      this.mount($el);
      mounted.push($el);
    });

    return mounted;
  }

  /**
   * Run the full ladder into a host element: provider (AdSense) when
   * configured, the type is a provider type and the visitor allows marketing,
   * then the fallback lane, then the terminal promo.
   * @param {Element} $el - host element
   * @param {object} [options] - VertUnit options + { type }
   * @returns {Promise<{ lane: string, unit?: VertUnit }|null>} null when the
   *   slot was ended before Google answered
   */
  async render($el, options = {}) {
    const advertising = this.omega.config.advertising || {};
    const adsense = advertising.providers?.adsense;
    const type = options.type || 'display';

    if (type === 'house') {
      return this.renderHouse($el, options);
    }

    const format = ADSENSE_FORMATS[type];
    if (!format) {
      logger.warn('Unsupported ad type:', type);
      return this._fallback($el, options);
    }

    // No client id: the provider lane is not attempted at all. Presence of
    // the client id is the ONE adsense switch: it decides the manager
    // managing the account, these units rendering, and the ads.txt record
    // together, so there is no second gate to read here.
    if (!adsense?.client) {
      return this._fallback($el, options);
    }

    // This is the one way to Google's script, which sets cookies: without a yes it is
    // never asked for, and the slot shows an own ad until one comes
    if (!allowsTracking(this.omega, 'marketing')) {
      return this._ownAdUntilYes($el, options);
    }

    // A slot can be ended while this run waits for Google: then it adds nothing more
    const run = {};
    $el.__omegaVertRun = run;

    // Script-load failure IS the adblock detector: no bait divs, no library
    const blocked = await this._loadAdSenseScript(adsense.client).then(() => null, (error) => error);
    if ($el.__omegaVertRun !== run) {
      return null;
    }
    if (blocked) {
      logger.warn('AdSense script blocked/failed, on to the fallback lane:', blocked.message);
      return this._fallback($el, options);
    }
    // The visitor can take the yes back while the script is on its way
    if (!allowsTracking(this.omega, 'marketing')) {
      return this._ownAdUntilYes($el, options);
    }

    const $ins = this._buildIns(adsense, type, format, options);
    const maxHeight = resolveSizePx(options.size);
    if (maxHeight) {
      $el.style.setProperty('max-height', `${maxHeight}px`, 'important');
      $el.style.setProperty('overflow', 'hidden');
    }
    $el.appendChild($ins);

    (window.adsbygoogle = window.adsbygoogle || []).push({});

    const status = await this._awaitFill($ins, options.fillTimeout || DEFAULT_FILL_TIMEOUT);
    if ($el.__omegaVertRun !== run) {
      return null;
    }
    if (status === 'filled') {
      emitVertEvent($el, options, 'fill', { lane: 'provider' });
      return { lane: 'provider' };
    }

    // unfilled / timeout → clear the provider markup, fall through
    if (typeof $ins.remove === 'function') {
      $ins.remove();
    }
    return this._fallback($el, options);
  }

  /**
   * Give a slot its own ad, and keep it for the moment the visitor allows marketing.
   * @param {Element} $el - host element
   * @param {object} options - what it is rendered with, now and then
   * @returns {Promise<object|null>|object} the fallback lane's result
   */
  _ownAdUntilYes($el, options) {
    if (!this._waiting) {
      this._waiting = new Map();
      onTrackingAnswer(this.omega, 'marketing', (allowed) => {
        if (allowed) {
          this._fillWaiting();
        }
      });
    }

    this._waiting.set($el, options);

    return this._fallback($el, options);
  }

  /**
   * Run the ladder anew for each slot that waited and is still in the page. Its own ad
   * stays until it comes near the viewport.
   */
  _fillWaiting() {
    const slots = [...this._waiting].filter(([$el]) => $el.isConnected);
    this._waiting.clear();

    slots.forEach(([$el, options]) => {
      this._whenNear($el, () => {
        this._end($el);
        return this.render($el, options);
      });
    });
  }

  /**
   * Mount the fallback lane directly (house/company inventory): the lane
   * desktop/extension bind to (no AdSense in those surfaces).
   * @param {Element} $el - host element
   * @param {object} [options] - VertUnit options ({ source } overrides config)
   * @returns {{ lane: string, unit?: VertUnit }} the terminal promo lane when
   *   no source resolves
   */
  renderHouse($el, options = {}) {
    const source = this.resolveSource(options.source);

    if (!source) {
      return this._exhausted($el, options);
    }

    const tags = options.tags?.length
      ? options.tags
      : this.omega.config.advertising?.tags || [];

    // The house frame's own no-fill hands the host to the terminal lane
    const unit = new VertUnit(this.omega, $el, {
      ...options,
      source,
      tags,
      onExhausted: () => this.renderPromo($el, options),
    }).load();

    // The host keeps a handle on its live unit, so the end of the slot ends it
    $el.__omegaVertUnit = unit;

    return { lane: 'house', unit };
  }

  /**
   * Render the terminal promo into a host: a real unit carrying the built-in
   * promo document by srcdoc, no network. Clears whatever the failed lanes
   * left behind and keeps the unit's reserved size.
   * @param {Element} $el - host element
   * @param {object} [options] - { size, theme } shape the frame; callbacks are
   *   emitted
   * @returns {{ lane: string, unit: PromoUnit }}
   */
  renderPromo($el, options = {}) {
    // The promo unit sets its own ceiling again when the slot is sized
    this._empty($el);

    const unit = new PromoUnit(this.omega, $el, options, (name, detail) => {
      emitVertEvent($el, options, name, detail);
    }).load();

    $el.__omegaVertUnit = unit;
    this._promoUnits.add(unit);
    this._watchPageTheme();

    emitVertEvent($el, options, 'promo', {});

    return { lane: 'promo', unit };
  }

  /**
   * Watch the page's theme attribute once and re-stamp every live promo frame
   * when it flips (a host that pinned its own data-omega-vert-theme keeps it).
   * The house lane is deliberately absent: its document is a server response,
   * so a live re-theme would be a reload.
   */
  _watchPageTheme() {
    if (this._themeObserver || typeof MutationObserver === 'undefined' || !this.omega.doc) {
      return;
    }

    this._themeObserver = new MutationObserver(() => {
      const theme = this.pageTheme();

      this._promoUnits.forEach((unit) => {
        if (unit.destroyed) {
          this._promoUnits.delete(unit);
          return;
        }

        const pinned = typeof unit.$el?.getAttribute === 'function' && unit.$el.getAttribute('data-omega-vert-theme');
        if (!pinned) {
          unit.setTheme(theme);
        }
      });
    });

    this._themeObserver.observe(this.omega.doc.documentElement, { attributes: true, attributeFilter: ['data-bs-theme'] });
  }

  /**
   * Provider miss → the configured fallback role, or the terminal lane.
   * @param {Element} $el
   * @param {object} options
   * @returns {Promise<object|null>|object}
   */
  _fallback($el, options) {
    const fallback = this.omega.config.advertising?.fallback;

    if (fallback === 'inhouse') {
      return this.renderHouse($el, options);
    }

    return this._exhausted($el, options);
  }

  /**
   * The ladder's end: every configured lane failed. no-fill still emits (the
   * telemetry meaning is unchanged: nothing was sold), then the built-in promo
   * renders so the unit is never empty.
   * @param {Element} $el
   * @param {object} options
   * @returns {{ lane: string }}
   */
  _exhausted($el, options) {
    emitVertEvent($el, options, 'no-fill', {});
    return this.renderPromo($el, options);
  }

  _loadAdSenseScript(client) {
    if (!this._adsenseScript) {
      this._adsenseScript = this.omega.dom.loadScript({
        src: `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${client}`,
        async: true,
        crossorigin: 'anonymous',
      });
    }

    return this._adsenseScript;
  }

  _buildIns(adsense, type, format, options) {
    const $ins = this.omega.doc.createElement('ins');
    $ins.className = 'adsbygoogle';
    $ins.style.cssText = format.style;
    $ins.setAttribute('data-ad-client', adsense.client);

    for (const [key, value] of Object.entries(format.attributes)) {
      $ins.setAttribute(key, value);
    }

    if (format.layoutKeys) {
      const layoutKey = format.layoutKeys[options.layout || 'image-above'] || format.layoutKeys['image-above'];
      $ins.setAttribute('data-ad-layout-key', layoutKey);
    }

    const slot = adsense[format.slotKey];
    if (slot) {
      $ins.setAttribute('data-ad-slot', slot);
    }

    return $ins;
  }

  /**
   * Await AdSense fill: a MutationObserver on data-ad-status, and a timeout.
   * @param {Element} $ins
   * @param {number} timeout
   * @returns {Promise<string>} 'filled' | 'unfilled' | 'timeout'
   */
  _awaitFill($ins, timeout) {
    return new Promise((resolve) => {
      let observer = null;
      let timer = null;

      const settle = (status) => {
        if (observer) {
          observer.disconnect();
        }
        if (timer) {
          clearTimeout(timer);
        }
        resolve(status);
      };

      const check = () => {
        const status = typeof $ins.getAttribute === 'function' ? $ins.getAttribute('data-ad-status') : null;
        if (status === 'filled' || status === 'unfilled') {
          settle(status);
          return true;
        }
        return false;
      };

      if (check()) {
        return;
      }

      if (typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(() => check());
        observer.observe($ins, { attributes: true, attributeFilter: ['data-ad-status'] });
      }

      timer = setTimeout(() => settle('timeout'), timeout);
    });
  }
}

export default Verts;
export { ADSENSE_FORMATS };
export { MESSAGE_DIMENSIONS, MESSAGE_CLICK } from './vert-document.js';
export {
  VertUnit,
  PromoUnit,
  SIZE_PRESETS,
  PROMO_URL,
  PROMO_ID,
  IFRAME_SANDBOX,
  PROMO_SANDBOX,
  promoHref,
  buildPromo,
  buildPromoDocument,
  resolveSizePx,
  clampHeight,
} from './vert-units.js';
