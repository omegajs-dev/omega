/**
 * `freePort()` from the door answers a loopback port nothing listens on, so a
 * suite's own server can bind it at once.
 */
const assert = require('node:assert/strict');
const net = require('node:net');
const { describe, test, freePort } = require('@omega.js/devkit/test');

describe('freePort', () => {
  test('answers a port a server can bind on 127.0.0.1 right away', async (t) => {
    const port = await freePort();
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536, `not a port: ${port}`);

    const server = net.createServer();
    t.after(() => server.close());
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    assert.strictEqual(server.address().port, port);
  });
});
