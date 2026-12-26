/**
 * deep-link: the ONE listener for the links that open an app, on every target. A
 * target adds only its roads, the ways a link reaches it: each hands the link to
 * `take()` the moment it arrives, however early. A link waits until the turn after
 * the target calls `ready()`, then goes to the routes a brand added with `on()`.
 * The routes, the `ctx`, the order and the wait: docs/client/deep-link.md.
 */

import { createLogger } from './logger.js';
import { shownLink } from './shown-link.js';
import { routeUnder } from './site-page.js';

const PAGE_PROTOCOLS = ['http:', 'https:'];

// Node's own next turn where there is one: it comes ahead of a timer of 0 ms
const nextTurn = globalThis.setImmediate || ((fn) => setTimeout(fn, 0));

/**
 * Build a target's listener.
 * @param {object} options - and `logger`, the target's own.
 * @param {function(): {schemes: string[], host: string, path: string}} options.accepts - the app's
 *   link types, the brand's host, and the path its site stands under ('' at the root). Asked when
 *   a link is handed out: the config is known then.
 * @param {boolean} [options.keep] - whether a link that no route takes waits for one added later.
 *   Without it such a link leaves nothing, in memory or in the log.
 * @param {function({source: string}): void} [options.onHandOut] - called ahead of a link's routes.
 * @returns {object} { on, off, builtin, take, ready, dispatch, getColdStartUrl, getHandlers }
 */
export function createDeepLink({ accepts, keep = false, onHandOut, logger = createLogger('deep-link') }) {
  let handlers = [];       // { pattern, fn, builtin }
  let waiting = [];        // { url, from, source, told }, in the order they came
  let isReady = false;
  let isLooking = false;
  let coldStartUrl = null;

  /**
   * Add a brand's route.
   * @param {string} pattern - 'auth/token', 'user/:id', or '*' for a link that no other route fits.
   * @param {function(object): void} fn - called with the link's `ctx`.
   * @returns {function(): void} takes the route out again.
   */
  function on(pattern, fn) {
    return addRoute({ pattern, fn, builtin: false });
  }

  /** Add one of omega's own routes: it runs after the brand's for the same link. */
  function builtin(pattern, fn) {
    return addRoute({ pattern, fn, builtin: true });
  }

  function addRoute(handler) {
    if (typeof handler.pattern !== 'string' || !handler.pattern) {
      throw new Error('deepLink.on: pattern must be a non-empty string');
    }
    if (typeof handler.fn !== 'function') {
      throw new Error('deepLink.on: fn must be a function');
    }

    handlers.push(handler);

    if (isReady) {
      lookNextTurn();
    }

    return () => off(handler.pattern, handler.fn);
  }

  // One turn later, so every route a brand adds in one go is there before a link is
  // matched, those it adds the moment `initialize()` has resolved included
  function lookNextTurn() {
    if (isLooking) {
      return;
    }

    isLooking = true;
    nextTurn(() => {
      isLooking = false;
      handOutWaiting();
    });
  }

  function off(pattern, fn) {
    handlers = handlers.filter((handler) => handler.pattern !== pattern || handler.fn !== fn);
  }

  /**
   * Take in a link that a road brought. It logs nothing before `ready()`: a target's
   * log may not know its own file yet.
   * @param {string|function(): string|null} url - the link, or what answers it once the config is known.
   * @param {object} [from] - what the road knows beside it, which joins the `ctx`.
   * @returns {void}
   */
  function take(url, from) {
    waiting.push({ url, from, source: isReady ? 'warm-start' : 'cold-start' });

    if (isReady) {
      handOutWaiting();
    }
  }

  /** Hand out a link by hand: the target's own code asks for it, no road brought it. */
  function dispatch(url, from) {
    const link = { url, from, source: 'manual' };

    if (!isReady || (!handOut(link) && keep)) {
      waiting.push(link);
    }
  }

  /** The parts a route may need are up: what waits is handed out next turn, in the order it came. */
  function ready() {
    if (isReady) {
      return;
    }

    getColdStartUrl();
    isReady = true;
    lookNextTurn();
  }

  /** The first link of the app's own that came in before `ready()`, or null. Null without `keep`. */
  function getColdStartUrl() {
    if (keep && !isReady) {
      coldStartUrl = waiting
        .filter((link) => link.source === 'cold-start')
        .map(urlOf)
        .find((url) => readLink(url, accepts())) ?? null;
    }

    return coldStartUrl;
  }

  function getHandlers() {
    return handlers.slice();
  }

  function handOutWaiting() {
    const links = waiting;
    waiting = [];
    const left = links.filter((link) => !handOut(link));

    // A route may have brought another link meanwhile: it is the newer one
    if (keep) {
      waiting = [...left, ...waiting];
    }
  }

  // Hand one link to every route that fits it. False when none does yet.
  function handOut(link) {
    const url = urlOf(link);

    // A start line that brought no link
    if (!url) {
      return true;
    }

    const read = readLink(url, accepts());

    if (!read) {
      if (keep) {
        logger.log(`dropped a link that is not this app's: ${shownLink(url)}`);
      }
      return true;
    }

    const routes = routesFor(read.route);

    if (routes.length === 0) {
      if (keep && !link.told) {
        link.told = true;
        logger.log(`no route takes ${shownLink(url)}: it waits for one`);
      }
      return false;
    }

    logger.log(`handing out ${shownLink(url)} (${link.source})`);
    onHandOut?.({ source: link.source });

    for (const { pattern, fn, params } of routes) {
      const ctx = { ...link.from, url, ...read, pattern, params, source: link.source, handled: false };

      try {
        fn(ctx);
      } catch (e) {
        logger.error(`handler for "${pattern}" threw:`, e);
      }

      if (ctx.handled) {
        break;
      }
    }

    return true;
  }

  // The routes that fit, in the order they run: the brand's, then omega's own, and `*`
  // only when no other fits
  function routesFor(route) {
    const fitting = handlers
      .map((handler) => ({ ...handler, params: matchPattern(route, handler.pattern) }))
      .filter((handler) => handler.params);
    const named = fitting.filter((handler) => handler.pattern !== '*');

    return named.length > 0
      ? [...named.filter((handler) => !handler.builtin), ...named.filter((handler) => handler.builtin)]
      : fitting;
  }

  return { on, off, builtin, take, ready, dispatch, getColdStartUrl, getHandlers };
}

function urlOf({ url }) {
  return typeof url === 'function' ? url() : url;
}

/**
 * Read a link of the app's own: one of its types, or a page of the brand's host.
 *   mybrand://user/profile/42  -> route 'user/profile/42'
 *   https://mybrand.com/token  -> route 'token', the page's path
 *   https://owner.github.io/mybrand-web/token  -> route 'token' too, for a site under '/mybrand-web'
 * @param {string|null} url
 * @param {{schemes: string[], host: string, path: string}} own - what the target accepts
 * @returns {{scheme: string, route: string, query: object}|null} null for any other text
 */
function readLink(url, { schemes, host, path: sitePath = '' }) {
  let link;

  try {
    link = new URL(url);
    // One that cannot be decoded is no link either: a param of it would throw later
    decodeURIComponent(link.host + link.pathname);
  } catch (e) {
    return null;
  }

  const scheme = link.protocol.slice(0, -1);
  const isPage = PAGE_PROTOCOLS.includes(link.protocol) && link.hostname === host;

  if (!isPage && !schemes.some((own) => own.toLowerCase() === scheme)) {
    return null;
  }

  // A page beside the site's path is still one of the brand's host, by its whole path
  const page = isPage ? routeUnder(sitePath, link.pathname) : null;
  const path = (page ?? link.pathname).replace(/^\/+|\/+$/g, '');

  return {
    scheme,
    route: isPage ? path : [link.host, path].filter(Boolean).join('/'),
    query: Object.fromEntries(link.searchParams),
  };
}

// The params of a route that fits the pattern (`*` fits any), or null
function matchPattern(route, pattern) {
  if (pattern === '*') {
    return {};
  }

  const wanted = pattern.split('/');
  const given = route.split('/');

  if (wanted.length !== given.length) {
    return null;
  }

  const params = {};

  for (let i = 0; i < wanted.length; i += 1) {
    if (wanted[i].startsWith(':')) {
      params[wanted[i].slice(1)] = decodeURIComponent(given[i]);
    } else if (wanted[i] !== given[i]) {
      return null;
    }
  }

  return params;
}
