/**
 * An ephemeral loopback port the OS considers free, for a suite that starts a
 * local server of its own.
 */
const net = require('node:net');

/** @returns {Promise<number>} A port nothing listens on right now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

module.exports = { freePort };
