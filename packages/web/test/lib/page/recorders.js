/** What the auth, checkout and confirmation pages' suites put in front of the real client, one home for all three. */
import omega from '@omega.js/web/runtime';

/**
 * Answer the client's one read of the account document, which is Firestore's, a cloud.
 * @param {() => Promise<object>} read - Called at each read; what it answers is the document.
 */
export function answerAccount(read) {
  omega.auth._getAccountData = read;
}

/**
 * Hear each bindings update the page publishes from now on, the update still made.
 * @param {string[]} roots - The root keys an update is heard for, any one of them.
 * @param {(data: object) => void} onPaint - Handed a copy of it.
 */
export function hearPaints(roots, onPaint) {
  const { update } = omega.bindings;
  omega.bindings.update = (data) => {
    if (roots.some((root) => data[root])) onPaint(JSON.parse(JSON.stringify(data)));
    update.call(omega.bindings, data);
  };
}
