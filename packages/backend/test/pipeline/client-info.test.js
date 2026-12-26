/**
 * Test: where a request comes from (`ctx.request.geolocation`), by the headers Google,
 * Hosting and Cloudflare put on it. A header none of them sets is the caller's own word.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');

const FORWARDED = { 'x-forwarded-for': '203.0.113.7', 'x-country-code': 'DE' };
const APP_ENGINE = { 'x-appengine-user-ip': '198.51.100.99', 'x-appengine-country': 'FR' };

/** Where a request with these headers comes from. */
function placeOf(headers) {
  const { ctx } = ownContext(ownOmega(), { req: { method: 'GET', path: '/', query: {}, body: {}, headers } });
  const { ip, country, region, city } = ctx.request.geolocation;

  return { ip, country, region, city };
}

describe('the caller\'s address and place', () => {
  test('app-engines-headers-are-the-callers-own-word-and-never-read', () => {
    const { ip, country } = placeOf({ ...APP_ENGINE, ...FORWARDED });

    assert.deepStrictEqual({ ip, country }, { ip: '203.0.113.7', country: 'DE' });
  });

  test('cloudflares-headers-win-over-all-others', () => {
    const cloudflare = { 'cf-connecting-ip': '192.0.2.4', 'cf-ipcountry': 'JP', 'cf-region': 'Tokyo', 'cf-ipcity': 'Shibuya' };

    assert.deepStrictEqual(placeOf({ ...APP_ENGINE, ...FORWARDED, ...cloudflare }), { ip: '192.0.2.4', country: 'JP', region: 'Tokyo', city: 'Shibuya' });
  });
});
