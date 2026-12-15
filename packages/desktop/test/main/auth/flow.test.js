// Main-process tests for lib/auth-flow.js: the openAuthFlow() sign-in round trip.
// The dev loopback listener is REAL (http server on 127.0.0.1, real GETs simulate the
// browser's redirect back) and so is the window it surfaces. shell.openExternal is swapped
// for a recorder of the addresses the flow opens, and auth.handleToken is stubbed: it signs
// in against the auth emulator, which the e2e desktop lane drives.

const http = require('http');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

// Minimal GET helper: resolves { status, body }.
function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

// Stub the externals for one test body. Returns { opened, tokens, restore }.
// The baked `dev` block is staged too: getWebsiteUrl() answers from the dev map a
// build bakes, and the harness's src/defaults config has no build behind it.
function stubExternals(omega) {
  const electron = require('electron');
  const { CLASSIC_PORTS } = require('../../../dist/vendor/config/index.js');
  const opened = [];
  const tokens = [];
  const origOpen = electron.shell.openExternal;
  const origHandle = omega.auth.handleToken;
  const origDev = omega.config.dev;
  electron.shell.openExternal = async (url) => { opened.push(url); };
  omega.auth.handleToken = (t) => { tokens.push(t); };
  omega.config.dev = { ports: { ...CLASSIC_PORTS } };
  return {
    opened,
    tokens,
    restore() {
      electron.shell.openExternal = origOpen;
      omega.auth.handleToken = origHandle;
      if (origDev !== undefined) omega.config.dev = origDev; else delete omega.config.dev;
      omega.authFlow.cancel();
    },
  };
}

// Whether a GET to `url` is refused (nothing listening there).
const refusedAt = (url) => get(url).then(() => false, () => true);

describe('auth-flow (main)', () => {
  inApp('main', ({ test, steps, waitFor, omega }) => {
    const step = steps();

    test('initialize ran during boot', step(() => {
      return omega.authFlow._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('dev open(): binds a loopback listener and opens the chain ending at it', step(async () => {
      const stubs = stubExternals(omega);
      try {
        const { url, port } = await omega.openAuthFlow();

        // Decompose: /signin → /token → http://127.0.0.1:<port>/auth/token?state=<nonce>
        const signin = new URL(url);
        const tokenUrl = new URL(signin.searchParams.get('returnUrl'));
        const returnUrl = new URL(tokenUrl.searchParams.get('returnUrl'));
        return {
          url,
          port,
          opened: stubs.opened[0],
          signinPath: signin.pathname,
          tokenPath: tokenUrl.pathname,
          returnHost: returnUrl.hostname,
          returnPort: Number(returnUrl.port),
          returnPath: returnUrl.pathname,
          state: returnUrl.searchParams.get('state'),
          nonce: omega.authFlow._pending.nonce,
        };
      } finally {
        stubs.restore();
      }
    }), ({ url, port, opened, signinPath, tokenPath, returnHost, returnPort, returnPath, state, nonce }) => {
      assert.strictEqual(typeof port, 'number');
      assert.strictEqual(opened, url);
      assert.strictEqual(signinPath, '/signin');
      assert.strictEqual(tokenPath, '/token');
      assert.strictEqual(returnHost, '127.0.0.1');
      assert.strictEqual(returnPort, port);
      assert.strictEqual(returnPath, '/auth/token');
      assert.strictEqual(state, nonce);
    });

    test('valid browser return: 200 page, token → handleToken, listener torn down, app surfaced', step(async () => {
      const stubs = stubExternals(omega);
      const win = await omega.windows.create('main', { show: false });
      try {
        const { port } = await omega.openAuthFlow();
        const nonce = omega.authFlow._pending.nonce;
        const hidden = !win.isVisible();

        const res = await get(`http://127.0.0.1:${port}/auth/token?authToken=TOK-1&state=${nonce}`);
        const returned = { status: res.status, body: res.body, tokens: [...stubs.tokens], surfaced: [hidden, win.isVisible()] };

        // One-shot: the listener is gone.
        const pending = omega.authFlow._pending;
        const refused = await refusedAt(`http://127.0.0.1:${port}/auth/token?authToken=x&state=${nonce}`);
        return { returned, pending, refused };
      } finally {
        win.destroy();
        stubs.restore();
      }
    }), ({ returned, pending, refused }) => {
      assert.strictEqual(returned.status, 200);
      assert.match(returned.body, /Signed in/);
      assert.deepStrictEqual(returned.tokens, ['TOK-1']);
      assert.deepStrictEqual(returned.surfaced, [true, true]);
      assert.strictEqual(pending, null);
      assert.strictEqual(refused, true);
    });

    test('bad state or missing token: 400, no handleToken, listener SURVIVES for the real return', step(async () => {
      const stubs = stubExternals(omega);
      try {
        const { port } = await omega.openAuthFlow();
        const nonce = omega.authFlow._pending.nonce;

        const bad1 = await get(`http://127.0.0.1:${port}/auth/token?authToken=EVIL&state=wrong`);
        const bad2 = await get(`http://127.0.0.1:${port}/auth/token?state=${nonce}`);
        const lost = await get(`http://127.0.0.1:${port}/favicon.ico`);
        const tokensAfterBad = [...stubs.tokens];

        // The legitimate return still lands.
        const ok = await get(`http://127.0.0.1:${port}/auth/token?authToken=TOK-2&state=${nonce}`);
        return {
          bad1: bad1.status, bad2: bad2.status, lost: lost.status, tokensAfterBad, ok: ok.status, tokens: stubs.tokens,
        };
      } finally {
        stubs.restore();
      }
    }), ({ bad1, bad2, lost, tokensAfterBad, ok, tokens }) => {
      assert.strictEqual(bad1, 400);
      assert.strictEqual(bad2, 400);
      assert.strictEqual(lost, 404);
      assert.deepStrictEqual(tokensAfterBad, []);
      assert.strictEqual(ok, 200);
      assert.deepStrictEqual(tokens, ['TOK-2']);
    });

    test('a new open() supersedes the previous listener (single-flight)', step(async () => {
      const stubs = stubExternals(omega);
      try {
        const first = await omega.openAuthFlow();
        const second = await omega.openAuthFlow();

        // The first port stops answering (unless the OS re-issued the same port to the
        // second listener, in which case the nonce changed anyway).
        const samePort = first.port === second.port;
        const refused = samePort ? null : await refusedAt(`http://127.0.0.1:${first.port}/auth/token`);
        return { samePort, refused, pendingPort: omega.authFlow._pending.port, secondPort: second.port };
      } finally {
        stubs.restore();
      }
    }), ({ samePort, refused, pendingPort, secondPort }) => {
      if (!samePort) {
        assert.strictEqual(refused, true);
      }
      assert.strictEqual(pendingPort, secondPort);
    });

    test('timeout tears the listener down; cancel() is idempotent', step(async () => {
      const stubs = stubExternals(omega);
      try {
        const { port } = await omega.openAuthFlow({ timeoutMs: 50 });
        const pendingPort = omega.authFlow._pending.port;
        await waitFor(() => omega.authFlow._pending === null, { timeout: 1000 });
        const pending = omega.authFlow._pending;
        omega.authFlow.cancel();
        omega.authFlow.cancel();
        return { port, pendingPort, pending };
      } finally {
        stubs.restore();
      }
    }), ({ port, pendingPort, pending }) => {
      assert.strictEqual(pendingPort, port);
      assert.strictEqual(pending, null);
    });

    test('production open(): plain external open of getAuthUrl(), no listener', step(async () => {
      const stubs = stubExternals(omega);
      const origIsProd = omega.isProduction;
      omega.config.brand = omega.config.brand || {};
      const origUrl = omega.config.brand.url;
      omega.isProduction = () => true;
      omega.config.brand.url = 'https://example.com';
      try {
        const { url, port } = await omega.openAuthFlow();
        // Prod URL must ride the custom scheme, not a loopback return.
        const signin = new URL(url);
        const tokenUrl = new URL(signin.searchParams.get('returnUrl'));
        return {
          portType: typeof port,
          pending: omega.authFlow._pending,
          url,
          opened: stubs.opened[0],
          finalHop: tokenUrl.searchParams.get('returnUrl'),
          schemeHop: `${omega.config.brand.id}://auth/token`,
        };
      } finally {
        omega.isProduction = origIsProd;
        if (origUrl !== undefined) omega.config.brand.url = origUrl; else delete omega.config.brand.url;
        stubs.restore();
      }
    }), ({ portType, pending, url, opened, finalHop, schemeHop }) => {
      assert.strictEqual(portType, 'undefined');
      assert.strictEqual(pending, null);
      assert.strictEqual(opened, url);
      assert.strictEqual(finalHop, schemeHop);
    });
  });
});
