/**
 * push-question: the browser's question about notifications and the person at it, in place of
 * `Notification.requestPermission`: no headless browser shows one, and nobody sits there to
 * answer. A page module: a case loads it into its page by file, and it changes that page alone.
 */

let asked = 0;
let settle = null;

/** End a question as the browser does: a yes or a no holds from then on, and a closed one (`default`) changes nothing. */
function end(said) {
  if (said === 'error') throw new TypeError('The browser could not ask');
  if (said !== 'default') Object.defineProperty(Notification, 'permission', { configurable: true, get: () => said });
  return said;
}

/**
 * Put it in the page.
 * @param {object} [options]
 * @param {string|null} [options.says] - What each question ends with at once: `granted`, `denied`, `default` for one the
 *   person closes, or `error` for a call that fails. Null leaves it standing until `answer`.
 * @param {() => void} [options.onAsked] - Told of each question as it comes up.
 */
function standIn({ says = 'default', onAsked = () => {} } = {}) {
  Notification.requestPermission = async () => {
    asked += 1;
    onAsked();
    return end(says ?? await new Promise((resolve) => { settle = resolve; }));
  };
}

/** End the question that stands, with one of the words `says` takes. */
const answer = (said) => settle(said);

/** How often this page asked. */
const timesAsked = () => asked;

module.exports = { standIn, answer, timesAsked };
