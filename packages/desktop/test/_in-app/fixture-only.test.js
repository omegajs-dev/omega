// Fixture for build/runner/in-app-run.test.js: an inApp call inside a describe skipped by
// fixtureOnly(), then the one call Node lists. On a run that boots no bundled
// fixture the app must skip that describe as Node does, so the calls number alike.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/desktop/test');

describe('a describe for the bundled fixture only', { skip: fixtureOnly() }, () => {
  inApp('main', ({ test }) => {
    test('in the fixture-only describe', () => 'the fixture-only fn', (value) => assert.equal(value, 'never checked'));
  });
});

inApp('main', ({ test }) => {
  test('runs after the fixture-only describe', () => 'the listed fn', (value) => assert.equal(value, 'the listed fn'));
});
