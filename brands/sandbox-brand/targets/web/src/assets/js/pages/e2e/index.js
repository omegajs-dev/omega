/**
 * The `window.__omega` hook surface the sandbox brand's cross-stack e2e lane
 * drives (test/e2e/cross-stack.serial.test.js), bound to /e2e by the page-asset key:
 * nothing declares it.
 *
 * It hangs off the REAL client the framework boots (`bootPage` awaits the main
 * boot first, so a dev build is already on the emulator suite), so the cases
 * prove the product's own boot rather than a fixture's.
 *
 * The hooks are THIN on purpose: one client call each, no logic of their own.
 * A step that fails must indict the stack, never this file.
 */

// Libraries
import omega from '@omega.js/web/runtime';
import { loadCharts, chart } from '__main_assets__/js/libs/charts.js';

// What the sign-up form's two boxes send (core's js/libs/auth/terms.js): the terms, and no mails
const SIGNUP_TICKS = {
  source: 'signup',
  legal: { granted: true, text: 'I agree to the Terms of Service and Privacy Policy.' },
  marketing: { granted: false, text: 'I agree to receive product updates, newsletters, and other marketing communications.' },
};

function setStatus(text) {
  const element = document.getElementById('status');
  if (element) {
    element.textContent = text;
  }
}

/**
 * A fresh auth state ({ user, denied }): each call re-reads the account through
 * `omega.auth.reload()`, which is how the lane observes the user doc
 * @omega.js/backend's auth onCreate trigger and the webhooks write.
 */
const authState = () => omega.auth.reload();

/**
 * Draw one of each chart kind the framework's helper draws and report what
 * actually landed in the slot. The helper mounts an SVG host, so the
 * claim is MARKS with real geometry: node compiles a scene, but only a real
 * browser lays a host out, measures its guides and paints the result — and
 * "`chart` returned a host" is not the same claim as "a chart drew".
 */
async function drawCharts() {
  const box = document.createElement('div');
  box.id = 'chart-probe';
  document.body.appendChild(box);

  if (!await loadCharts()) {
    return { loaded: false };
  }

  const labels = ['Mon', 'Tue', 'Wed'];
  const values = [3, 7, 5];
  const samples = {
    bar: { labels, values, label: 'Signups' },
    stacked: { labels, series: [{ label: 'A', values }, { label: 'B', values: [1, 2, 3] }] },
    doughnut: { labels, values, colors: ['var(--omega-ok)', 'var(--omega-warn)', 'var(--omega-danger)'] },
    line: { labels, series: [{ label: 'A', values }] },
  };

  const drew = {};
  for (const [name, data] of Object.entries(samples)) {
    const id = `chart-probe-${name}`;
    const slot = document.createElement('div');
    slot.style.cssText = 'position: relative; width: 400px; height: 200px;';
    slot.innerHTML = `<div id="${id}" style="height: 100%;"></div>`;
    box.appendChild(slot);

    const host = chart(id, name, data);
    // A mark the reader can see: a rect/path/circle the browser gives a real
    // box. An empty axis pair, or a bar of zero width, counts for nothing.
    const marks = [...document.getElementById(id).querySelectorAll('rect, path, circle')]
      .filter((node) => {
        const bounds = node.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
      }).length;

    drew[name] = { built: Boolean(host), marks };
  }

  return { loaded: true, drew };
}

// Hung at IMPORT time, before the boot handshake resolves, so the lane always
// finds the object: a client that fails to initialize never reaches the default
// export below, and `isReady` staying false with the boot's own
// `Page module error:` line in page.log is the diagnosis.
window.__omega = {
  isReady: false,
  drawCharts,

  // Page-side in the real stack too: a page makes the Firebase auth user (core's own
  // `js/libs/auth/email.js`), and @omega.js/backend's onCreate trigger its Firestore doc.
  // No form here, so the hook sends the ticks of one: without them the page guard leaves
  // for /agree, as it does with anybody who has not agreed.
  async signUp(email, password) {
    const { createUserWithEmailAndPassword } = await import('@firebase/auth');
    const { user: { uid } } = await createUserWithEmailAndPassword(omega.firebaseAuth, email, password);

    // Sent as the new account's state is heard, which makes it the one request of that state:
    // the client sends its own, with no ticks, only after every listener has heard
    await new Promise((resolve, reject) => {
      const stop = omega.auth.listen({ saved: false }, ({ user }) => {
        if (user.uid === uid) {
          stop();
          omega.auth.sendActivity({ consent: SIGNUP_TICKS }).then(resolve, reject);
        }
      });
    });

    return uid;
  },
  signIn(email, password) {
    return omega.auth.signInWithEmailAndPassword(email, password)
      .then((user) => user.uid);
  },
  // Persona signin for the lifecycle steps: the lane mints a custom token for a
  // seeded persona (admin SDK) and signs the browser in as them — the same
  // client method the real site's ?authCustomToken= param uses.
  signInWithCustomToken(token) {
    return omega.auth.signInWithCustomToken(token)
      .then((user) => user.uid);
  },
  getIdToken() {
    return omega.auth.getIdToken();
  },
  // Authenticated backend call, as a real page makes it. The base URL comes from
  // the client's own getApiUrl, so a BUMPED emulator port is exercised too.
  // Errors come back as plain text (the backend's wire contract), successes as
  // JSON: both are surfaced so steps can assert on either.
  api(method, route, body) {
    return omega.auth.getIdToken()
      .then((token) => fetch(`${omega.getApiUrl()}/omega/${route}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      }))
      .then((response) => response.text().then((text) => {
        let json = null;
        try { json = JSON.parse(text); } catch (error) { /* plain-text error body */ }
        return { ok: response.ok, status: response.status, json, text };
      }));
  },
  signOut() {
    return omega.auth.signOut();
  },
  currentUser() {
    return omega.auth.user;
  },
  authState,
};

// Module
export default () => {
  window.__omega.isReady = true;
  setStatus('ready');
};
