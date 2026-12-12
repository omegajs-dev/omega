// Main-process tests for the harness CDP endpoint: the harness main entry
// appends --remote-debugging-port=0 at require time and publishes the resolved
// port as process.env.OMEGA_CDP_PORT before suites run, so consumer suites can
// drive real browser automation (playwright-core connectOverCDP) against the
// harness Electron itself.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('harness CDP endpoint (main)', () => {
  inApp('main', ({ test, steps }) => {
    const step = steps();
    let port;

    test('remote-debugging-port switch is set on the harness', step(() => {
      const { app } = require('electron');
      return app.commandLine.hasSwitch('remote-debugging-port');
    }), (value) => assert.strictEqual(value, true));

    test('OMEGA_CDP_PORT is published with the resolved (non-zero) port', step(() => {
      port = Number(process.env.OMEGA_CDP_PORT);
      return { integer: Number.isInteger(port), positive: port > 0 };
    }), ({ integer, positive }) => {
      assert.strictEqual(integer, true);
      assert.strictEqual(positive, true);
    });

    test('the endpoint is live: /json/version serves a webSocketDebuggerUrl', step(async () => {
      const http = require('http');
      const body = await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/json/version' }, (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => resolve(data));
        });
        // The case's own limit bounds a request that never answers.
        req.on('error', reject);
      });
      return JSON.parse(body).webSocketDebuggerUrl;
    }), (url) => {
      assert.strictEqual(typeof url, 'string');
      assert.strictEqual(url.startsWith('ws://'), true);
    });
  });
});
