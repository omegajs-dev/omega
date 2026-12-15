/**
 * The palette signs a persona in at `<localpart>@<brand host>`, the host config's
 * case table names for the same config (no host known: the page's hostname).
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const CASES = require('../../dist/vendor/config/test/brand-host-cases.js');
const { EMULATED_AUTH } = require('../lib/google-auth.js');
const { devPage } = require('../lib/dev-palette.js');

// The page the palette runs on: its hostname is the fallback when no brand host resolves.
const PAGE_HOSTNAME = 'localhost';
const PERSONA = '_test.premium-active';

/** Boot the real palette on `config`, switch to the persona, and answer each address a sign-in asked for. */
async function signInAs(config) {
  const { call, page, requests } = await devPage({ config, roster: { json: { personas: [{ localpart: PERSONA, label: 'Premium' }] } } });

  await call(({ palette }) => { palette.default(); });
  await page.waitForSelector(`option[value="${PERSONA}"]`);
  // The switch ends on a reload as that persona.
  await Promise.all([
    page.waitForNavigation({ timeout: SPAWN_TIMEOUT }),
    page.select('[aria-label="Switch account"]', PERSONA),
  ]);

  return requests(EMULATED_AUTH.password).map(({ body }) => body.email);
}

describe('dev-palette persona domain', () => {
  // One case per row of the shared table.
  for (const row of CASES) {
    const host = row.host || PAGE_HOSTNAME;

    test(`the palette signs a persona in at ${host}: ${row.name}`, async () => {
      assert.deepStrictEqual(await signInAs(row.config), [`${PERSONA}@${host}`], 'one sign-in, on the host resolvedBrandHost answers');
    });
  }
});
