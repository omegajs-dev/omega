/**
 * The page half of the loading-complete suite: the loading state, read off the
 * two elements that carry it and put back on them.
 */

/** @returns {{loading: string|null, bodyBusy: string|null, htmlBusy: string|null}} */
export function read() {
  return {
    loading: document.documentElement.getAttribute('data-page-loading'),
    bodyBusy: document.body.getAttribute('aria-busy'),
    htmlBusy: document.documentElement.getAttribute('aria-busy'),
  };
}

/** The state the root layout renders a page in. */
export function setLoading() {
  document.documentElement.setAttribute('data-page-loading', 'true');
  document.body.setAttribute('aria-busy', 'true');
}
