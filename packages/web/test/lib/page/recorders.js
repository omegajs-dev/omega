/** What the auth, checkout and confirmation pages' suites put in front of the real client, one home for all three. */
import omega from '@omega.js/web/runtime';
import { settledDoc } from '../../../dist/vendor/devkit/test/settled-doc.js';

/**
 * Answer the client's listener on the account document, which is Firestore's, a cloud: once as it
 * starts, and once more at each `change()` while it is open.
 * @param {(uid: string) => Promise<object|null>} read - Called for each answer; what it answers is the document,
 *   laid over a settled one, or null for a document that is not there. It throws what Firestore would.
 * @returns {() => Promise<void>} `change`: the document has changed. It settles once the answer has landed.
 */
export function answerAccount(read) {
  let open = null;

  const answer = async (following) => {
    const landing = await read(following.uid).then(
      // An empty document stands for one that is not there
      (document) => ({ document: document === null ? {} : settledDoc(document) }),
      ({ code }) => (code === 'permission-denied' ? { denied: true } : { failed: true }),
    );
    // One that was stopped meanwhile is told nothing
    if (open === following) await following.land(landing);
  };

  omega.auth._followAccount = (uid, land) => {
    const following = { uid, land };
    open = following;
    answer(following);
    return () => { if (open === following) open = null; };
  };
  return async () => { if (open) await answer(open); };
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
