// Boot test: the built fixture app, started with a private value in its arguments, in a real
// Electron launch. Neither its runtime.log nor its terminal holds the value, and the app has it.
// The case runs in Node (test/lib/_link-app.js): the app loads the steps below in place of a
// link suite's, on a data folder of its own.

const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, fixtureOnly, writeTree } = require('@omega.js/desktop/test');
const { linkApp } = require('../../lib/_link-app.js');

// The app names its flag in its config, and tells its own arguments once its start is over,
// a refused one too. The line starts as every line `reached()` reads does.
const STEPS = `
exports.linkSteps = (omega) => {
  const { config } = globalThis.OMEGA_BUILD_JSON;
  const tell = () => process.stdout.write('__OMEGA_LINKS__' + JSON.stringify({ moment: 'start over', argv: process.argv }) + '\\n');
  omega.ready.then(tell, tell);
  return { config: { ...config, startup: { ...config.startup, privateFlags: ['--pair'] } }, starting() {}, started() {} };
};
`;

const SECRET = 'a-pairing-code';

// What a log says of the start: the lines that hold the value, and whether one lists the arguments without it.
const saidIn = (lines) => ({
  leaks: lines.filter((line) => line.includes(SECRET)),
  listed: lines.some((line) => line.includes('"--pair","***","--title","Hi"')),
});

// Only the fixture holds the switch that has the app load the steps.
describe('the built app started with a private value', { skip: fixtureOnly() }, () => {
  test('its runtime.log and its terminal list the arguments without the value, and process.argv holds it', async (t) => {
    const file = path.join(writeTree({ 'steps.js': STEPS }, 'private-flags-'), 'steps.js');
    const app = linkApp(t, { file }, { argv: ['--pair', SECRET, '--title', 'Hi'] });

    const { argv } = await app.reached('start over');

    assert.deepStrictEqual(saidIn(app.logged()), { leaks: [], listed: true });
    assert.deepStrictEqual(saidIn(app.shown()), { leaks: [], listed: true });
    assert.deepStrictEqual(argv.slice(-4), ['--pair', SECRET, '--title', 'Hi']);
  });
});
