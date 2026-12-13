/**
 * providers.js — the one provider shape. Key presence in a role's
 * `providers` block IS the pick, never a flat `provider: 'x'` string. The
 * tri-state (absent = unset, `false` = disabled, object = chosen) is the
 * contract every single-provider role gates on, which is why it is pinned here.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { chosenProvider } = require('../../src/index.js');

describe('providers', () => {
  test('the present key is the chosen provider', () => {
    assert.strictEqual(chosenProvider({ namecheap: {} }), 'namecheap');
    assert.strictEqual(chosenProvider({ ghostii: { orgs: [] } }), 'ghostii');
    // An empty entry still opts in — presence is the pick, not the contents.
    assert.strictEqual(chosenProvider({ chatgpt: {} }), 'chatgpt');
  });

  test('no block, an empty block, or a non-object is nothing chosen', () => {
    assert.strictEqual(chosenProvider(undefined), null);
    assert.strictEqual(chosenProvider(null), null);
    assert.strictEqual(chosenProvider({}), null);
    assert.strictEqual(chosenProvider('cloudflare'), null);
    assert.strictEqual(chosenProvider([{ cloudflare: {} }]), null);
  });

  test('false is the deliberate off switch, and the next live entry wins', () => {
    assert.strictEqual(chosenProvider({ squarespace: false }), null);
    assert.strictEqual(chosenProvider({ squarespace: false, namecheap: {} }), 'namecheap');
  });
});
