/**
 * Test: where a request comes from (`ctx.request.geolocation`), who named its address
 * (`ctx.request.addressFrom`) and how it stands to the brand's key (`ctx.request.edgeKey`), by
 * the headers Google, Hosting and Cloudflare put on it. A header none of them sets is the
 * caller's own word.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

const FORWARDED = { 'x-forwarded-for': '203.0.113.7', 'x-country-code': 'DE' };
const APP_ENGINE = { 'x-appengine-user-ip': '198.51.100.99', 'x-appengine-country': 'FR' };

// A machine of Google's, which Hosting passes a request on through, by each kind of address
const GOOGLE = '142.250.32.168';
const GOOGLE_V6 = '2a00:1450::1';
// One of Cloudflare's own addresses
const CLOUDFLARE = '162.158.1.1';

// The key a brand's Cloudflare zone and its backend share
const KEY = 'made-up-edge-key';

/** The parsed request of a call with these headers to a backend whose `.env` holds `key`, or none. */
function requestWith(headers, { key } = {}) {
  const omega = ownOmega({ env: { OMEGA_EDGE_KEY: key } });

  return ownContext(omega, { req: { method: 'GET', path: '/', query: {}, body: {}, headers } }).ctx.request;
}

/** Where a request with these headers comes from. */
function placeOf(headers) {
  const { ip, country, region, city } = requestWith(headers).geolocation;

  return { ip, country, region, city };
}

/** The address of a request with these headers, who named it, and how it stands to the key. */
function addressOf(headers, options) {
  const { geolocation, addressFrom, edgeKey } = requestWith(headers, options);

  return { ip: geolocation.ip, from: addressFrom, key: edgeKey };
}

const named = (ip, from, key = 'none') => ({ ip, from, key });

describe('the caller\'s address and place', () => {
  test('app-engines-headers-are-the-callers-own-word-and-never-read', () => {
    const { ip, country } = placeOf({ ...APP_ENGINE, ...FORWARDED });

    assert.deepStrictEqual({ ip, country }, { ip: '203.0.113.7', country: 'DE' });
  });

  test('cloudflares-headers-name-the-place-and-the-platform-names-the-address', () => {
    const cloudflare = { 'cf-connecting-ip': '192.0.2.4', 'cf-ipcountry': 'JP', 'cf-region': 'Tokyo', 'cf-ipcity': 'Shibuya' };

    assert.deepStrictEqual(placeOf({ ...APP_ENGINE, ...FORWARDED, ...cloudflare }), { ip: '203.0.113.7', country: 'JP', region: 'Tokyo', city: 'Shibuya' });
    assert.strictEqual(addressOf({ ...FORWARDED, ...cloudflare }).from, 'google');
  });
});

describe('a visitor is counted by the address the platform names', () => {
  test('with-no-proxy-in-front-it-is-the-last-entry', () => {
    assert.deepStrictEqual(addressOf({ 'x-forwarded-for': '198.51.100.1, 203.0.113.7' }), named('203.0.113.7', 'google'));
  });

  test('through-hosting-it-is-the-entry-before-googles-own-machine', () => {
    assert.deepStrictEqual(addressOf({ 'x-forwarded-for': `203.0.113.7, ${GOOGLE}` }), named('203.0.113.7', 'google'));
    assert.deepStrictEqual(addressOf({ 'x-forwarded-for': `203.0.113.7, ${GOOGLE_V6}` }), named('203.0.113.7', 'google'));
    assert.deepStrictEqual(addressOf({ 'x-forwarded-for': GOOGLE }), named(GOOGLE, 'google'), 'with nothing before it, that machine\'s');
  });

  test('through-cloudflare-it-is-the-one-cloudflares-header-names', () => {
    const visitor = { 'cf-connecting-ip': '203.0.113.7' };

    assert.deepStrictEqual(addressOf({ 'x-forwarded-for': `${CLOUDFLARE}, ${GOOGLE}`, ...visitor }), named('203.0.113.7', 'claimed'));
    assert.deepStrictEqual(addressOf({ 'x-forwarded-for': CLOUDFLARE, ...visitor }), named('203.0.113.7', 'claimed'));
  });

  test('with-the-brands-key-it-is-the-header-the-rule-sets', () => {
    const headers = {
      'x-forwarded-for': `${CLOUDFLARE}, ${GOOGLE}`,
      'cf-connecting-ip': '192.0.2.4',
      'omega-edge-key': KEY,
    };

    for (const visitor of ['203.0.113.7', '2001:db8:1:2::3']) {
      assert.deepStrictEqual(addressOf({ ...headers, 'omega-visitor-ip': visitor }, { key: KEY }), named(visitor, 'edge', 'valid'));
    }
  });

  test('only-the-key-of-the-brand-makes-that-header-count', () => {
    const headers = { 'x-forwarded-for': `198.51.100.1, ${GOOGLE}`, 'omega-visitor-ip': '203.0.113.7' };
    const seen = (key) => named('198.51.100.1', 'google', key);

    for (const brought of ['another-key', '', `${KEY},${KEY}`, `${KEY}, ${KEY}`]) {
      assert.deepStrictEqual(addressOf({ ...headers, 'omega-edge-key': brought }, { key: KEY }), seen('missing'), `brought "${brought}"`);
    }
    for (const brought of [KEY, '', 'undefined']) {
      assert.deepStrictEqual(addressOf({ ...headers, 'omega-edge-key': brought }), seen('none'), `brought "${brought}" to a brand with no key`);
    }
  });

  test('on-a-brand-with-a-key-a-request-the-rule-did-not-mark-has-the-address-google-saw', () => {
    const headers = { 'x-forwarded-for': `${CLOUDFLARE}, ${GOOGLE}`, 'cf-connecting-ip': '203.0.113.7' };

    assert.deepStrictEqual(addressOf(headers, { key: KEY }), named(CLOUDFLARE, 'google', 'missing'));
  });

  test('while-a-key-is-changed-each-of-the-lines-two-values-counts', () => {
    for (const brought of ['the-new-key', 'the-old-key']) {
      const headers = { 'x-forwarded-for': `${CLOUDFLARE}, ${GOOGLE}`, 'omega-visitor-ip': '203.0.113.7', 'omega-edge-key': brought };

      assert.deepStrictEqual(addressOf(headers, { key: 'the-new-key,the-old-key' }), named('203.0.113.7', 'edge', 'valid'), brought);
    }
  });

  test('a-request-with-no-address-on-it-has-none', () => {
    for (const headers of [{}, { 'x-forwarded-for': 'a/b/c' }, { 'x-forwarded-for': '' }]) {
      assert.deepStrictEqual(addressOf(headers), named(null, null), JSON.stringify(headers));
    }
  });
});
