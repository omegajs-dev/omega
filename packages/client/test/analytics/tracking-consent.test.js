/**
 * The one rule for a script that needs a visitor's yes (`src/modules/tracking-consent.js`): the
 * consent record answers where the page has one. Where it has none, a website counts as a no,
 * and an extension's page or an app's window, which have nobody to ask, as a yes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage, PAGE_CONFIG, SRC } = require('../lib/door.js');

const modules = {
  tracking: path.join(SRC, 'modules', 'tracking-consent.js'),
  consent: path.join(__dirname, '..', 'lib', 'page', 'consent.js'),
};

/** What the rule answers for each category, on a page of <runtime> whose record is <record>, null for none. */
async function allowed(runtime, record) {
  const { call } = await clientPage({ modules, config: { ...PAGE_CONFIG, runtime } });
  return call(({ omega, tracking, consent }, given) => {
    if (given) consent.giveRecord(omega, given);
    return { analytics: tracking.allowsTracking(omega, 'analytics'), marketing: tracking.allowsTracking(omega, 'marketing') };
  }, record);
}

describe('tracking-consent', () => {
  for (const [runtime, withoutRecord] of [['web', false], ['browser-extension', true], ['electron', true]]) {
    test(`allowsTracking() answers what the record says for each category, on a page of ${runtime}`, async () => {
      const record = { analytics: true, marketing: false };
      assert.deepStrictEqual(await allowed(runtime, record), record);
    });

    test(`allowsTracking() with no record is a ${withoutRecord ? 'yes' : 'no'} on a page of ${runtime}`, async () => {
      assert.deepStrictEqual(await allowed(runtime, null), { analytics: withoutRecord, marketing: withoutRecord });
    });
  }

  test('onTrackingAnswer() tells its listener each later answer on its category, until it is stopped', async () => {
    const { call } = await clientPage({ modules, config: PAGE_CONFIG });
    const heard = await call(({ omega, tracking, consent }) => {
      const answer = consent.giveRecord(omega, { analytics: false, marketing: false });
      const told = { analytics: [], marketing: [] };
      const stop = tracking.onTrackingAnswer(omega, 'analytics', (allows) => told.analytics.push(allows));
      tracking.onTrackingAnswer(omega, 'marketing', (allows) => told.marketing.push(allows));

      answer({ analytics: true, marketing: false });
      answer({ analytics: false, marketing: true });
      stop();
      answer({ analytics: true, marketing: true });
      return told;
    });
    assert.deepStrictEqual(heard, { analytics: [true, false], marketing: [false, true, true] });
  });

  test('onTrackingAnswer() follows nothing where there is no record, and can be stopped all the same', async () => {
    const { call } = await clientPage({ modules, config: { ...PAGE_CONFIG, runtime: 'electron' } });
    const heard = await call(({ omega, tracking }) => {
      const told = [];
      tracking.onTrackingAnswer(omega, 'analytics', (allows) => told.push(allows))();
      return told;
    });
    assert.deepStrictEqual(heard, []);
  });
});
