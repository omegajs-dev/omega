/**
 * wantsEdgeKey(): which brand has a key shared by its Cloudflare zone and its backend. The
 * manager's edge step, the live check and the backend's deploy all ask this one function.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { wantsEdgeKey } = require('@omega.js/config/edge-key');

/** A brand on a domain of its own, with a website and a backend on a live project, and `changes` over it. */
const brand = (changes = {}) => ({
  brand: { id: 'acme', name: 'Acme', url: 'https://acme.com' },
  cloud: { provider: 'firebase', config: { projectId: 'acme-live' } },
  targets: { web: { type: 'web' }, backend: { type: 'backend' } },
  ...changes,
});
const at = (url) => ({ brand: { id: 'acme', name: 'Acme', url } });

const WITHOUT = {
  'on a subdomain': at('https://app.acme.com'),
  'on its GitHub Pages address': at('https://acme.github.io/acme-web'),
  'of a demo project': { cloud: { provider: 'firebase', config: { projectId: 'demo-acme' } } },
  'on another brand\'s project': { cloud: { provider: 'firebase', shared: true, config: { projectId: 'acme-live' } } },
  'with the edge service off': { edge: { providers: { cloudflare: { enabled: false } } } },
  'with no edge at all': { edge: false },
  'with no backend': { targets: { web: { type: 'web' } } },
};

describe('edge-key', () => {
  test('a backend on a domain of its own has one, a domain under a suffix of two labels included', () => {
    assert.strictEqual(wantsEdgeKey(brand()), true);
    assert.strictEqual(wantsEdgeKey(brand(at('https://acme.co.uk'))), true);
  });

  for (const [which, changes] of Object.entries(WITHOUT)) {
    test(`a brand ${which} has none`, () => {
      assert.strictEqual(wantsEdgeKey(brand(changes)), false);
    });
  }
});
