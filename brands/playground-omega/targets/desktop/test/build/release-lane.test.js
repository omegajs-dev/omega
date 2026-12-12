/**
 * Build-layer test: the playground's release lane.
 *
 * `scripts/release-lane.js` is the BRAND-level helper both targets' deploy
 * hooks call: it prunes the target's release family on the playground's
 * releases repo down to the newest one, so a deploy leaves two live. The
 * VERSION a deploy publishes comes from `omega bump` at the brand root, not
 * from this lane, and a deploy refuses a target that drifted from it.
 *
 * Nothing here touches the network or the real brand tree: the `gh` calls run
 * through the injected `run`, and the files live in a throwaway brand tree.
 */

const fs = require('fs');
const path = require('path');

const prepareRelease = require('../../../../scripts/release-lane.js');
const assert = require('node:assert/strict');
const {
  describe, test, steps, mkTmp,
} = require('@omega.js/desktop/test');

// What `gh release list --json tagName,publishedAt` answers on the playground's
// releases repo: both target families, out of published order on purpose.
const RELEASES = [
  { tagName: 'v0.0.3', publishedAt: '2026-09-12T03:00:00Z' },
  { tagName: 'v0.0.1', publishedAt: '2026-09-10T01:00:00Z' },
  { tagName: 'v0.0.2', publishedAt: '2026-09-11T02:00:00Z' },
  { tagName: 'extension-v0.0.1', publishedAt: '2026-09-10T04:00:00Z' },
  { tagName: 'extension-v0.0.2', publishedAt: '2026-09-11T05:00:00Z' },
];

/**
 * A throwaway brand tree (`targets/desktop`) plus a `gh` recorder that answers
 * the list call with the canned releases above.
 *
 * @param {string} [brandId] - What the fake build module's config reports.
 * @returns {object} The tree paths, the recorder, the calls, the fake build module.
 */
function makeBrand(brandId) {
  const brandRoot = mkTmp('playground-release-lane-');
  const projectRoot = path.join(brandRoot, 'targets', 'desktop');
  const calls = [];

  fs.mkdirSync(projectRoot, { recursive: true });
  fs.writeFileSync(path.join(projectRoot, 'package.json'), `${JSON.stringify({ name: 'playground-desktop', version: '0.0.1', private: true }, null, 2)}\n`);

  return {
    brandRoot,
    projectRoot,
    calls,
    build: { getConfig: () => ({ brand: { id: brandId || 'playground' } }) },
    run: (args) => {
      calls.push(args);

      return args[1] === 'list' ? JSON.stringify(RELEASES) : '';
    },
  };
}

/**
 * The tags a run asked `gh` to delete, in the order it asked.
 *
 * @param {Array<string[]>} calls - Every `gh` argv the run made.
 * @returns {string[]} The deleted tags.
 */
function deletedTags(calls) {
  return calls.filter((args) => args[1] === 'delete').map((args) => args[2]);
}

describe('release-lane: the playground prunes to one release per family', () => {
  const step = steps();

  test('prunes only its OWN tag family, keeping the newest release of it', step(async () => {
    const brand = makeBrand();

    await prepareRelease({ build: brand.build, projectRoot: brand.projectRoot }, { tagFamily: /^v\d/, run: brand.run });

    const deleted = deletedTags(brand.calls);

    // The newest (v0.0.3) survives, so the deploy leaves two live releases.
    assert.deepStrictEqual(deleted.slice().sort(), ['v0.0.1', 'v0.0.2']);
    assert.strictEqual(deleted.includes('v0.0.3'), false);
    // The other target's family is untouched: one lane must never prune
    // the releases the other one is publishing into.
    assert.strictEqual(deleted.filter((tag) => tag.startsWith('extension-')).length, 0);
    // Every delete cleans the tag up too, on the hard-coded releases repo.
    for (const args of brand.calls.filter((call) => call[1] === 'delete')) {
      assert.ok(args.includes('Omega-JS-Stack/playground-releases'), `expected ${JSON.stringify(args)} to include ${JSON.stringify('Omega-JS-Stack/playground-releases')}`);
      assert.ok(args.includes('--cleanup-tag'), `expected ${JSON.stringify(args)} to include ${JSON.stringify('--cleanup-tag')}`);
      assert.ok(args.includes('--yes'), `expected ${JSON.stringify(args)} to include ${JSON.stringify('--yes')}`);
    }
  }));

  test('writes no version anywhere: the brand root owns that number (#869)', step(async () => {
    const brand = makeBrand();

    await prepareRelease({ build: brand.build, projectRoot: brand.projectRoot }, { tagFamily: /^v\d/, run: brand.run });

    const packageRaw = fs.readFileSync(path.join(brand.projectRoot, 'package.json'), 'utf8');

    assert.strictEqual(JSON.parse(packageRaw).version, '0.0.1');
    assert.ok(packageRaw.includes('\n  "version": "0.0.1"'), `expected ${JSON.stringify(packageRaw)} to include ${JSON.stringify('\n  "version": "0.0.1"')}`);
  }));

  test('refuses a foreign brand before it touches a single release', step(async () => {
    const brand = makeBrand('newsflash');

    await assert.rejects(async () => {
      await prepareRelease({ build: brand.build, projectRoot: brand.projectRoot }, { tagFamily: /^v\d/, run: brand.run });
    }, { message: /playground-releases/ });

    // The guard is FIRST: a copy of this hook into another brand can never
    // delete that brand's releases.
    assert.strictEqual(brand.calls.length, 0);
  }));
});
