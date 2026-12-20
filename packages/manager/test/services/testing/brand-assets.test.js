/**
 * Testing service: the live brand-asset probes. After the homepage passes, a
 * brand whose logo source is `assets/logo/brandmark.svg` has its live favicon
 * and brandmark asked for; a miss fails naming the URL, and a dry run lists
 * the probes instead of making them.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole, mkTmp } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const {
  HOMEPAGE, GIT_CMD, stageBrand, seedDeployRecord, brandConfig, stageWebTarget, fakeExec, runService,
} = require('../../lib/testing-fixtures.js');
const { liveSite } = require('../../lib/live-site.js');

const FAVICON = 'https://fixture-brand.test/favicon.ico';
const BRANDMARK = 'https://fixture-brand.test/assets/images/brand/brandmark.png';

/**
 * A deployed web-only brand carrying the given `assets/logo/` files, its company
 * tree holding `companyLogo`, its site live and answering `answers`.
 */
async function runAssetProbes(t, { logo = ['brandmark.svg'], companyLogo = [], answers = {}, options = {} } = {}) {
  const root = stageBrand();
  const companyRoot = mkTmp('omega-testing-company-');
  seedDeployRecord(root, 'web');
  for (const file of logo) jetpack.write(join(root, 'assets', 'logo', file), '<svg/>');
  for (const file of companyLogo) jetpack.write(join(companyRoot, 'assets', 'logo', file), '<svg/>');
  const fetch = await liveSite(t, { [HOMEPAGE]: 200, ...answers });
  const exec = fakeExec({ [GIT_CMD]: '' });
  const report = await runService(brandConfig({ targets: { web: { type: 'web' } } }), { root, companyRoot, targets: [stageWebTarget(root)], fetch, exec, options });
  return { report, fetch };
}

describe('testing-brand-assets', () => {
  test('testing: a brandmark source → the live favicon and brandmark are probed after the homepage, 200 passes', async (t) => {
    const { report, fetch } = await runAssetProbes(t, { answers: { [FAVICON]: 200, [BRANDMARK]: 200 } });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual([fetch.calls[0], ...fetch.calls.slice(1).sort()], [HOMEPAGE, BRANDMARK, FAVICON], 'the homepage first');
  });

  test('testing: a brandmark only the company holds is the site\'s too, so both assets are probed', async (t) => {
    const { report, fetch } = await runAssetProbes(t, { logo: [], companyLogo: ['brandmark.svg'], answers: { [FAVICON]: 200, [BRANDMARK]: 200 } });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual(fetch.calls.slice(1).sort(), [BRANDMARK, FAVICON]);
  });

  test('testing: a live brand asset answering 404 fails the service, naming the URL', async (t) => {
    const { report } = await runAssetProbes(t, { answers: { [FAVICON]: 200 } });

    assert.strictEqual(report.status, 'error');
    const { failed } = report.output.results;
    assert.ok(failed.length === 1 && failed[0].error.includes(BRANDMARK), JSON.stringify(failed));
  });

  test('testing: no logo sources → neither asset is probed', async (t) => {
    const { report, fetch } = await runAssetProbes(t, { logo: [] });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual(fetch.calls, [HOMEPAGE]);
  });

  test('testing: a wordmark with no brandmark source → neither asset is probed', async (t) => {
    const { report, fetch } = await runAssetProbes(t, { logo: ['wordmark.svg'] });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual(fetch.calls, [HOMEPAGE]);
  });

  test('testing: dry-run with a brandmark source lists both asset probes and fetches nothing', async (t) => {
    const lines = captureConsole(t);
    const { fetch } = await runAssetProbes(t, { options: { dryRun: true } });

    assert.deepStrictEqual(fetch.calls, []);
    for (const url of [FAVICON, BRANDMARK]) {
      assert.ok(lines.some((line) => line.includes('would') && line.includes(url)), `a would-line for ${url}`);
    }
  });
});
