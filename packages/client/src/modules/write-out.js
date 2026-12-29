/**
 * write-out: a value that comes in parts, its texts handed over bit by bit, so they seem to
 * come without a stop. The texts of an object are written one after the other, in the order in
 * which they stand, and what is new behind a text waits for it. All else is told whole.
 */

import { PART_SECONDS } from './background-job.js';
import { pageDocument } from './dom.js';
import { prefersReducedMotion } from './motion.js';

// What is still to write lasts a little longer than the wait for the next part, so the text
// never stands still before that one is there
const SPREAD_SECONDS = PART_SECONDS + 0.5;

// The least letters a second, so a short text does not creep
const SLOWEST = 60;

// The milliseconds between two steps
const STEP = 1000 / 30;

// Tells a text's signs as a person counts them: an emoji is several letters long. An older
// browser has none, and half an emoji may stand there for a moment
const SEGMENTER = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

/**
 * Write a growing value out.
 * @param {function(*): void} show - called with each new value on the way, never twice with the same
 * @returns {{ write: function(string): void, standAt: function(string): void, finish: function(): Promise<void>, stop: function(): void }}
 *   `write(json)` goes on to the newest part, `standAt(json)` shows one at once, `finish()` settles
 *   once the last word stands, and `stop()` ends it all, with nothing more to hear.
 */
export function createWriter(show) {
  // The part to write out, and what stands of it now. As JSON too, to tell whether they differ
  let part;
  let whole;
  let shown;
  let shownJson;

  let lettersPerSecond = SLOWEST;
  // The letters whose time has come: a step hands out whole signs, and the rest is kept
  let due = 0;
  let steppedAt = 0;
  let timer = null;
  let isStopped = false;
  let onLastWord = null;

  // A person who asked for no motion, or who is not looking, gets each part at once
  const isAtOnce = () => prefersReducedMotion() || Boolean(pageDocument()?.hidden);

  // Hand out some letters more, and tell what stands then
  function handOut(letters) {
    const { value, used } = grow(part, shown, letters);
    const json = JSON.stringify(value);

    if (json !== shownJson) {
      shown = value;
      shownJson = json;
      show(JSON.parse(json));
    }

    return used;
  }

  function step() {
    const now = Date.now();

    due += lettersPerSecond * Math.max(STEP, now - steppedAt) / 1000;
    steppedAt = now;
    due -= handOut(isAtOnce() ? Infinity : Math.floor(due));
    goOn();
  }

  // The next step, or the end of the part
  function goOn() {
    clearTimeout(timer);

    if (isStopped) {
      return;
    }

    if (shownJson !== whole) {
      timer = setTimeout(step, STEP);
    } else {
      onLastWord?.();
    }
  }

  function take(json) {
    part = JSON.parse(json);
    whole = JSON.stringify(part);
  }

  function standAt(json) {
    take(json);
    handOut(Infinity);
    goOn();
  }

  function write(json) {
    if (isAtOnce()) {
      standAt(json);
      return;
    }

    take(json);
    // What is no text stands at once, and a text that is another one now loses its end
    handOut(0);

    lettersPerSecond = Math.max(SLOWEST, grow(part, shown, Infinity).used / SPREAD_SECONDS);
    due = 0;
    steppedAt = Date.now();
    goOn();
  }

  return {
    write,
    standAt,
    finish: () => new Promise((resolve) => {
      onLastWord = resolve;

      if (shownJson === whole) {
        resolve();
      }
    }),
    stop() {
      isStopped = true;
      clearTimeout(timer);
    },
  };
}

/**
 * A part as far as it is written, some letters further than what stands. What stood somewhere
 * stays there: a text by the letters it shares with the new one, anything else as it is now.
 * What did not stand waits until every text ahead of it is whole.
 * @param {*} part - the whole part
 * @param {*} stood - what stands of the one before, or of this one. Undefined for nothing
 * @param {number} letters - how many more to hand out
 * @returns {{ value: *, used: number }} what stands then, undefined for nothing, and the letters it took
 */
function grow(part, stood, letters) {
  let left = letters;
  let used = 0;

  // Whether every text so far is whole
  let isReached = true;

  function growText(text, was) {
    const kept = sharedLength(typeof was === 'string' ? was : '', text);
    const end = isReached && left > 0 ? signAt(text, Math.min(text.length, kept + left)).end : kept;

    used += end - kept;
    left -= end - kept;
    isReached &&= end === text.length;

    return end > 0 || isReached || was !== undefined ? text.slice(0, end) : undefined;
  }

  // The items or fields that stand, or undefined when neither they nor what holds them does
  function growEach(value, was) {
    const grown = Object.entries(value)
      .map(([name, item]) => [name, growValue(item, isSameKind(value, was) && Object.prototype.hasOwnProperty.call(was, name) ? was[name] : undefined)])
      .filter(([, item]) => item !== undefined);

    return grown.length || isReached || was !== undefined ? grown : undefined;
  }

  function growValue(value, was) {
    if (typeof value === 'string') {
      return growText(value, was);
    }

    if (value !== null && typeof value === 'object') {
      const grown = growEach(value, was);

      return Array.isArray(value) ? grown?.map(([, item]) => item) : grown && Object.fromEntries(grown);
    }

    return isReached || was !== undefined ? value : undefined;
  }

  return { value: growValue(part, stood), used };
}

// Whether what stands is a list as the new one is, or an object as it is
function isSameKind(value, was) {
  return typeof was === 'object' && was !== null && Array.isArray(was) === Array.isArray(value);
}

// Where the sign starts and ends that a place lies in. A place between two signs is both
function signAt(text, place) {
  const sign = SEGMENTER?.segment(text).containing(place);

  return sign && sign.index < place ? { start: sign.index, end: sign.index + sign.segment.length } : { start: place, end: place };
}

// How many letters of what stands a new text begins with, in whole signs
function sharedLength(was, text) {
  if (text.startsWith(was)) {
    return was.length;
  }

  let length = 0;

  while (was[length] === text[length]) {
    length += 1;
  }

  return signAt(text, length).start;
}
