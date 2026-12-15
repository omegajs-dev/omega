// Main-process tests for `omega.request()`: the harmonized API fetch, built once
// on the instance through @omega.js/client's createRequest, the extension
// background's shape.
//
// The API is a real local HTTP server; the one seam is main's Firebase session
// (`omega.auth._firebaseAuth`), because a real signed-in session needs the auth
// emulator, which the e2e-desktop lane drives.

const http = require('http');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

// A local API that records what reaches it and answers `{ ok: true }`
async function startApi() {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, resolve));
  return { port: server.address().port, received, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe('omega.request (main)', () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('omega.request posts with the token omega.auth.getIdToken returns; signed out, getIdToken is null', step(async () => {
      const { applyEnv } = require('../../../dist/vendor/devkit/test/with-env.js');
      const auth = omega.auth;
      const api = await startApi();
      const savedFirebaseAuth = auth._firebaseAuth;

      try {
        auth._firebaseAuth = { currentUser: { getIdToken: async () => 'token-1' } };
        const signedIn = await auth.getIdToken();

        // The API base is read as the call starts: the local stack, here this server. Set once
        // and never put back: this app runs this one case.
        applyEnv({ OMEGA_HTTPS_PORT: undefined, OMEGA_HOSTING_PORT: String(api.port) });
        const answer = await omega.request('/notes', { method: 'POST', body: { text: 'hi' } });
        const received = api.received;

        auth._firebaseAuth = { currentUser: null };
        const noUser = await auth.getIdToken();
        auth._firebaseAuth = null;
        const noSession = await auth.getIdToken();
        return { signedIn, answer, received, noUser, noSession };
      } finally {
        auth._firebaseAuth = savedFirebaseAuth;
        await api.close();
      }
    }), ({ signedIn, answer, received, noUser, noSession }) => {
      assert.strictEqual(signedIn, 'token-1');
      assert.deepStrictEqual(answer, { ok: true });
      assert.deepStrictEqual(received, [{ method: 'POST', url: '/notes', authorization: 'Bearer token-1', body: '{"text":"hi"}' }]);
      assert.strictEqual(noUser, null);
      assert.strictEqual(noSession, null);
    });
  });
});
