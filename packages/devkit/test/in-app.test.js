// inApp: the Node side of the in-app door. Refusals are thrown at the call, so
// those cases call it here. Driving appCases registers kit cases, so the end to
// end cases run a fixture under `_in-app/` as a child kit run, through a driver
// that evaluates the payload in a vm realm, and read what that run prints.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, before, mkTmp, runKitFixture, marked, parseEventLine,
} = require('@omega.js/devkit/test');
const { createInApp, skipEvery } = require('../src/test/in-app.js');

// Run from the fixtures folder, so the `_` name that keeps it out of discovery does not hide it.
const FIXTURES = path.join(__dirname, '_in-app');

// One fixture suite under the kit's runner, `env` added to the child's.
const runFixture = (name, env) => runKitFixture(FIXTURES, [name], env);

// An inApp over a layer `app` whose driver is never reached: every case here is refused before it.
function refusingInApp() {
  return createInApp({
    app: {
      helpers: ['omega'],
      viewHelpers: ['page'],
      options: ['view'],
      drive: () => { throw new Error('the refused call reached its driver'); },
    },
  });
}

describe('inApp listing', () => {
  test('lists each call\'s names and checks in order, and hands the driver its file, call index and options', () => {
    const listing = path.join(mkTmp('in-app-listing-'), 'listing.jsonl');
    const { status, output, lines } = runFixture('listing.test.js', { IN_APP_LISTING: listing });

    assert.equal(status, 0, output);
    const passed = lines.filter((line) => /^✓ (first|second|third|fourth)$/.test(line));
    assert.deepEqual(passed, ['✓ first', '✓ second', '✓ third', '✓ fourth'], output);

    const drives = fs.readFileSync(listing, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const [first, second] = [0, 1].map((call) => drives.find((drive) => drive.call === call));
    assert.equal(first.file, fs.realpathSync(path.join(FIXTURES, 'listing.test.js')));
    assert.deepEqual(first.options, { view: 'popup' });
    assert.deepEqual(first.cases, [
      { id: '0', name: 'first', check: 'function' },
      { id: '1', name: 'second', check: 'undefined' },
      { id: '2', name: 'third', check: 'function' },
    ]);
    assert.equal(second.file, first.file);
    assert.deepEqual(second.cases, [{ id: '0', name: 'fourth', check: 'function' }]);
  });

  test('a helper read at the top of fn throws naming the helper', () => {
    const inApp = refusingInApp();
    assert.throws(() => inApp('app', ({ omega }) => { omega.storage.get('key'); }), /omega/);
  });

  test('a call passing view is handed the driver\'s viewHelpers in place of its helpers', () => {
    const inApp = refusingInApp();
    const handedTo = (options) => {
      let names = null;
      // fn throws once it has looked, so the call stops before it reaches the driver.
      assert.throws(() => inApp('app', options, (handed) => {
        names = Object.keys(handed).filter((name) => !['test', 'before', 'after', 'steps', 'waitFor', 'thrownBy'].includes(name));
        throw new Error('listed');
      }), { message: 'listed' });
      return names;
    };

    assert.deepEqual(handedTo({ view: 'popup' }), ['page']);
    assert.deepEqual(handedTo({}), ['omega']);
  });

  test('an unknown layer is refused by name', () => {
    const inApp = refusingInApp();
    assert.throws(() => inApp('sidebar', ({ test }) => { test('never listed', () => {}); }), /sidebar/);
  });

  test('an unknown option key is refused by name', () => {
    const inApp = refusingInApp();
    assert.throws(() => inApp('app', { colour: 'red' }, ({ test }) => { test('never listed', () => {}); }), /colour/);
  });

  test('an async fn is refused', () => {
    const inApp = refusingInApp();
    assert.throws(() => inApp('app', async ({ test }) => { test('never listed', () => {}); }), /async|promise/i);
  });

  test('a call through a door that wraps inApp is refused naming the door, never read as the suite file', () => {
    const { inApp } = require('./_in-app/wrapped-door.js');
    const door = path.join(FIXTURES, 'wrapped-door.js');
    assert.throws(() => inApp('app', ({ test }) => { test('never listed', () => {}); }), {
      message: `inApp() reads its suite file from the frame that calls it, and that frame is ${door}, no *.test.js: call inApp from the suite file itself, never through a wrapper`,
    });
  });
});

describe('skipEvery', () => {
  test('reports each case of a call skipped with the reason, as its app would', () => {
    const lines = [];
    skipEvery([{ id: '0', name: 'first' }, { id: '1', name: 'second' }], (line) => lines.push(line), 'no Electron here');

    assert.deepEqual(lines.map(parseEventLine), [
      { id: '0', name: 'first', status: 'skipped', reason: 'no Electron here', durationMs: 0 },
      { id: '1', name: 'second', status: 'skipped', reason: 'no Electron here', durationMs: 0 },
    ]);
  });
});

describe('inApp end to end', () => {
  let checks;
  before(() => {
    checks = runFixture('checks.test.js');
  });

  test('a passing Node check passes', () => {
    assert.ok(marked(checks.output, '✓', 'reads the helper'), checks.output);
  });

  test('a failing Node check fails with Node\'s assertion message', () => {
    assert.equal(checks.status, 1, checks.output);
    assert.ok(marked(checks.output, '✗', 'sums wrong'), checks.output);
    assert.ok(checks.output.includes('3 !== 2'), checks.output);
  });

  test('a case with no check that returns a value fails as the kit says', () => {
    assert.ok(marked(checks.output, '✗', 'returns unchecked'), checks.output);
    assert.ok(checks.output.includes('2 reported a value, and its case has no check'), checks.output);
  });

  test('a driver that ends early fails every unreported case', () => {
    const { status, output } = runFixture('early-end.test.js');

    assert.equal(status, 1, output);
    assert.ok(marked(output, '✓', 'reported'), output);
    assert.ok(marked(output, '✗', 'cut off'), output);
    assert.ok(marked(output, '✗', 'cut off too'), output);
    assert.ok(output.includes('no event reported for 1'), output);
    assert.ok(output.includes('no event reported for 2'), output);
  });

  test('a case\'s own timeout past its driver\'s is the limit Node waits on too', () => {
    const { status, output } = runFixture('case-timeout.test.js');

    assert.equal(status, 0, output);
    assert.ok(marked(output, '✓', 'waits past the driver limit'), output);
  });

  test('a step whose Node check fails skips every later step of its flow, and the run is red', () => {
    const { status, output } = runFixture('steps.test.js');

    assert.equal(status, 1, output);
    assert.ok(marked(output, '✓', 'opens the cart'), output);
    assert.ok(marked(output, '✗', 'pays'), output);
    assert.ok(output.includes('3 !== 2'), output);
    assert.ok(marked(output, '⊘', 'sends the receipt: an earlier step failed'), output);
    assert.ok(marked(output, '✓', 'stands alone'), output);
  });

  test('an event whose name is not its listed name fails that case by name', () => {
    const { status, output } = runFixture('renamed.test.js');

    assert.equal(status, 1, output);
    assert.ok(marked(output, '✗', 'everywhere'), output);
    assert.ok(output.includes('only in the app'), output);
  });
});
