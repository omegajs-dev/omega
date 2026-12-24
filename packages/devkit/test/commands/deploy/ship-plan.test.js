/**
 * ship-plan tests:
 * the one derivation every publish lane and the manage walk read. What a
 * brand's declaration ships, the keys it still owes (missingEnvKeys for
 * `publish`), and the ONE wording a missing ship credential or a missing
 * listing id is reported in.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { missingEnvKeys } = require('@omega.js/config');
const { shipPlan, shipKeyRefusal, listingPaths, listingManualStep } = require('../../../src/ship-plan.js');

const DESKTOP = { targets: { desktop: { type: 'desktop' } } };

describe('ship-plan', () => {
  test('ship-plan: an undeclared extension ships every format, each carrying its own requirements', () => {
    const plan = shipPlan({}, 'extension');

    assert.deepStrictEqual(plan.map((entry) => `${entry.platform}/${entry.format}`), ['chrome/zip', 'chrome/store', 'firefox/zip', 'firefox/store', 'edge/zip', 'edge/store']);

    const chromeStore = plan.find((entry) => entry.platform === 'chrome' && entry.format === 'store');
    assert.strictEqual(chromeStore.kind, 'store');
    assert.deepStrictEqual(chromeStore.requires, ['CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN']);
    assert.deepStrictEqual(chromeStore.listing, ['listings.chrome.id', 'listings.chrome.publisher']);
    assert.strictEqual(chromeStore.path, 'platforms.chrome.formats.store');
    assert.strictEqual(chromeStore.label, 'Chrome Web Store');
    assert.match(chromeStore.console, /^https:\/\//);

    // The firefox listing is never asked for: AMO takes the manifest's gecko id,
    // which the local scaffold pins into config
    assert.deepStrictEqual(plan.find((entry) => entry.platform === 'firefox' && entry.format === 'store').listing, []);
  });

  test('ship-plan: a dropped format leaves the plan, and a declared one keeps its options', () => {
    const plan = shipPlan({ platforms: { edge: false, chrome: { formats: { store: false } }, firefox: { formats: { store: { channel: 'unlisted' } } } } }, 'extension');

    assert.deepStrictEqual(plan.map((entry) => `${entry.platform}/${entry.format}`), ['chrome/zip', 'firefox/zip', 'firefox/store']);
    assert.deepStrictEqual(plan.find((entry) => entry.format === 'store').options, { channel: 'unlisted' });
  });

  test('ship-plan: the desktop snap owes its store credential by default, declared or not', () => {
    // The snap is on by default, so a desktop target that never mentions it owes its login
    const bare = shipPlan(DESKTOP, 'desktop').find((entry) => entry.format === 'snap');
    assert.deepStrictEqual(bare.requires, ['SNAPCRAFT_STORE_CREDENTIALS']);
    assert.strictEqual(bare.path, 'platforms.linux.formats.snap');

    const declared = shipPlan({ ...DESKTOP, platforms: { linux: { formats: { snap: { channels: ['edge'] } } } } }, 'desktop')
      .find((entry) => entry.format === 'snap');
    assert.deepStrictEqual(declared.requires, ['SNAPCRAFT_STORE_CREDENTIALS']);
    assert.strictEqual(declared.kind, 'store');

    // Turned off, the snap leaves the plan with its login
    for (const platforms of [{ linux: { formats: { snap: false } } }, { linux: false }]) {
      assert.strictEqual(shipPlan({ ...DESKTOP, platforms }, 'desktop').some((entry) => entry.format === 'snap'), false, JSON.stringify(platforms));
    }

    // A brand with no desktop target owes no desktop key
    assert.deepStrictEqual(shipPlan({}, 'desktop').find((entry) => entry.format === 'snap').requires, []);
  });

  test('ship-plan: the windows signing set narrows to the strategy in force, the default included', () => {
    const selfHosted = shipPlan({ ...DESKTOP, platforms: { windows: { signing: { strategy: 'self-hosted' } } } }, 'desktop')
      .find((entry) => entry.format === 'nsis');
    assert.deepStrictEqual(selfHosted.requires, ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']);

    const cloud = shipPlan({ ...DESKTOP, platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } } }, 'desktop')
      .find((entry) => entry.format === 'nsis');
    assert.deepStrictEqual(cloud.requires, ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT']);

    // No strategy written = self-hosted, the default, and its pair is owed
    assert.deepStrictEqual(shipPlan(DESKTOP, 'desktop').find((entry) => entry.format === 'nsis').requires, ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']);

    // Windows turned off leaves the plan with its signing set
    assert.strictEqual(shipPlan({ ...DESKTOP, platforms: { windows: false } }, 'desktop').some((entry) => entry.format === 'nsis'), false);
  });

  test('ship-plan: the publish rows name every empty key the plan requires, with its declaration and store', () => {
    const env = { CHROME_CLIENT_ID: 'id', CHROME_CLIENT_SECRET: 'secret', CHROME_REFRESH_TOKEN: 'token', FIREFOX_API_KEY: 'key', FIREFOX_API_SECRET: 'secret' };
    const missing = missingEnvKeys({}, env, { target: 'extension', verb: 'publish' });

    assert.deepStrictEqual(missing.map(({ key, path, label }) => ({ key, path, label })), [
      { key: 'EDGE_CLIENT_ID', path: 'platforms.edge.formats.store', label: 'Microsoft Edge Add-ons' },
      { key: 'EDGE_API_KEY', path: 'platforms.edge.formats.store', label: 'Microsoft Edge Add-ons' },
    ]);

    // An empty string is absent, the same rule the .env cascade applies
    const blank = missingEnvKeys({}, { CHROME_CLIENT_ID: '' }, { target: 'extension', verb: 'publish' });
    assert.strictEqual(blank.some((entry) => entry.key === 'CHROME_CLIENT_ID'), true);
  });

  test('ship-plan: the refusal names each key, its declaration, its store, and the ONE walk that collects it', () => {
    const missing = missingEnvKeys({ platforms: { chrome: false, firefox: false } }, {}, { target: 'extension', verb: 'publish' });
    const message = shipKeyRefusal(missing);

    assert.match(message, /^2 ship credential/);
    assert.match(message, /EDGE_CLIENT_ID \(required by platforms\.edge\.formats\.store\): Microsoft Edge Add-ons cannot publish without it/);
    assert.match(message, /EDGE_API_KEY \(required by platforms\.edge\.formats\.store\): Microsoft Edge Add-ons cannot publish without it/);
    assert.match(message, /omega manage --service publishing/);
  });

  test('ship-plan: a desktop target with an empty env is refused on the default formats, naming the snap\'s path', () => {
    const message = shipKeyRefusal(missingEnvKeys(DESKTOP, {}, { target: 'desktop', verb: 'publish' }));

    assert.match(message, /SNAPCRAFT_STORE_CREDENTIALS \(required by platforms\.linux\.formats\.snap\b/);
    // The refusal says the format is on by default, so a brand that never wrote it knows why
    assert.match(message, /on by default/);
    assert.match(message, /WIN_EV_TOKEN_PATH/);
    assert.match(message, /WIN_CSC_KEY_PASSWORD/);
    assert.match(message, /omega manage --service publishing/);
  });

  test('ship-plan: the manual step says create, upload, paste the config path, re-run', () => {
    const line = listingManualStep({
      label: 'Chrome Web Store',
      console: 'https://chrome.google.com/webstore/devconsole',
      paths: ['targets.extension.listings.chrome.id'],
      asset: 'extension-chrome.zip',
    });

    assert.match(line, /Chrome Web Store has no listing id yet/);
    assert.match(line, /https:\/\/chrome\.google\.com\/webstore\/devconsole/);
    assert.match(line, /extension-chrome\.zip/);
    assert.match(line, /targets\.extension\.listings\.chrome\.id/);
    assert.match(line, /re-run/);

    // The walk has no asset to point at, so it prints the same line without one
    assert.doesNotMatch(listingManualStep({ label: 'Chrome Web Store', console: 'https://x.test', paths: ['targets.extension.listings.chrome.id'] }), /upload/);
  });

  test('ship-plan: a store\'s listing paths sort into those a target declares and those it lacks', () => {
    const listing = ['listings.chrome.id', 'listings.chrome.publisher'];
    const ID = 'targets.addon.listings.chrome.id';
    const PUBLISHER = 'targets.addon.listings.chrome.publisher';

    assert.deepStrictEqual(listingPaths({}, 'addon', listing), { declared: [], missing: [ID, PUBLISHER] });
    assert.deepStrictEqual(listingPaths({ listings: { chrome: { id: 'item', publisher: '' } } }, 'addon', listing), { declared: [ID], missing: [PUBLISHER] });
    // Firefox's store needs nothing before an upload
    assert.deepStrictEqual(listingPaths({}, 'addon', []), { declared: [], missing: [] });
  });

  test('ship-plan: the manual step names every value a store lacks, and only those', () => {
    const store = { label: 'Chrome Web Store', console: 'https://x.test', asset: 'extension-chrome.zip' };
    const ID = 'targets.extension.listings.chrome.id';
    const PUBLISHER = 'targets.extension.listings.chrome.publisher';

    const both = listingManualStep({ ...store, paths: [ID, PUBLISHER] });
    for (const said of [ID, PUBLISHER, 'listing id', 'publisher ID', 'extension-chrome.zip']) assert.ok(both.includes(said), `${said} in: ${both}`);

    // A listing that exists is neither created nor uploaded by hand again
    const publisher = listingManualStep({ ...store, paths: [PUBLISHER] });
    assert.match(publisher, /Chrome Web Store has no publisher ID yet/);
    assert.ok(publisher.includes(PUBLISHER), publisher);
    assert.doesNotMatch(publisher, /create the listing|extension-chrome\.zip|listings\.chrome\.id/);

    // The publisher ID is one account of the whole company, the listing id is the brand's
    for (const line of [both, publisher]) assert.match(line, /\(the publisher ID in the company's, when the brand has one\)/);
    assert.doesNotMatch(listingManualStep({ ...store, paths: [ID] }), /company/);
  });
});
