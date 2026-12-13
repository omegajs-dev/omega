const fs = require('fs');
const path = require('path');
const { resolvedBrandHost } = require('../../../dist/vendor/config/index.js');
const { getAccountDefinitions } = require('../../../dist/test/test-accounts.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

/**
 * Test: the persona email domain
 *
 * A persona's address has ONE derivation, the brand HOST, and every lane that
 * composes one reads it from @omega.js/config's `resolvedBrandHost`. A second one
 * (splitting `brand.contact.email`) breaks a brand whose support address sits on the
 * apex while the site lives on a subdomain: it seeds accounts the palette can never
 * sign in as, silent at seed time, and it reads as a dead emulator.
 *
 * PURE: derivation and source, no emulator and no Firestore.
 */

// The config where the two derivations differ: a support address on the apex (a
// normal thing to publish) and a site on a subdomain of it.
const SPLIT_BRAND = {
  brand: {
    url: 'https://switchboard.streamforge.app',
    contact: { email: 'support@streamforge.app' },
  },
};

// Every lane that composes a persona address. Each reads the one derivation;
// none of them may go back to shaping the domain out of a contact address.
const SEEDING_LANES = [
  'dist/cli/commands/emulator.js',
  'dist/cli/commands/test-stack.js',
  'dist/omega/routes/test/reset-account/post.js',
];

describe('The persona email domain is the brand host, everywhere', () => {
  // The derivation itself: the host the site is served from, never the
  // domain the brand happens to answer support mail on.
  test('persona-emails-follow-the-brand-host', async () => {
    const domain = resolvedBrandHost(SPLIT_BRAND);

    assert.strictEqual(domain, 'switchboard.streamforge.app', 'The persona domain is the brand host');
    assert.notStrictEqual(domain, 'streamforge.app', 'A support address on the apex must not shape persona identity');

    const definitions = getAccountDefinitions(domain, SPLIT_BRAND);

    assert.strictEqual(definitions.admin.email, '_test.admin@switchboard.streamforge.app', 'The seeder composes persona addresses on the brand host, which is what the palette signs in on');
  });

  // The pin that keeps a second home from growing: no lane splits
  // `brand.contact.email` for a domain.
  test('every-seeding-lane-reads-the-one-derivation', async () => {
    for (const lane of SEEDING_LANES) {
      const source = fs.readFileSync(path.join(__dirname, '..', '..', '..', lane), 'utf8');

      assert.ok(source.includes('resolvedBrandHost'), `${lane} must read the persona domain from @omega.js/config's resolvedBrandHost`);
      // Multiline-tolerant on purpose: the pre-fix code read contact.email
      // on one line and split it on the next, which a one-line regex missed.
      assert.ok(!/contact(\?)?\.email[\s\S]{0,300}?split\('@'\)/.test(source), `${lane} must not derive a persona domain from brand.contact.email`);
    }
  });
});
