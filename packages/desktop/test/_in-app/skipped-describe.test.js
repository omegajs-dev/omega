// Fixture for build/runner/in-app-run.test.js: inApp calls inside describes Node never
// runs, then the one call Node lists, which the app must number the same. The
// door's other forms load in the app as Node takes them.

const assert = require('node:assert/strict');
const { describe, test, inApp } = require('@omega.js/desktop/test');

describe('a describe skipped by its option', { skip: 'its inApp never runs' }, () => {
  inApp('main', ({ test: inAppTest }) => {
    inAppTest('in the skipped describe', () => 'the skipped fn', (value) => assert.equal(value, 'never checked'));
  });
});

describe.skip('a describe.skip', () => {
  inApp('main', ({ test: inAppTest }) => {
    inAppTest('in describe.skip', () => 'the skipped fn', (value) => assert.equal(value, 'never checked'));
  });
});

test.skip('a Node case skipped', () => {});
test.only('a Node case marked only', () => {});

describe.only('a describe marked only', () => {
  inApp('main', ({ test: inAppTest }) => {
    inAppTest('runs after the skipped describes', () => 'the listed fn', (value) => assert.equal(value, 'the listed fn'));
  });
});
