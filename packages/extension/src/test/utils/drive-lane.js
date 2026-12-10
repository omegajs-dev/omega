// The verb's REAL lane drivers, run by the build-layer tests that check a Chrome
// lane end to end: one driver on one project, its env applied for the run alone.
const path = require('path');
const { withEnv } = require('@omega.js/devkit/test/with-env');

const VERB = path.join(__dirname, '..', '..', 'commands', 'test.js');

// Run the normalized `suites` through the verb's `lane` driver (`background`,
// `view`, `boot`) on `projectRoot` with `env` applied (`undefined` clears a name),
// and resolve to the events it reported.
async function driveLane(lane, projectRoot, suites, env) {
  const { runnerConfig } = require(VERB);
  const driver = runnerConfig({ projectRoot, selfTest: false }).drivers[lane];
  const events = [];
  await withEnv(env, async () => {
    const handle = await driver.start({ projectRoot, options: {}, suites, hooks: [], report: (event) => { events.push(event); } });
    try {
      await handle.finished;
    } finally {
      await handle.stop();
    }
  });
  return events;
}

module.exports = { driveLane };
