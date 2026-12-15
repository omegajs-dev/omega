/**
 * The srcset candidate parser for the BROWSER, bundled into the page's ESM bundle.
 *
 * ⚠️ FORMAT TWIN of the build-time `packages/web/src/srcset.js`, a CJS node
 * module: a change to how a candidate is parsed belongs in BOTH files.
 *
 * NEVER split a srcset on commas: a URL is a run of NON-WHITESPACE characters and
 * may hold commas (a `data:` payload, a `?w=100,200` query). A candidate ends at
 * the comma that trails its URL or its descriptor list.
 */

/**
 * Rewrite every candidate URL in a srcset value, keeping the descriptors and
 * the `, ` separator.
 * @param {string} value - srcset attribute value
 * @param {Function} mapUrl - (url: string) → string, the caller's URL rewrite
 * @returns {string}
 */
export function mapSrcset(value, mapUrl) {
  const input = String(value);
  const candidates = [];
  let i = 0;

  while (i < input.length) {
    // Leading whitespace and the empty candidates a stray comma leaves behind
    while (i < input.length && /[\s,]/.test(input[i])) i++;
    if (i >= input.length) break;

    const urlStart = i;
    while (i < input.length && !/\s/.test(input[i])) i++;
    const url = input.slice(urlStart, i);

    // A URL ending in commas IS the boundary (the descriptor-less form) —
    // strip them and the candidate is done; otherwise the descriptors run to
    // the next comma outside a parenthesized group.
    if (url.endsWith(',')) {
      candidates.push({ url: url.replace(/,+$/, ''), descriptor: '' });
      continue;
    }

    const descriptorStart = i;
    let depth = 0;
    while (i < input.length) {
      const char = input[i];
      if (char === '(') depth++;
      else if (char === ')') depth = Math.max(0, depth - 1);
      else if (char === ',' && depth === 0) break;
      i++;
    }

    candidates.push({ url, descriptor: input.slice(descriptorStart, i).trim() });
    i++; // the boundary comma
  }

  return candidates
    .map(({ url, descriptor }) => [mapUrl(url), ...(descriptor ? [descriptor] : [])].join(' '))
    .join(', ');
}
