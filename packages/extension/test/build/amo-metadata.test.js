// Unit tests for the AMO listing metadata a FIRST Firefox publish carries.
//
// addons.mozilla.org reuses the first version's listing on every UPDATE, so
// these three fields (summary, categories, version.license) only exist as a
// problem on the very first `web-ext sign` of an add-on, where their absence is
// an HTTP 400 after a green build. Everything here is pure: the publish task
// writes the JSON and hands the path over, this composes what goes in it.

const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');
const { AMO_CATEGORIES } = require('../../dist/vendor/config/index.js');

const { amoLicense, amoMetadata, AMO_LICENSES, AMO_SUMMARY_MAX } = require('../../dist/gulp/tasks/utils/amo.js');

const BRAND = { brand: { description: 'A demo extension for the OMEGA stack.' } };

describe('AMO listing metadata: the license map, the summary cap, the category slugs', () => {
  const step = steps();

  test('an absent or UNLICENSED license maps to AMO all-rights-reserved (#884)', step(async () => {
    assert.strictEqual(amoLicense(undefined), 'all-rights-reserved');
    assert.strictEqual(amoLicense(''), 'all-rights-reserved');
    // npm's own word for closed-source commercial code, which is what every
    // scaffolded package.json now carries
    assert.strictEqual(amoLicense('UNLICENSED'), 'all-rights-reserved');
  }));

  test('an SPDX id AMO accepts passes through, and anything else names the list (#884)', step(async () => {
    for (const id of AMO_LICENSES) {
      assert.strictEqual(amoLicense(id), id);
    }

    // `Unlicense` is a real SPDX id (public domain) and `UNLICENSED` is
    // npm's opposite word, which is why this is a map and not a passthrough
    assert.strictEqual(amoLicense('Unlicense'), 'Unlicense');
    assert.throws(() => amoLicense('MIT OR Apache-2.0'), { message: /MPL-2\.0/ });
    assert.throws(() => amoLicense('GPL-3.0'), { message: /GPL-3\.0-only/ });
  }));

  test('the metadata carries summary, categories and version.license (#884)', step(async () => {
    const metadata = amoMetadata({ config: { ...BRAND, categories: ['privacy-security'] }, license: 'MIT' });

    assert.deepStrictEqual(metadata, {
      summary: { 'en-US': 'A demo extension for the OMEGA stack.' },
      categories: ['privacy-security'],
      version: { license: 'MIT' },
    });
  }));

  test('a config that declares no categories gets the schema default (#884)', step(async () => {
    const metadata = amoMetadata({ config: BRAND });

    assert.deepStrictEqual(metadata.categories, ['alerts-updates']);
    assert.strictEqual(metadata.version.license, 'all-rights-reserved');
  }));

  test('a summary past AMO\'s cap is cut, with a warning (#884)', step(async () => {
    const warnings = [];
    const long = `${'x'.repeat(AMO_SUMMARY_MAX)} and then some more.`;
    const metadata = amoMetadata({ config: { brand: { description: long } }, warn: (line) => warnings.push(line) });

    assert.strictEqual(metadata.summary['en-US'].length, AMO_SUMMARY_MAX);
    assert.strictEqual(warnings.length, 1);
    assert.ok(warnings[0].includes('brand.description'), `expected ${JSON.stringify(warnings[0])} to include ${JSON.stringify('brand.description')}`);

    // A description that fits is never warned about
    const quiet = [];
    amoMetadata({ config: BRAND, warn: (line) => quiet.push(line) });
    assert.strictEqual(quiet.length, 0);
  }));

  test('a slug AMO does not know fails here, not at the store (#884)', step(async () => {
    assert.throws(() => amoMetadata({ config: { ...BRAND, categories: ['productivity'] } }), { message: /productivity/ });
    assert.throws(() => amoMetadata({ config: { ...BRAND, categories: ['productivity'] } }), { message: /alerts-updates/ });

    // Every live slug is accepted, because the list IS @omega.js/config's
    assert.deepStrictEqual(amoMetadata({ config: { ...BRAND, categories: AMO_CATEGORIES } }).categories, AMO_CATEGORIES);
  }));

  test('a brand with no description refuses instead of submitting an empty listing (#884)', step(async () => {
    assert.throws(() => amoMetadata({ config: {} }), { message: /brand\.description/ });
  }));
});
