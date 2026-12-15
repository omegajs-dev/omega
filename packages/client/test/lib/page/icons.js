/** What the icon suite runs inside its page: the transport a renderer is handed, and what its elements hold. */

export const RAW_SVG = '<svg viewBox="0 0 512 512"><path d="M0 0h512v512H0z"/></svg>';

/**
 * The injected transport `(name, style) => svg`, keeping what it was asked for.
 * @param {(key: string) => string|null|Promise<string|null>} [answer] - The SVG of `style/name`.
 * @returns {{calls: string[], resolve: Function}}
 */
export function transport(answer = () => RAW_SVG) {
  const calls = [];
  const resolve = async (name, style) => {
    calls.push(`${style}/${name}`);
    return answer(`${style}/${name}`);
  };
  return { calls, resolve };
}

/** A transport whose answers wait until the case opens each by its key. */
export function heldTransport() {
  const gates = new Map();
  const { calls, resolve } = transport((key) => new Promise((open) => { gates.set(key, open); }));
  return { calls, resolve, open: (key) => gates.get(key)(RAW_SVG) };
}

/** Each icon element of the page: the icon it is marked with, and whether an SVG is in it. */
export const icons = () => Array.from(document.querySelectorAll('i'), ($icon) => ({
  marked: $icon.dataset.omegaFa ?? null,
  drawn: $icon.querySelector('svg') !== null,
}));
