/**
 * The page half of analytics/consent/gating: which provider scripts were put in
 * the page, and what each provider's queue holds for the script that drains it.
 */

// The address of every script added to the page, in order, one that failed and went included.
const injected = [];

new MutationObserver((records) => {
  for (const { addedNodes } of records) {
    injected.push(...[...addedNodes].filter((node) => node.tagName === 'SCRIPT' && node.src).map((node) => node.src));
  }
}).observe(document, { childList: true, subtree: true });

// A queue as plain lists: gtag's and Meta's hold `arguments` objects, as the vendor snippets push them.
const listed = (queue) => JSON.parse(JSON.stringify([...queue].map((entry) => Array.from(entry))));

/** What the page was given so far; `dataLayer` is null where no gtag queue was installed. */
export async function read() {
  // The observer hears of an addition in a microtask.
  await Promise.resolve();

  return {
    injected,
    dataLayer: window.dataLayer ? listed(window.dataLayer) : null,
    meta: listed(window.fbq?.queue ?? []),
    tiktok: listed(window.ttq ?? []),
  };
}
