// src/apex-domain.js is the one home of a domain's registrable name: the zone a
// purge and the manager's services look up, read from the public suffix list.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { getApexDomain } = require('@omega.js/config/apex-domain');

describe('apex-domain', () => {
  test('getApexDomain: a suffix of two labels keeps the name ahead of it', () => {
    assert.strictEqual(getApexDomain('example.co.uk'), 'example.co.uk');
    assert.strictEqual(getApexDomain('www.example.co.uk'), 'example.co.uk');
  });

  test('getApexDomain: a subdomain answers its apex', () => {
    assert.strictEqual(getApexDomain('api.example.com'), 'example.com');
  });

  test('getApexDomain: a name with no registrable domain comes back as it went in', () => {
    for (const name of ['localhost', 'co.uk', '']) {
      assert.strictEqual(getApexDomain(name), name);
    }
  });
});
