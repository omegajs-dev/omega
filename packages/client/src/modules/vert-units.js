/**
 * The two units the ladder of verts.js mounts into a slot, and the rules they share: the
 * house unit, a sandboxed iframe to an in-house source, and the terminal promo, a srcdoc
 * document with zero network. The contract: docs/web/ads-system.md.
 *
 * The HOST owns the lifecycle and the analytics: rotation, staleness recovery,
 * teardown and vert_click happen here, since a frame that reloads itself can
 * strand on an error page and no analytics runs inside a cross-origin frame.
 */

import { createLogger } from './logger.js';
import { camelCase, upperFirst } from './text-case.js';
import {
  renderVertDocument,
  applyVertUtm,
  MESSAGE_DIMENSIONS,
  MESSAGE_CLICK,
  OMEGA_ACCENT,
  UTM_MEDIUM,
  UTM_CAMPAIGN_PROMO,
} from './vert-document.js';

const logger = createLogger('verts');

// Size presets (name → max-height in pixels): the ONE px table (SSOT; the
// section scss carries no copy, the module applies the constraint inline).
const SIZE_PRESETS = {
  banner: 150,
  leaderboard: 90,
  rectangle: 250,
  'large-rectangle': 600,
  skyscraper: 600,
};

// Sandbox attributes for the house iframe
const IFRAME_SANDBOX = 'allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-top-navigation-by-user-activation';

// The promo frame is a srcdoc document, so allow-same-origin would hand it
// THIS page's origin (and with allow-scripts that is no sandbox at all). It
// drops out; the rest of the house set carries over verbatim.
const PROMO_SANDBOX = IFRAME_SANDBOX.split(' ').filter((token) => token !== 'allow-same-origin').join(' ');

// Lifecycle defaults: rotation OFF by default, staleness generous
const DEFAULT_FILL_TIMEOUT = 9000;
const DEFAULT_STALE_AFTER = 1000 * 60 * 10;
const DEFAULT_ROTATE_INTERVAL = 0;
const MAX_HEIGHT_CEILING = 1200;

// The terminal lane: the built-in OMEGA promo. A real unit in every way the
// fallback lane is one, with the document inlined by srcdoc: no network, no
// external image, literal colours per theme (both modes hold, themed page or
// not, since css variables do not cross the frame boundary).
const PROMO_URL = 'https://omegajs.dev';
const PROMO_ID = 'omega-promo';
const PROMO_MIN_HEIGHT = 90;
const PROMO_TITLE = 'Built with OMEGA';
const PROMO_DESCRIPTION = 'The full-stack JavaScript framework for web, backend, desktop, and extensions.';
const PROMO_BUTTON = 'Visit omegajs.dev';

// The promo's thumbnail: an inline svg mark, the ONE trusted-markup value the
// renderer ever receives (a local constant, never data)
const PROMO_MARK = '<svg class="omega-vert-image" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
  + '<rect x="0" y="0" width="24" height="24" fill="var(--omega-vert-accent)"></rect>'
  + '<path d="M13.2 4.5 7.6 13.1h3.4l-.9 6.4 5.8-8.8h-3.4z" fill="var(--omega-vert-accent-text)"></path>'
  + '</svg>';

/**
 * Resolve a size preset name or raw pixel value to a max-height in px.
 * @param {string|number} value - preset name ('banner') or raw px ('300')
 * @returns {number|null} pixels, or null when unresolvable
 */
function resolveSizePx(value) {
  if (!value) {
    return null;
  }

  if (SIZE_PRESETS[value]) {
    return SIZE_PRESETS[value];
  }

  const num = parseInt(value, 10);
  return isNaN(num) || num <= 0 ? null : num;
}

/**
 * Clamp a reported iframe height to sane bounds.
 * @param {*} height - reported height (any postMessage payload value)
 * @param {number} [maxPx] - unit max-height (size preset), ceiling otherwise
 * @returns {number|null} clamped integer px, or null when not a usable number
 */
function clampHeight(height, maxPx) {
  const num = parseInt(height, 10);
  if (isNaN(num) || num <= 0) {
    return null;
  }

  return Math.min(num, maxPx || MAX_HEIGHT_CEILING);
}

/**
 * The host page's bare hostname, every vert click's utm_source (bare, no
 * www., matching the backend's normalizeHost).
 * @returns {string} the hostname, or '' when there is no page
 */
function hostHostname() {
  const hostname = (typeof window !== 'undefined' && window.location?.hostname) || '';

  return hostname.replace(/^www\./, '');
}

/**
 * The utm_source every vert click carries: the HOST brand's own id from its
 * omega config (brand.id), with the parent host as the fallback when no id is
 * available. The house lane carries the same value to the backend as the serve
 * URL's `brand` param, so both lanes tag with one identity.
 * @param {object} omega - the Omega instance
 * @returns {string} the brand id, or the host page's hostname
 */
function utmSource(omega) {
  return omega?.config?.brand?.id || hostHostname();
}

/**
 * The promo's click destination: omegajs.dev tagged with the vert UTM set
 * through the ONE helper both lanes use.
 * @param {string} [size] - the slot's size preset, carried as utm_content
 * @param {string} [source] - utm_source (the brand id); the host page's
 *   hostname when absent
 * @returns {string} the tagged promo URL
 */
function promoHref(size, source) {
  return applyVertUtm(PROMO_URL, {
    source: source || hostHostname(),
    medium: UTM_MEDIUM,
    campaign: UTM_CAMPAIGN_PROMO,
    content: size,
  });
}

/**
 * Fire the host-side click event. No analytics runs inside a cross-origin
 * frame, so the frame posts its click (omega-vert:click) and the host's own
 * analytics fires here.
 * @param {object} omega - the Omega instance
 * @param {object} detail - { id } from the click message
 * @param {object} options - the unit's mount options ({ size, ... })
 * @param {string} lane - 'house' | 'promo'
 */
function trackClick(omega, detail, options, lane) {
  try {
    omega.analytics.event('vert_click', {
      vert_id: detail.id || '',
      vert_lane: lane,
      vert_campaign: lane === 'promo' ? UTM_CAMPAIGN_PROMO : (detail.id || ''),
      vert_slot: options?.size || '',
      vert_source: hostHostname(),
    });
  } catch (e) {
    logger.error('vert_click analytics error:', e);
  }
}

/**
 * Tell a host about one vert event: its `on<Name>` callback, then a bubbling
 * `omega-vert:<name>` DOM event, so `no-fill` reaches `onNoFill`.
 * @param {Element} $el - the element the event bubbles from
 * @param {object} options - the mount options holding the callbacks
 * @param {string} name - the kebab event name
 * @param {object} detail - the callback argument and the event's detail
 */
function emitVertEvent($el, options, name, detail) {
  const callback = options[`on${upperFirst(camelCase(name))}`];
  if (typeof callback === 'function') {
    try {
      callback(detail);
    } catch (e) {
      logger.error(`on${name} callback error:`, e);
    }
  }

  if (typeof CustomEvent !== 'undefined' && typeof $el.dispatchEvent === 'function') {
    $el.dispatchEvent(new CustomEvent(`omega-vert:${name}`, { detail, bubbles: true }));
  }
}

/**
 * Build the promo document the terminal frame carries, with the renderer the
 * backend's serve route calls. Its mark is a local inline svg, so the lane makes
 * zero network requests.
 * @param {number|null} maxPx - the unit's resolved size in px (null = unsized)
 * @param {string} [theme] - 'light' | 'dark' passthrough; unset follows the OS
 * @param {string} [targetOrigin] - the host origin messages are posted to
 * @param {string} [size] - the slot's size preset, carried as utm_content
 * @param {number} [width] - the host's measured width in px (0 = unknown)
 * @param {string} [source] - utm_source (the brand id), else the host page's hostname
 * @returns {string} a complete html document
 */
function buildPromoDocument(maxPx, theme, targetOrigin, size, width, source) {
  return renderVertDocument({
    id: PROMO_ID,
    href: promoHref(size, source),
    title: PROMO_TITLE,
    description: PROMO_DESCRIPTION,
    button: PROMO_BUTTON,
    imageMarkup: PROMO_MARK,
    theme,
    width: width || 0,
    height: maxPx || 0,
    accent: OMEGA_ACCENT,
    targetOrigin,
  });
}

/**
 * The origin the promo document posts its messages to.
 * @returns {string} this page's origin, or '*' when it is unknown
 */
function promoTargetOrigin() {
  return (typeof window !== 'undefined' && window.location?.origin) || '*';
}

/**
 * Build the terminal promo frame: the house iframe's attribute set, with the
 * document carried by srcdoc instead of a serve URL (no `src`, no request).
 * @param {object} omega - the Omega instance whose page the frame is built on
 * @param {number|null} maxPx - the unit's resolved size in px (null = unsized)
 * @param {string} [theme] - 'light' | 'dark' passthrough
 * @param {string} [size] - the slot's size preset, carried as utm_content
 * @param {number} [width] - the host's measured width in px (0 = unknown)
 * @param {string} [source] - utm_source (the brand id); the host page's
 *   hostname when absent
 * @returns {Element} the promo iframe
 */
function buildPromo(omega, maxPx, theme, size, width, source) {
  const $iframe = omega.doc.createElement('iframe');
  const targetOrigin = promoTargetOrigin();

  $iframe.className = 'omega-vert-promo';
  $iframe.setAttribute('sandbox', PROMO_SANDBOX);
  $iframe.setAttribute('frameborder', '0');
  $iframe.setAttribute('scrolling', 'no');
  $iframe.setAttribute('allowtransparency', 'true');
  $iframe.setAttribute('title', 'Sponsored');
  $iframe.style.setProperty('display', 'block');
  $iframe.style.setProperty('width', '100%');
  $iframe.style.setProperty('border', '0');
  $iframe.style.height = `${maxPx || PROMO_MIN_HEIGHT}px`;
  $iframe.srcdoc = buildPromoDocument(maxPx, theme, targetOrigin, size, width, source);

  return $iframe;
}

/**
 * The terminal lane's mounted unit: the promo frame plus the same
 * host-owned message handling a house unit has (sizing from the reported
 * dimensions, clicks forwarded), minus everything that needs a server:
 * no fill timer, no rotation, no staleness recovery.
 */
class PromoUnit {
  /**
   * @param {object} omega - the Omega instance (its page, and analytics on click)
   * @param {Element} $el - host element the frame mounts into
   * @param {object} options - { size, theme } shape the frame
   * @param {Function} emit - (name, detail) host emitter
   */
  constructor(omega, $el, options, emit) {
    this.omega = omega;
    this.$el = $el;
    this.options = options;
    this.emit = emit;
    this.maxHeight = resolveSizePx(options.size);
    // The click tag's identity: this brand's own id (host fallback)
    this.utmSource = utmSource(omega);

    this.destroyed = false;
    this.$iframe = null;

    this._onMessage = (event) => this.handleMessage(event);
  }

  /**
   * Mount the frame and open the message channel.
   * @returns {PromoUnit} this
   */
  load() {
    if (this.maxHeight) {
      this.$el.style.setProperty('max-height', `${this.maxHeight}px`, 'important');
      this.$el.style.setProperty('overflow', 'hidden');
    }

    // The host's measured width reaches the document so the narrow-compact
    // and skyscraper-stacking branches are decidable (0 = unknown, fluid row)
    this.$iframe = buildPromo(this.omega, this.maxHeight, this.options.theme, this.options.size, this.$el.clientWidth || 0, this.utmSource);
    this.$el.appendChild(this.$iframe);

    window.addEventListener('message', this._onMessage);

    return this;
  }

  /**
   * A sandboxed srcdoc frame has an opaque origin, so its messages arrive as
   * origin "null", which is worthless as a check. Identity against THIS unit's own
   * contentWindow is the validation instead (the house lane keeps its origin
   * check unchanged).
   * @param {MessageEvent} event
   */
  handleMessage(event) {
    if (this.destroyed || !this.$iframe?.contentWindow) {
      return;
    }

    if (!event.source || event.source !== this.$iframe.contentWindow) {
      return;
    }

    const message = event.data || {};

    if (message.type === MESSAGE_DIMENSIONS) {
      const height = clampHeight(message.height, this.maxHeight);
      if (!height) {
        return;
      }

      this.$iframe.style.height = `${height}px`;
    } else if (message.type === MESSAGE_CLICK) {
      // The frame's own link opens omegajs.dev (target=_blank + rel) exactly
      // like a served unit, so the message carries the host-side work: the
      // analytics event no in-frame tracker could ever fire
      trackClick(this.omega, { id: message.id }, this.options, 'promo');
      this.emit('click', { id: message.id });
    }
  }

  /**
   * Re-stamp the frame for a page theme flip. The promo document is inline, so
   * this is a srcdoc assignment with zero network (the house lane has no
   * equivalent: its document comes over the wire, so it keeps the theme it
   * mounted with).
   * @param {string} theme - 'light' | 'dark'; '' follows the OS again
   */
  setTheme(theme) {
    if (this.destroyed || !this.$iframe || theme === this.options.theme) {
      return;
    }

    this.options = { ...this.options, theme };
    this.$iframe.srcdoc = buildPromoDocument(this.maxHeight, theme, promoTargetOrigin(), this.options.size, this.$el.clientWidth || 0, this.utmSource);
  }

  /** Remove the message listener; the unit is inert afterwards. */
  destroy() {
    this.destroyed = true;
    window.removeEventListener('message', this._onMessage);
  }
}

/**
 * One mounted house/company ad unit: owns the iframe and its lifecycle.
 */
class VertUnit {
  /**
   * @param {object} omega - the Omega instance, whose page the iframe is built on
   * @param {Element} $el - host element the iframe mounts into
   * @param {object} options - `source` (the ad server's resolved base URL), `tags`,
   *   `size` (preset or raw px), `theme`, `vertId` (pin one ad), and in ms
   *   `fillTimeout`, `staleAfter` and `rotateInterval` (0 = off); the callbacks
   *   `onFill` (first dimension report), `onNoFill` (204 or never reported),
   *   `onExhausted` (the host is free for the terminal lane) and `onClick`
   */
  constructor(omega, $el, options = {}) {
    this.omega = omega;
    this.$el = $el;
    this.options = options;

    this.source = String(options.source || '').replace(/\/+$/, '');
    this.sourceOrigin = new URL(this.source).origin;
    this.maxHeight = resolveSizePx(options.size);

    this.filled = false;
    this.destroyed = false;
    this.lastLoadedAt = 0;
    this.staleAfter = options.staleAfter || DEFAULT_STALE_AFTER;
    this.rotateInterval = options.rotateInterval || DEFAULT_ROTATE_INTERVAL;
    this.fillTimeout = options.fillTimeout || DEFAULT_FILL_TIMEOUT;

    this.$iframe = null;
    this._fillTimer = null;
    this._rotateTimer = null;

    // Bound listeners, kept for removal on destroy
    this._onMessage = (event) => this.handleMessage(event);
    this._onRecover = () => this.recover();
  }

  /**
   * The serve URL for one impression (cache-busted so rotation reloads
   * always reselect).
   * @returns {string}
   */
  buildServeUrl() {
    const url = new URL(`${this.source}/omega/verts/serve`);

    if (typeof window !== 'undefined' && window.location?.host) {
      url.searchParams.set('parent', window.location.host);
    }

    // The click tag's identity travels with the impression: the serve route
    // stamps it on the redirect URL, and the redirect route tags the stored
    // link with it (the parent host stays the targeting input, and the
    // fallback when this brand carries no id)
    const brandId = this.omega?.config?.brand?.id;
    if (brandId) {
      url.searchParams.set('brand', brandId);
    }

    const tags = this.options.tags || [];
    if (tags.length) {
      url.searchParams.set('tags', tags.join(','));
    }

    if (this.options.vertId) {
      url.searchParams.set('vertId', this.options.vertId);
    }

    if (this.maxHeight) {
      url.searchParams.set('height', String(this.maxHeight));
    }

    // The host's measured width lets the served document decide its
    // narrow-compact and skyscraper-stacking branches
    if (this.$el.clientWidth) {
      url.searchParams.set('width', String(this.$el.clientWidth));
    }

    if (this.options.theme) {
      url.searchParams.set('theme', this.options.theme);
    }

    url.searchParams.set('t', String(Date.now()));

    return url.toString();
  }

  /**
   * Mount the iframe and start the lifecycle (fill timer, rotation,
   * staleness listeners).
   * @returns {VertUnit} this
   */
  load() {
    // Host constraint from the size preset, inline so the px table stays
    // one place (AdSense-style important overrides can't relax it either)
    if (this.maxHeight) {
      this.$el.style.setProperty('max-height', `${this.maxHeight}px`, 'important');
      this.$el.style.setProperty('overflow', 'hidden');
    }

    const $iframe = this.omega.doc.createElement('iframe');
    $iframe.setAttribute('sandbox', IFRAME_SANDBOX);
    $iframe.setAttribute('frameborder', '0');
    $iframe.setAttribute('scrolling', 'no');
    $iframe.setAttribute('allowtransparency', 'true');
    $iframe.setAttribute('title', 'Sponsored');
    $iframe.style.setProperty('display', 'block');
    $iframe.style.setProperty('width', '100%');
    $iframe.style.setProperty('border', '0');
    $iframe.addEventListener('load', () => {
      this.lastLoadedAt = Date.now();
    });
    $iframe.src = this.buildServeUrl();

    this.$iframe = $iframe;
    this.$el.appendChild($iframe);

    // Fixed-vocabulary message channel + host-owned recovery hooks
    window.addEventListener('message', this._onMessage);
    window.addEventListener('online', this._onRecover);
    this.omega.doc.addEventListener('visibilitychange', this._onRecover);

    this._armFillTimer();

    if (this.rotateInterval > 0) {
      this._rotateTimer = setInterval(() => {
        if (this.omega.doc.visibilityState !== 'hidden') {
          this.reload('rotate');
        }
      }, this.rotateInterval);
    }

    return this;
  }

  /**
   * Origin-validated message handler: the source origin ONLY, and (when the
   * browser supplies it) only this unit's own frame.
   * @param {MessageEvent} event
   */
  handleMessage(event) {
    if (this.destroyed || event.origin !== this.sourceOrigin) {
      return;
    }

    // Multiple units on one page: only this unit's frame speaks to it
    if (event.source && this.$iframe?.contentWindow && event.source !== this.$iframe.contentWindow) {
      return;
    }

    const message = event.data || {};

    if (message.type === MESSAGE_DIMENSIONS) {
      const height = clampHeight(message.height, this.maxHeight);
      if (!height) {
        return;
      }

      this.$iframe.style.height = `${height}px`;
      this.lastLoadedAt = Date.now();

      if (!this.filled) {
        this.filled = true;
        this._clearFillTimer();
        this._emit('fill', { height });
      }
    } else if (message.type === MESSAGE_CLICK) {
      // The frame's <a> navigates through the redirect route itself (which
      // UTM-tags the destination), so the message carries the host-side work:
      // the analytics event no in-frame tracker could ever fire
      trackClick(this.omega, { id: message.id }, this.options, 'house');
      this._emit('click', { id: message.id });
    }
  }

  /**
   * Staleness check: has the frame gone longer than staleAfter without a
   * (re)load or dimension report?
   * @param {number} [now]
   * @returns {boolean}
   */
  isStale(now) {
    return ((now || Date.now()) - this.lastLoadedAt) > this.staleAfter;
  }

  /**
   * Recovery hook (visibilitychange / online): reload a stale frame. The host
   * does it, since a frame that reloads itself can strand on an error page.
   */
  recover() {
    if (this.destroyed || !this.filled) {
      return;
    }

    if (this.omega.doc.visibilityState === 'hidden') {
      return;
    }

    if (this.isStale()) {
      this.reload('stale');
    }
  }

  /**
   * Reload the iframe with a fresh serve URL (rotation / staleness).
   * @param {string} [reason]
   */
  reload(reason) {
    if (this.destroyed || !this.$iframe) {
      return;
    }

    this.filled = false;
    this.$iframe.src = this.buildServeUrl();
    this._armFillTimer();
    this._emit('reload', { reason });
  }

  /**
   * No fill: drop the frame, emit, tear down, and hand the host back to the
   * ladder's terminal lane (onExhausted), so the unit never ends empty.
   */
  noFill() {
    if (this.destroyed) {
      return;
    }

    if (this.$iframe && typeof this.$iframe.remove === 'function') {
      this.$iframe.remove();
    }

    this._emit('no-fill', {});
    this.destroy();

    if (typeof this.options.onExhausted === 'function') {
      this.options.onExhausted();
    }
  }

  /** Remove listeners and timers; the unit is inert afterwards. */
  destroy() {
    this.destroyed = true;
    this._clearFillTimer();

    if (this._rotateTimer) {
      clearInterval(this._rotateTimer);
      this._rotateTimer = null;
    }

    window.removeEventListener('message', this._onMessage);
    window.removeEventListener('online', this._onRecover);
    this.omega.doc.removeEventListener('visibilitychange', this._onRecover);
  }

  _armFillTimer() {
    this._clearFillTimer();
    this._fillTimer = setTimeout(() => {
      // A 204 no-fill (or a dead server) never posts dimensions: end the lane
      if (!this.filled) {
        this.noFill();
      }
    }, this.fillTimeout);
  }

  _clearFillTimer() {
    if (this._fillTimer) {
      clearTimeout(this._fillTimer);
      this._fillTimer = null;
    }
  }

  _emit(name, detail) {
    emitVertEvent(this.$el, this.options, name, detail);
  }
}

export {
  VertUnit,
  PromoUnit,
  SIZE_PRESETS,
  DEFAULT_FILL_TIMEOUT,
  PROMO_URL,
  PROMO_ID,
  IFRAME_SANDBOX,
  PROMO_SANDBOX,
  promoHref,
  buildPromo,
  buildPromoDocument,
  resolveSizePx,
  clampHeight,
  emitVertEvent,
};
