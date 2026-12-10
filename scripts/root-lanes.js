/**
 * Root lanes: `node scripts/root-lanes.js`, the root `npm test`.
 * Holds the lanes a root run goes through, in order, and runs them as ONE
 * `scripts/lane.js test` lane. On a CI run (devkit's `isCI`) it runs the
 * packages lane and the release check alone, since a runner hosts no emulator
 * e2e lane, and says so on one line first. Exits with the lane's code.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { isCI } = require('@omega.js/devkit/ci');

// The lanes a CI run takes lead the list: they are its whole run.
const CI_LANE_COUNT = 2;
const LANES = [
  'npm run test:packages',
  'npm run release:check',
  'npm run test:corpus',
  'npm run test:e2e',
  'npm run test:e2e-extension',
  'npm run test:e2e-desktop',
  'npm run test:verts',
  'npm run test:auth',
  'npm run test:flows',
  'npm run test:journey',
];

/**
 * The lanes a root run goes through in this environment.
 * @param {Object<string, string|undefined>} env - the environment `isCI` reads
 * @returns {string[]} the packages lane and the release check on a CI run, else every lane
 */
function lanesFor(env) {
  return isCI(env) ? LANES.slice(0, CI_LANE_COUNT) : LANES;
}

function main() {
  const lanes = lanesFor(process.env);

  if (lanes.length < LANES.length) {
    console.log(`This is a CI run, so the root run is the packages lane and the release check alone (${lanes.join(', ')})`);
  }

  const result = spawnSync(process.execPath, [path.join(__dirname, 'lane.js'), 'test', ...lanes], { stdio: 'inherit' });
  if (result.error) throw result.error;

  // A signalled death has no status, and counts as a failure like lane.js's own children.
  process.exit(result.status ?? 1);
}

if (require.main === module) {
  main();
}

module.exports = { LANES, lanesFor };
