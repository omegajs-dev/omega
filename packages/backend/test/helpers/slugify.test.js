/**
 * Test: services/utilities.slugify()
 * Proves the hand-off: omega.utilities.slugify answers with @omega.js/client's
 * one slugifier. The slug rules themselves are proven in the client's own suite.
 */
const Utilities = require('../../dist/omega/services/utilities.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { slugify } = require('@omega.js/client/modules/slugify.js');

const omega = { firebase: {} };
const utilities = new Utilities(omega);

describe('Utilities.slugify()', () => {
  test('answers-exactly-what-the-client-slugifier-answers', async () => {
    const input = "  Beginner’s Guide: Don't Panic (v2) & Friends!  ";
    assert.strictEqual(utilities.slugify(input), slugify(input));
  });
});
