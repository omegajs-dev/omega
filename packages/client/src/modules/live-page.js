/**
 * live-page: the primitives a page that REFRESHES ITSELF needs.
 * - `swap(host, markup)` writes ONLY when the markup changed, so a tick never
 *   drops the focus, the scroll or an open `details`.
 * - `loading(message)` is the first paint, so a slow feed never looks empty.
 * - `createFeedPoller(options)` owns the feed table. A refresh that fails keeps
 *   the last good answer on screen, marked stale with the reason.
 *
 * Nothing here fetches: the poller takes an `omega.request`-shaped function
 * (resolves with the body, throws an Error carrying `.code`) as an ARGUMENT.
 */

import Utilities from './utilities.js';
import { pageDocument } from './dom.js';

// Escaping is utilities' job, never this module's. The helpers are pure — they
// touch no Omega instance state, so a standalone Utilities is the whole dependency.
const { escapeHTML } = new Utilities();

/** What swap last wrote into each host, keyed by the element itself. */
const written = new WeakMap();

/**
 * The markup a section shows while its feed has not answered yet.
 *
 * The theme's spinner, in the muted voice a "nothing here" line uses.
 *
 * @param {string} message - what is being read, in the page's own words
 * @returns {string} markup
 */
export function loading(message) {
  return `<div class="d-flex align-items-center gap-2 text-body-secondary">
  <span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>
  <span class="classy-micro" aria-live="polite">${escapeHTML(message)}</span>
</div>`;
}

/**
 * Write markup into a host, but only when it is not already there.
 *
 * It compares with what swap itself last wrote, NEVER with `host.innerHTML`: the
 * browser re-serializes what it parses, so every tick would count as a change.
 *
 * @param {{innerHTML: string}} host - the element to draw into
 * @param {string} markup - what the render produced this time
 * @returns {boolean} true when the DOM was written, for the caller's post-draw work
 */
export function swap(host, markup) {
  if (written.get(host) === markup) {
    return false;
  }

  written.set(host, markup);
  host.innerHTML = markup;

  return true;
}

/**
 * Boot a feed poller over a declared feed table. The cadence is its own, with no
 * option: it stops while the page is hidden and comes back with one immediate read.
 *
 * @param {object} options
 * @param {Object<string, {path: string, every: number, fresh?: string}>} options.feeds - each feed's
 *   path, re-read interval, and the cache-bypass path a user-triggered refresh uses
 * @param {(path: string) => Promise<any>} options.fetcher - `omega.request`-shaped: the body, or a throw
 * @param {() => void} [options.onChange] - called as each read starts and lands (the repaint moments)
 * @param {Document|null} [options.doc] - the page whose hidden state pauses it; the global one by default
 * @returns {{state: object, read: Function, readAll: Function, staleFeeds: Function, start: Function, stop: Function}}
 */
export function createFeedPoller(options) {
  if (typeof options.fetcher !== 'function') {
    throw new Error('createFeedPoller requires a fetcher');
  }

  const feeds = options.feeds || {};
  const names = Object.keys(feeds);
  const onChange = options.onChange || (() => {});

  // `pending` is how many reads are in flight, which a page's chrome draws its
  // spinner from: a refresh is visible while it happens, and the page under it
  // keeps showing the data it already has.
  const state = { feeds: {}, pending: 0, stamp: '' };

  let timers = [];
  let started = false;

  // The hidden-tab rule needs a document to read: a poller running where there
  // is none (the extension service worker the fetcher seam exists for) has no
  // tab that can be covered, and just keeps its cadence.
  const { doc: page = pageDocument() } = options;

  // The fetcher throws; a feed result never does. Every way a read can let a
  // page down lands in the same four-key shape, told apart by status and reason.
  const ask = async (path) => {
    try {
      return { ok: true, data: await options.fetcher(path), status: null, reason: null };
    } catch (error) {
      return { ok: false, data: null, status: error?.code ?? null, reason: error?.message || 'the read failed' };
    }
  };

  const read = async (name, fresh) => {
    const spec = feeds[name];
    if (!spec) {
      throw new Error(`createFeedPoller: no feed named "${name}"`);
    }

    state.pending += 1;
    onChange();

    const answer = await ask(fresh && spec.fresh ? spec.fresh : spec.path);
    const previous = state.feeds[name];
    state.pending -= 1;

    // A refresh that fails does not take the page down with it. The last good
    // answer stays on screen, marked stale so the chrome can say a feed is
    // unavailable — replacing a full board with an error line because one poll
    // missed is the "clearing to empty" this module exists to prevent.
    state.feeds[name] = !answer.ok && previous && previous.ok
      ? { ...previous, stale: answer.reason }
      : answer;
    state.stamp = `updated ${new Date().toLocaleTimeString()}`;
    onChange();
  };

  const readAll = (fresh) => Promise.all(names.map((name) => read(name, fresh)));

  /**
   * Every feed that is not currently telling the truth — one that failed
   * outright, and one showing a last-good answer behind a failed refresh.
   *
   * @returns {Array<{name: string, reason: string}>}
   */
  const staleFeeds = () => Object.entries(state.feeds)
    .filter(([, result]) => result && (!result.ok || result.stale))
    .map(([name, result]) => ({ name, reason: result.stale || result.reason }));

  const arm = () => {
    timers = names.map((name) => setInterval(() => { read(name, false); }, feeds[name].every));
  };

  const disarm = () => {
    timers.forEach((timer) => clearInterval(timer));
    timers = [];
  };

  // A covered TAB reads nothing, and gets ONE immediate read when it comes back,
  // since what it shows is as old as the time it spent covered. `hidden` on
  // purpose, never focus: an unfocused window on a second monitor is still being
  // WATCHED and keeps its cadence.
  const onVisibilityChange = () => {
    if (!started) {
      return;
    }

    if (page.hidden) {
      disarm();
      return;
    }

    // Armed already means this was not a return from hidden (a browser can say
    // "visible" to a page that never left), and there is nothing to catch up on.
    if (timers.length) {
      return;
    }

    readAll(false);
    arm();
  };

  const start = async () => {
    if (started) {
      return;
    }
    started = true;

    await readAll(false);

    // Armed AFTER the first pass so a slow first read is never overlapped by
    // its own timer. A stop() during that first pass flips `started` back off
    // before this line runs — arming anyway would leave intervals nothing can
    // ever clear, so the re-check is what makes stop() final.
    if (!started) {
      return;
    }

    page?.addEventListener('visibilitychange', onVisibilityChange);

    // A start in a tab that is ALREADY covered arms nothing: the listener above
    // is what gives the page its cadence when it comes into view.
    if (page?.hidden) {
      return;
    }

    arm();
  };

  const stop = () => {
    page?.removeEventListener('visibilitychange', onVisibilityChange);
    disarm();
    started = false;
  };

  return { state, read, readAll, staleFeeds, start, stop };
}
