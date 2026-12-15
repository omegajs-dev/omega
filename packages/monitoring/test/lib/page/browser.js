/**
 * What the browser suite runs inside its page. A rejection raised in the text of a
 * `call` reaches no listener in Chrome, so the raising is the bundle's own code.
 */

// The next event of <type> the page hears, kept off the browser's own report.
const heard = (type) => new Promise((resolve) => {
  window.addEventListener(type, (event) => {
    event.preventDefault();
    resolve();
  }, { once: true });
});

/** Raise an uncaught error, then a rejection nothing handles, and wait until the page has heard both. */
export async function raise() {
  const thrown = heard('error');
  setTimeout(() => { throw new Error('thrown early'); }, 0);
  await thrown;
  const rejected = heard('unhandledrejection');
  Promise.reject(new Error('rejected early'));
  await rejected;
}

/** What the early-error buffer holds, each entry its event's type and its error's message. */
export const held = () => window.__OMEGA_EARLY_ERRORS.map(({ type, error, reason }) => [type, (error ?? reason).message]);
