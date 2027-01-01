// src/brand-host.js is the one home of `resolvedBrandHost`, the brand's bare
// address that every package and every manage service asks for. The rows live in
// src/test/brand-host-cases.js, shared with the web dev palette's suite.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { resolvedBrandHost } = require('../../src/brand-host.js');
const CASES = require('../../src/test/brand-host-cases.js');

describe('brand-host', () => {
  test('resolvedBrandHost answers every row of the shared case table', () => {
    for (const row of CASES) {
      assert.strictEqual(resolvedBrandHost(row.config), row.host, row.name);
    }
  });
});
