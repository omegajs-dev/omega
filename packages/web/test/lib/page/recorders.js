/** What the page suites put in front of the real client and of the console, one home for them all. */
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

const textOf = (value) => {
  if (value instanceof Error) return `${value.stack} ${value.cause ? textOf(value.cause) : ''}`;
  try {
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  } catch (error) {
    return String(value);
  }
};

/**
 * Hear each console line from now on, the line still printed.
 * @param {string[]} lines - Takes each one: an object written out, an error's causes included.
 * @param {string[]} [methods] - The console's methods it hears, all five unless named.
 */
export function hearConsole(lines, methods = ['log', 'info', 'warn', 'error', 'debug']) {
  methods.forEach((method) => {
    const print = console[method];
    console[method] = (...args) => {
      lines.push(args.map(textOf).join(' '));
      print.apply(console, args);
    };
  });
}

/**
 * Hear each error handed to error reporting from now on, the capture still made.
 * @param {(error: Error) => void} onCapture - Handed the error itself.
 */
export function hearCaptures(onCapture) {
  const { captureException } = omega.sentry;
  omega.sentry.captureException = (error, context) => {
    onCapture(error);
    return captureException.call(omega.sentry, error, context);
  };
}

/** All an error holds, as one text: its message, its stack and each field on it, its causes the same way. */
export const wholeOf = (error) => JSON.stringify(error, (key, value) => (
  value instanceof Error ? Object.fromEntries(Object.getOwnPropertyNames(value).map((name) => [name, value[name]])) : value
));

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
