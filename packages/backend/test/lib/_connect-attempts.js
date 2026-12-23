/**
 * The connect trap armed in a runner suite's process, with every connect and
 * lookup the process makes recorded until the case ends, so a case can prove
 * nothing went out.
 */
const net = require('node:net');
const dns = require('node:dns');
const connectTrap = require('../../dist/vendor/devkit/test/connect-trap.js');

/**
 * Arm the connect trap, and record every connect and lookup this process makes
 * from now to the case's end.
 * @param {object} t - The case
 * @returns {string[]} What was attempted, one line each
 */
function recordAttempts(t) {
  connectTrap.install();
  const attempts = [];
  for (const [owner, key] of [[net.Socket.prototype, 'connect'], [dns, 'lookup'], [dns.promises, 'lookup']]) {
    const trapped = owner[key];
    owner[key] = function recorded(...args) {
      attempts.push(`${key} ${JSON.stringify(args[0])}`);
      return trapped.apply(this, args);
    };
    // The trap patches Node's own modules, which have no per-case copy; the recorder is taken off again.
    t.after(() => { owner[key] = trapped; });
  }
  return attempts;
}

module.exports = { recordAttempts };
