/**
 * The test driver the in-app fixtures hand createInApp as the layer `app`: each
 * drive runs the payload in a fresh vm realm and feeds its lines to onLine. With
 * IN_APP_LISTING set, each drive first appends one JSON line there naming what
 * inApp handed it.
 */

const fs = require('node:fs');
const { runInRealm } = require('./vm-realm.js');

/**
 * A driver entry for the layer `app`, with the helper `omega` and the option key `view`.
 * @param {{keep?: number, timeout?: number}} [shape] - how many lines reach onLine before the driver
 *   ends early, and the driver's own case limit in Node
 * @returns {{helpers: string[], options: string[], timeout?: number, drive: Function}}
 */
function vmDriver({ keep = Infinity, timeout } = {}) {
  return {
    helpers: ['omega'],
    options: ['view'],
    timeout,
    async drive({ source, file, call, options, cases, onLine }) {
      if (process.env.IN_APP_LISTING) {
        const listed = cases.map(({ id, name, check }) => ({ id, name, check: typeof check }));
        fs.appendFileSync(process.env.IN_APP_LISTING, `${JSON.stringify({ file, call, options, cases: listed })}\n`);
      }
      let sent = 0;
      await runInRealm({
        source,
        handed: { omega: { answer: 42 } },
        emit: (line) => {
          if (sent >= keep) return;
          sent += 1;
          onLine(line);
        },
      });
    },
  };
}

module.exports = { vmDriver };
