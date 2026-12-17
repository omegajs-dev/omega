// The test app's main process on a normal run resolves no host but this machine
// through Chromium's network stack, as every Electron of the run does. Chromium
// resolves a `.localhost` name to this machine by itself, so a refused one can only
// be the run's switch. An extended run's reaches out, so the case skips there.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('main: no host but this machine on a normal run', { skip: process.env.TEST_EXTENDED_MODE ? 'extended mode reaches real hosts' : false }, () => {
  inApp('main', ({ test }) => {
    test('net.fetch refuses a .localhost name the server never hears, and reaches 127.0.0.1', async () => {
      const http = require('node:http');
      const { net } = require('electron');
      const heard = [];
      const server = http.createServer((request, response) => {
        heard.push(request.url);
        response.end('ok');
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      try {
        const brand = await net.fetch(`http://brand.localhost:${port}/from-brand`, { cache: 'no-store' })
          .then((response) => ({ status: response.status }), (error) => ({ rejected: error.message }));
        const machine = await net.fetch(`http://127.0.0.1:${port}/from-machine`, { cache: 'no-store' });
        await machine.text();
        return { brand, machine: machine.status, heard };
      } finally {
        server.close();
        server.closeAllConnections();
      }
    }, (value) => assert.deepStrictEqual(value, {
      brand: { rejected: 'net::ERR_NAME_NOT_RESOLVED' },
      machine: 200,
      heard: ['/from-machine'],
    }));
  });
});
