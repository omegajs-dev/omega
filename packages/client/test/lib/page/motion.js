/**
 * What the motion suite runs inside its page: a log of what the engine does to
 * its canvas and asks of the browser, each call still made.
 */
import { callsOf, until, turn } from './watch.js';

export { callsOf, until, turn };

/** <count> animation frames drawn, and the work due behind the last of them. */
export async function frames(count = 1) {
  for (let drawn = 0; drawn < count; drawn += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
  await turn();
}

/**
 * Record a dotfield from before its scan: the moment first paint settles, each grid
 * painted with the CSS handoff stamp as it stood, and the colour of the last dot.
 * @param {Element} $field - The `[data-omega-dotfield]` element.
 * @returns {{log: object[], dots: () => number, colour: () => string, frames: Array}} `frames` holds each frame asked for.
 */
export function watchField($field) {
  const log = [];
  const note = (at) => log.push({ at, stamped: $field.dataset.omegaDotfieldReady ?? null });
  const colours = [];

  const idle = window.requestIdleCallback;
  if (idle) {
    window.requestIdleCallback = (fn, options) => {
      note('idle asked');
      return idle.call(window, (deadline) => {
        note('settled');
        fn(deadline);
      }, options);
    };
  }

  const { clearRect, fill } = CanvasRenderingContext2D.prototype;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    note('grid');
    return clearRect.apply(this, args);
  };
  CanvasRenderingContext2D.prototype.fill = function (...args) {
    colours.push(this.fillStyle);
    return fill.apply(this, args);
  };

  return { log, dots: () => colours.length, colour: () => colours.at(-1), frames: callsOf(window, 'requestAnimationFrame') };
}

/** How many grids <log> holds. */
export const grids = (log) => log.filter(({ at }) => at === 'grid').length;

/** Write <html> into the page as a document that stays `loading` until `document.close()`. */
export function stillLoading(html) {
  document.open();
  document.write(html);
}

/** A video that really plays, from a canvas of its own, in the `<video>` already on the page. */
export async function playing() {
  const $video = document.querySelector('video');
  const $canvas = document.createElement('canvas');
  const ctx = $canvas.getContext('2d');
  $video.srcObject = $canvas.captureStream();
  const started = $video.play();
  // A stream sends its first picture once something is drawn
  ctx.fillRect(0, 0, 10, 10);
  await started;
  return $video;
}

/** The state of the page's video a visitor can tell. */
export function videoState() {
  const $video = document.querySelector('video');
  return { paused: $video.paused, autoplay: $video.autoplay, attribute: $video.hasAttribute('autoplay'), controls: $video.controls };
}
