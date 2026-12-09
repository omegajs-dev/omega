/**
 * Test: Security primitives (wave-2 B6/B10) — pure functions, called directly.
 *
 * - safeCompare: constant-time secret comparison (admin key, webhook keys)
 * - loadProvider: provider-name confinement for dynamic require()
 * - loadTemplate: email-template-id confinement (colon-joined ids → nested folders)
 */
const path = require('path');
const safeCompare = require('../../dist/omega/helpers/safe-compare.js');
const loadProvider = require('../../dist/omega/libraries/load-provider.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { loadTemplate } = loadProvider;

const PROVIDERS_DIR = path.join(__dirname, '../../dist/omega/routes/payments/webhook/providers');
const TEMPLATES_DIR = path.join(__dirname, '../../dist/omega/routes/general/email/templates');

describe('safeCompare + loadProvider security primitives', () => {
  test('safe-compare-equality', async () => {
    if (!((safeCompare('secret-key', 'secret-key')) === true)) { assert.fail('equal strings compare true'); }
    if (!((safeCompare('secret-key', 'secret-kez')) === false)) { assert.fail('different strings compare false'); }
    if (!((safeCompare('short', 'a-much-longer-value')) === false)) { assert.fail('length mismatch compares false'); }
  });

  test('safe-compare-rejects-empty-and-non-strings', async () => {
    // An unset OMEGA_ADMIN_KEY/OMEGA_WEBHOOK_KEY must never match anything
    if (!((safeCompare('', '')) === false)) { assert.fail('empty vs empty is false'); }
    if (!((safeCompare('x', '')) === false)) { assert.fail('value vs empty is false'); }
    if (!((safeCompare(undefined, 'x')) === false)) { assert.fail('undefined is false'); }
    if (!((safeCompare(null, null)) === false)) { assert.fail('null is false'); }
  });

  test('load-provider-allows-valid-names', async () => {
    const stripe = loadProvider(PROVIDERS_DIR, 'stripe');
    if (!(typeof stripe === 'object' || typeof stripe === 'function')) { assert.fail('stripe provider loads'); }
  });

  test('load-provider-rejects-traversal-names', async () => {
    const invalid = ['../post', '..', 'stripe/../../post', 'Stripe', 'a.b', '', null, 'a b'];

    for (const name of invalid) {
      let threw = false;
      try {
        loadProvider(PROVIDERS_DIR, name);
      } catch (e) {
        threw = true;
      }
      if (!threw) { assert.fail(`"${name}" must be rejected`); }
    }
  });

  test('load-template-allows-valid-ids', async () => {
    const nested = loadTemplate(TEMPLATES_DIR, 'general:download-app-link');
    if (!(typeof nested === 'function')) { assert.fail('nested template loads by colon-joined id'); }
  });

  test('load-template-rejects-traversal-ids', async () => {
    const invalid = ['..:..:..:etc:passwd', '../general', '..', 'general:../..', 'General:Download', 'a.b', '', null, 'a b:c'];

    for (const id of invalid) {
      let threw = false;
      try {
        loadTemplate(TEMPLATES_DIR, id);
      } catch (e) {
        threw = true;
      }
      if (!threw) { assert.fail(`"${id}" must be rejected`); }
    }
  });
});
