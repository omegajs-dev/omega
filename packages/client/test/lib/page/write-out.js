/**
 * What the suites of a job's text run inside their page: the display's frames and the page's
 * clock moved by hand, so a text that is written out over seconds is looked at sign by sign.
 */
import { until, turn } from './watch.js';

export { until, turn };

const FRAME_MS = 1000 / 60;

/**
 * Take the page's clock, its timers and the display's frames, which nothing else in the page needs from here on.
 * @returns {{run: (ms: number) => void}} `run` lets that much time pass, a frame drawn every sixtieth of a second.
 */
export function clockByHand() {
  let now = 1000;
  let handed = 0;
  const frames = new Map();
  const timers = new Map();
  const keep = (map, entry) => {
    handed += 1;
    map.set(handed, entry);
    return handed;
  };

  performance.now = () => now;
  Date.now = () => now;
  window.requestAnimationFrame = (fn) => keep(frames, fn);
  window.cancelAnimationFrame = (id) => frames.delete(id);
  window.setTimeout = (fn, ms = 0, ...args) => keep(timers, { fn: () => fn(...args), at: now + ms });
  window.setInterval = (fn, ms, ...args) => keep(timers, { fn: () => fn(...args), at: now + ms, every: ms });
  window.clearTimeout = (id) => timers.delete(id);
  window.clearInterval = window.clearTimeout;

  return {
    run(ms) {
      for (const end = now + ms; now < end;) {
        now = Math.min(now + FRAME_MS, end);
        for (const [id, timer] of [...timers].filter(([, { at }]) => at <= now)) {
          if (timer.every) timer.at += timer.every;
          else timers.delete(id);
          timer.fn();
        }
        const drawn = [...frames.values()];
        frames.clear();
        drawn.forEach((fn) => fn(now));
      }
    },
  };
}

/**
 * The two callbacks a page gives for a job, and what each heard, in order.
 * @returns {{heard: {states: object[], errors: object[]}, onState: Function, onError: Function, onTold: Function}}
 *   `onTold` is called with each state as it is told, in the same task.
 */
export function listener() {
  const heard = { states: [], errors: [] };
  const told = {
    heard,
    onState(state) {
      heard.states.push(structuredClone(state));
      told.onTold(state);
    },
    onError: ({ code, message }) => heard.errors.push({ code, message }),
    onTold: () => {},
  };

  return told;
}

// How a page puts a call off, each with what takes it back.
const LATER = { setTimeout: 'clearTimeout', setInterval: 'clearInterval', requestAnimationFrame: 'cancelAnimationFrame' };

/**
 * Hold a text that is written out as its first signs come, until it is let go: no busy page stands still
 * half way on demand. Firestore's own calls run on, or nothing would arrive meanwhile, and the writer's
 * are known by this: one is put off in the task that has just told a text, and each later one waits as long.
 * @param {object} told - The page's listener().
 * @returns {{standing: Promise<void>, release: () => void}} `standing` settles once the text is held.
 */
export function holdAtFirstSigns(told) {
  const { promise: standing, resolve: stand } = Promise.withResolvers();
  const held = new Map();
  let isTelling = false;
  let writers = null;
  let isHeld = true;

  told.onTold = ({ progress }) => {
    isTelling = Boolean(progress);
    queueMicrotask(() => { isTelling = false; });
  };

  for (const [later, takeBack] of Object.entries(LATER)) {
    const [arm, disarm] = [window[later].bind(window), window[takeBack].bind(window)];

    window[later] = (fn, ms, ...args) => {
      const how = `${later} ${ms}`;
      if (isTelling && writers === null) {
        writers = how;
        stand();
      }
      const id = arm((...now) => {
        const call = () => fn(...(args.length > 0 ? args : now));
        if (isHeld && how === writers) held.set(`${later} ${id}`, call);
        else call();
      }, ms);
      return id;
    };
    window[takeBack] = (id) => {
      held.delete(`${later} ${id}`);
      disarm(id);
    };
  }

  return {
    standing,
    release() {
      isHeld = false;
      const calls = [...held.values()];
      held.clear();
      calls.forEach((call) => call());
    },
  };
}
