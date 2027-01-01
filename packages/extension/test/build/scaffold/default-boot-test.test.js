// The boot test the defaults scaffold ships to every consumer, run by the real
// `omega test` in a scratch built target whose packaged manifest each case writes:
// it fails when that manifest carries no brand origin, passes when it does, and
// asserts nothing until the brand declares a url, or where it let no site in.

const fs   = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, steps, marked, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/extension/test');
const { extensionTarget, runVerb, PACKAGE_ROOT } = require('../../lib/_extension-target.js');

const DEFAULT_BOOT_TEST = path.join(PACKAGE_ROOT, 'dist', 'defaults', 'test', 'boot', 'externally-connectable.test.js');
const CASE = 'externally_connectable.matches carries the brand origin';

/**
 * Run the scaffolded boot test in a scratch target built with `manifest` over the
 * fixture's own, under `config` when one is given.
 * @param {string|undefined} config - The target's config/omega.json5
 * @param {object} manifest - Keys written over the packaged manifest's
 * @returns {Promise<{status: number|null, output: string}>}
 */
async function runFrom(config, manifest) {
  const files = { 'test/boot/externally-connectable.test.js': fs.readFileSync(DEFAULT_BOOT_TEST, 'utf8') };
  if (config) files['config/omega.json5'] = config;
  const dir = extensionTarget(files, { built: true });
  const file = path.join(dir, 'packaged', 'chrome', 'raw', 'manifest.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...manifest }, null, 2));
  return runVerb(dir, [], { timeout: VERB_TIMEOUT });
}

const TARGETS = `targets: { extension: { type: 'extension' } }`;
const BRAND = `{ brand: { id: 'staged', name: 'Staged', url: 'https://staged.example.com' }, ${TARGETS} }`;

describe('the scaffolded default boot test: externally_connectable', () => {
  const step = steps();

  test('passes when the packaged manifest carries the brand origin', { timeout: VERB_CASE_TIMEOUT }, step(async () => {
    // A dev build carries the dev origin too: the brand origin is what it asserts
    const run = await runFrom(BRAND, { externally_connectable: { matches: ['https://staged.example.com/*', 'https://localhost:4000/*'] } });
    assert.strictEqual(run.status, 0, run.output);
    assert.ok(marked(run.output, '✓', CASE), run.output);
  }));

  test('FAILS on a packaged manifest carrying only the dev origin', { timeout: VERB_TIMEOUT + VERB_CASE_TIMEOUT }, step(async () => {
    const devOnly = await runFrom(BRAND, { externally_connectable: { matches: ['https://localhost:4000/*'] } });
    assert.strictEqual(devOnly.status, 1, devOnly.output);
    assert.ok(marked(devOnly.output, '✗', CASE), devOnly.output);

    // ...and on a manifest with no externally_connectable at all
    const none = await runFrom(BRAND, { name: 'Staged' });
    assert.strictEqual(none.status, 1, none.output);
    assert.ok(marked(none.output, '✗', CASE), none.output);
  }));

  test('asserts nothing on a manifest whose key lets no site in', { timeout: VERB_TIMEOUT + VERB_CASE_TIMEOUT }, step(async () => {
    const closed = await runFrom(BRAND, { externally_connectable: { ids: [], matches: [] } });
    assert.strictEqual(closed.status, 0, closed.output);
    assert.ok(marked(closed.output, '✓', CASE), closed.output);

    // ...and on the key a brand wrote with `matches: null`
    const idsAlone = await runFrom(BRAND, { externally_connectable: { ids: [] } });
    assert.strictEqual(idsAlone.status, 0, idsAlone.output);
    assert.ok(marked(idsAlone.output, '✓', CASE), idsAlone.output);
  }));

  test('asserts nothing until the brand declares a url', { timeout: VERB_CASE_TIMEOUT }, step(async () => {
    // The verb's scaffold merges the template's url into a config that has none,
    // so an empty url is how a target reaches this case through `omega test`.
    const run = await runFrom(`{ brand: { id: 'staged', name: 'Staged', url: '' }, ${TARGETS} }`, { name: 'Staged' });
    assert.strictEqual(run.status, 0, run.output);
    assert.ok(marked(run.output, '✓', CASE), run.output);
  }));
});
