// The test app's main process on a normal run reaches no host but this machine,
// through Chromium's network stack or through Node's, as every Electron of the run.
// Chromium resolves a `.localhost` name to this machine by itself, so a refused one
// can only be the run's switch; `CONNECT_TRAP` can only be the run's connect trap,
// where an unresolved name would say so. An extended run reaches out: the cases skip there.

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

    test('Node\'s own fetch and https refuse a real host, and reach a local server', async () => {
      const http = require('node:http');
      const https = require('node:https');
      const server = http.createServer((request, response) => response.end('ok'));
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const viaFetch = await fetch('https://brand.invalid').then((response) => response.status, (error) => error.cause?.code);
        const viaHttps = await new Promise((resolve, reject) => {
          https.get('https://brand.invalid', (response) => resolve(response.statusCode)).on('error', reject);
        }).catch((error) => error.code);
        const machine = await fetch(`http://127.0.0.1:${server.address().port}/`);
        await machine.text();
        return { viaFetch, viaHttps, machine: machine.status };
      } finally {
        server.close();
        server.closeAllConnections();
      }
    }, (value) => assert.deepStrictEqual(value, { viaFetch: 'CONNECT_TRAP', viaHttps: 'CONNECT_TRAP', machine: 200 }));
  });
});
