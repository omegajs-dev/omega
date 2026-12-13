/**
 * The test driver the in-app fixtures hand createInApp as the layer `app`: each
 * drive runs the payload in a fresh vm realm and feeds its lines to onLine. With
 * IN_APP_LISTING set, each drive first appends one JSON line there naming what
 * inApp handed it.
 */

const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { runInRealm } = require('./vm-realm.js');

/**
 * A driver entry for the layer `app`, with the helper `omega` and the option key `view`.
 * @param {{keep?: number, launch?: number}} [shape] - how many lines reach onLine before the driver
 *   ends early, and how many milliseconds its app takes to start, stated as its `launch` too
 * @returns {{helpers: string[], options: string[], launch: number, drive: Function}}
 */
function vmDriver({ keep = Infinity, launch = 0 } = {}) {
  return {
    helpers: ['omega'],
    options: ['view'],
    launch,
    async drive({ source, file, call, options, cases, onLine }) {
      await delay(launch);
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
