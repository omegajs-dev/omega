/**
 * Region detection (`core/js/libs/consent-region.js`): is a visitor asked BEFORE
 * anything loads (opt-in) or told after (opt-out)?
 *
 * The zone list has to hold on its own: wrong in the permissive direction, it
 * loads a tracker on someone the law protects. A zone the runtime cannot place is
 * opt-in too, on purpose.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, loadModule } = require('@omega.js/web/test');
const path = require('node:path');
const { CORE_DIR } = require('../../lib/web-target.js');

const CORE_JS = path.join(CORE_DIR, 'js');
const ENTRY = path.join(CORE_JS, 'libs', 'consent-region.js');

function load() {
  return loadModule(ENTRY);
}

describe('consent-region', () => {
  test('every Europe/* zone is opt-in', async () => {
    const { requiresOptIn } = await load();

    for (const zone of ['Europe/Berlin', 'Europe/Paris', 'Europe/Dublin', 'Europe/London', 'Europe/Lisbon', 'Europe/Warsaw']) {
      assert.strictEqual(requiresOptIn(zone), true, `${zone} needs consent before anything loads`);
    }

    // Zone names are matched case-insensitively, because Intl accepts them that
    // way: a case-sensitive prefix test read `europe/berlin` as unplaceable, and
    // "unplaceable" is the branch that then has to guess.
    assert.strictEqual(requiresOptIn('europe/berlin'), true, 'casing never changes the answer');
  });

  test('the four EEA zones outside the Europe/ prefix are opt-in too', async () => {
    const { requiresOptIn } = await load();

    // The prefix alone misses these: Iceland, the Canaries, Madeira, the Azores.
    for (const zone of ['Atlantic/Reykjavik', 'Atlantic/Canary', 'Atlantic/Madeira', 'Atlantic/Azores']) {
      assert.strictEqual(requiresOptIn(zone), true, `${zone} is in the EEA`);
    }
  });

  test('so is every zone of an EU country that lies elsewhere: Cyprus, Ceuta and the French islands', async () => {
    const { requiresOptIn } = await load();

    for (const zone of [
      'Asia/Nicosia', 'Asia/Famagusta', 'Africa/Ceuta',
      'America/Guadeloupe', 'America/Martinique', 'America/Cayenne', 'America/Marigot', 'Indian/Reunion', 'Indian/Mayotte',
    ]) {
      assert.strictEqual(requiresOptIn(zone), true, `${zone} is in the EU`);
    }
  });

  test('Brazil is opt-in (LGPD), every one of its zones', async () => {
    const { requiresOptIn } = await load();

    // Brazil spans four offsets and sixteen IANA zones; the roster carries all of
    // them, because a São Paulo rule that misses Manaus is not a rule.
    for (const zone of [
      'America/Sao_Paulo', 'America/Bahia', 'America/Fortaleza', 'America/Recife',
      'America/Araguaina', 'America/Maceio', 'America/Belem', 'America/Santarem',
      'America/Campo_Grande', 'America/Cuiaba', 'America/Boa_Vista', 'America/Porto_Velho',
      'America/Manaus', 'America/Eirunepe', 'America/Rio_Branco', 'America/Noronha',
    ]) {
      assert.strictEqual(requiresOptIn(zone), true, `${zone} is Brazil, and the LGPD wants the question first`);
    }
  });

  test('China is opt-in (PIPL)', async () => {
    const { requiresOptIn } = await load();

    for (const zone of ['Asia/Shanghai', 'Asia/Urumqi']) {
      assert.strictEqual(requiresOptIn(zone), true, `${zone} is China`);
    }
  });

  test('South Korea is opt-in (PIPA)', async () => {
    const { requiresOptIn } = await load();

    assert.strictEqual(requiresOptIn('Asia/Seoul'), true, 'Seoul is South Korea');
  });

  test('the rest of the world is opt-out', async () => {
    const { requiresOptIn } = await load();

    for (const zone of ['America/New_York', 'America/Los_Angeles', 'America/Toronto', 'Asia/Tokyo', 'Australia/Sydney', 'Africa/Cairo', 'UTC']) {
      assert.strictEqual(requiresOptIn(zone), false, `${zone} loads its scripts and gets the informational banner`);
    }

    // Canada is the roster's clearest "stay out": Quebec's Law 25 is real, but
    // America/Montreal is an ALIAS of America/Toronto, so an opt-in Quebec would
    // drag every Ontario visitor in with it: no zone, no entry.
    assert.strictEqual(requiresOptIn('America/Montreal'), false, 'Quebec cannot be isolated from Toronto');
  });

  test('a missing or unplaceable timezone fails toward compliance', async () => {
    const { requiresOptIn } = await load();

    // Missing: the browser had no answer for us, which is what detectTimeZone()
    // hands back when Intl is absent or throws.
    for (const value of ['', '   ', null, 42]) {
      assert.strictEqual(requiresOptIn(value), true, `${JSON.stringify(value)} tells us nothing, so we ask first`);
    }

    // Unplaceable: a string that is not a zone the runtime knows tells us nothing
    // either: reading it as "not Europe" is the one guess that costs something.
    for (const zone of ['Mars/Olympus', 'Nowhere', 'Europe']) {
      assert.strictEqual(requiresOptIn(zone), true, `${zone} is not a zone we can place`);
    }
  });

  test('detectRegion names the regime the consent record stores', async () => {
    const { detectRegion } = await load();

    assert.strictEqual(detectRegion('Europe/Berlin'), 'opt-in');
    assert.strictEqual(detectRegion('America/New_York'), 'opt-out');
    assert.strictEqual(detectRegion(''), 'opt-in');
  });

  test('with no argument it reads the browser\'s own timezone', async () => {
    const page = await casePage({ timeZone: 'Europe/Berlin' });
    await page.load({ region: ENTRY });
    const detect = () => page.call(({ region }) => ({ zone: region.detectTimeZone(), optIn: region.requiresOptIn() }));

    assert.deepStrictEqual(await detect(), { zone: 'Europe/Berlin', optIn: true }, 'a Berlin browser is opt-in without being told');

    await page.page.emulateTimezone('America/New_York');
    assert.deepStrictEqual(await detect(), { zone: 'America/New_York', optIn: false }, 'a New York browser is opt-out');
  });
});
