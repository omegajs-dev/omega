/**
 * Push identity test: the icon and click target of a push notification come from
 * the brand's own config, and a missing click target fails LOUDLY.
 *
 * A brand that has not configured its own must never push a lock-screen
 * notification wearing another company's mark and linking to another company's
 * site. These checks pin the rule: config-driven, omitted, or a thrown error,
 * never a substituted identity.
 *
 * Plain-node unit test (no emulator, no network).
 */
const { buildPayload } = require('../../../dist/omega/libraries/notification.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// The framework author's own identity. Nothing may ever emit these.
const FRAMEWORK_IDENTITY = /ITW Creative Works|itwcreativeworks/i;

const brand = {
  name: 'Acme',
  url: 'https://acme.example',
  images: { brandmark: 'https://acme.example/brandmark.png' },
};

const brandWithoutImages = { name: 'Acme', url: 'https://acme.example' };

describe('Push notification identity (icon + click target come from config)', () => {
  // ---------- Config-driven ----------
  test('the icon is filled from brand.images.brandmark', () => {
    const payload = buildPayload(brand, { title: 'Hi', body: 'There' });

    assert.strictEqual(payload.imageUrl, 'https://acme.example/brandmark.png');
  });

  test('the click target is filled from brand.url', () => {
    const payload = buildPayload(brand, { title: 'Hi', body: 'There' });

    assert.ok(payload.click_action.startsWith('https://acme.example/?cb='), `unexpected click_action: ${payload.click_action}`);
  });

  test('explicit caller values still win over config', () => {
    const payload = buildPayload(brand, {
      title: 'Hi',
      body: 'There',
      icon: 'https://acme.example/campaign.png',
      clickAction: 'https://acme.example/sale',
    });

    assert.strictEqual(payload.imageUrl, 'https://acme.example/campaign.png');
    assert.ok(payload.click_action.startsWith('https://acme.example/sale?cb='));
  });

  // ---------- Absence: omit the decoration, refuse the destination ----------
  test('an unconfigured icon is omitted, not substituted', () => {
    const payload = buildPayload(brandWithoutImages, { title: 'Hi', body: 'There' });

    assert.ok(!('imageUrl' in payload), `sent a stand-in mark: ${JSON.stringify(payload)}`);
  });

  test('no click target anywhere throws', () => {
    assert.throws(() => buildPayload({ name: 'Acme' }, { title: 'Hi', body: 'There' }), (error) => /brand\.url/.test(error.message), 'a missing click target must fail loudly');
  });

  test('no brand at all throws', () => {
    // The message matcher keeps this red-capable: a missing/renamed buildPayload
    // would throw a TypeError here and still "throw", but not with this message.
    assert.throws(() => buildPayload(undefined, { title: 'Hi', body: 'There' }), { message: /brand\.url/ });
  });

  test('the loud failure never leaks the framework identity', () => {
    // The whole point: refuse, rather than point the push at someone else's site.
    let thrown;
    try {
      buildPayload({ name: 'Acme' }, { title: 'Hi', body: 'There' });
    } catch (error) {
      thrown = error;
    }

    assert.ok(thrown, 'expected a throw');
    assert.match(thrown.message, /brand\.url/, 'expected the config-hole refusal, not an unrelated error');
    assert.strictEqual(thrown.code, 400, 'a config hole is the caller\'s 400, never a code-less 500');
    assert.ok(!FRAMEWORK_IDENTITY.test(thrown.message), `error message leaked an identity: ${thrown.message}`);
  });

  // ---------- The whole payload, unconfigured ----------
  test('a fully unconfigured payload carries NO framework identity', () => {
    const payload = buildPayload(brandWithoutImages, { title: 'Hi', body: 'There' });

    assert.ok(!FRAMEWORK_IDENTITY.test(JSON.stringify(payload)), `payload leaked the framework identity: ${JSON.stringify(payload)}`);
  });

  test('an invalid click target still fails loudly (unchanged)', () => {
    assert.throws(() => buildPayload(brand, { title: 'Hi', body: 'There', clickAction: 'not-a-url' }), { message: /Invalid click_action URL/ });
  });
});
