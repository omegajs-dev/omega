/** What the verts suite runs inside its page: the frame a host holds, and what its units and messages were. */
import { callsOf, until, turn } from './watch.js';

export { callsOf, until, turn };

/** The page's host, or the one <selector> names. */
export const host = (selector = '#host') => document.querySelector(selector);

/** A host's frame as plain JSON, null when it holds none. */
export function frame($host = host()) {
  const $iframe = $host.querySelector('iframe');
  if (!$iframe) return null;
  const attributes = Object.fromEntries(Array.from($iframe.attributes, ({ name, value }) => [name, value]));
  return { className: $iframe.className, height: $iframe.style.height, src: $iframe.src, srcdoc: $iframe.srcdoc, attributes };
}

/** Every message the page hears from now on. */
export function heard() {
  const messages = [];
  window.addEventListener('message', ({ data, origin }) => messages.push({ data, origin }));
  return messages;
}

/** The callbacks a host page hands a unit, each call kept as `[name, detail]` in order. */
export function callbacks() {
  const calls = [];
  const named = (name) => (detail) => calls.push([name, detail]);
  return { calls, onFill: named('fill'), onNoFill: named('no-fill'), onPromo: named('promo'), onClick: named('click') };
}

/** Two frames drawn, so every observer due has been told. */
export const drawn = () => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)));
});
