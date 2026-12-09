/**
 * Test: Verts selection scoring (pure logic)
 *
 * Eligibility filters (enabled, whitelist, blacklist, never-self), contextual
 * tag matching, vertId pin, and the weighted-random distribution shape.
 * Pure functions — called directly per the no-mock doctrine's only exception.
 */
const { isEligible, filterEligible, scoreVert, weightedPick, selectVert, normalizeHost, normalizeBrandId, parseTags } = require('../../../dist/omega/routes/verts/utils.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

function makeAd(id, overrides) {
  return {
    id,
    enabled: true,
    title: `Vert ${id}`,
    link: `https://${id}-shop.example/products`,
    weight: 1,
    targeting: { sites: [], categories: [], keywords: [] },
    whitelist: [],
    blacklist: [],
    ...overrides,
  };
}

describe('Verts selection scoring', () => {
  test('normalize-host-handles-urls-and-hosts', async () => {
    assert.strictEqual(normalizeHost('https://www.Example.com/path?q=1'), 'example.com', 'URL should normalize to bare host');
    assert.strictEqual(normalizeHost('Example.com'), 'example.com', 'Bare host should lowercase');
    assert.strictEqual(normalizeHost('example.com:8080'), 'example.com', 'Port should strip');
    assert.strictEqual(normalizeHost(''), '', 'Empty should stay empty');
    assert.strictEqual(normalizeHost(null), '', 'Null should stay empty');
  });

  test('normalize-brand-id-keeps-only-config-slugs', async () => {
    assert.strictEqual(normalizeBrandId('Daily-Build'), 'daily-build', 'A real slug should lowercase through');
    assert.strictEqual(normalizeBrandId(' omega.js '), 'omega.js', 'Surrounding whitespace should trim');
    assert.strictEqual(normalizeBrandId('utm spam&x=1'), '', 'Free text should never reach an advertiser URL');
    assert.strictEqual(normalizeBrandId('9lives'), '', 'A slug starts with a letter');
    assert.strictEqual(normalizeBrandId(''), '', 'Empty should stay empty');
    assert.strictEqual(normalizeBrandId(null), '', 'Null should stay empty');
  });

  test('parse-tags-normalizes-comma-list', async () => {
    assert.deepStrictEqual(parseTags(' Music, audio-tools ,,DEV '), ['music', 'audio-tools', 'dev'], 'Tags should trim, lowercase, drop empties');
    assert.deepStrictEqual(parseTags(''), [], 'Empty string should give no tags');
  });

  test('disabled-verts-are-ineligible', async () => {
    assert.strictEqual(isEligible(makeAd('a', { enabled: false }), 'site.example'), false, 'Disabled vert should be ineligible');
    assert.strictEqual(isEligible(makeAd('a'), 'site.example'), true, 'Enabled vert should be eligible');
  });

  test('whitelist-restricts-to-listed-hosts', async () => {
    const vert = makeAd('a', { whitelist: ['allowed.example'] });

    assert.strictEqual(isEligible(vert, 'allowed.example'), true, 'Whitelisted host should be eligible');
    assert.strictEqual(isEligible(vert, 'other.example'), false, 'Non-whitelisted host should be ineligible');
    assert.strictEqual(isEligible(vert, ''), false, 'Unknown parent should fail closed for whitelisted verts');
  });

  test('blacklist-excludes-listed-hosts', async () => {
    const vert = makeAd('a', { blacklist: ['blocked.example'] });

    assert.strictEqual(isEligible(vert, 'blocked.example'), false, 'Blacklisted host should be ineligible');
    assert.strictEqual(isEligible(vert, 'other.example'), true, 'Other hosts should be eligible');
  });

  test('never-advertise-self', async () => {
    const vert = makeAd('a', { link: 'https://www.myshop.example/promo' });

    assert.strictEqual(isEligible(vert, 'myshop.example'), false, 'Vert should never serve on its own link host');
    assert.strictEqual(isEligible(vert, 'other.example'), true, 'Vert should serve elsewhere');
  });

  test('filter-eligible-composes-all-rules', async () => {
    const verts = [
      makeAd('open'),
      makeAd('disabled', { enabled: false }),
      makeAd('blacklisted', { blacklist: ['parent.example'] }),
      makeAd('self', { link: 'https://parent.example/promo' }),
      makeAd('whitelisted-elsewhere', { whitelist: ['other.example'] }),
    ];
    const eligible = filterEligible(verts, 'parent.example');

    assert.strictEqual(eligible.length, 1, 'Only the open vert should survive');
    assert.strictEqual(eligible[0].id, 'open', 'The open vert should be the survivor');
  });

  test('tag-matching-scores-overlap', async () => {
    const vert = makeAd('a', { targeting: { sites: [], categories: ['Music'], keywords: ['audio-tools', 'dev'] } });

    assert.strictEqual(scoreVert(vert, ['music', 'audio-tools']), 2, 'Score should count overlapping tags (case-insensitive)');
    assert.strictEqual(scoreVert(vert, ['cooking']), 0, 'No overlap should score 0');
    assert.strictEqual(scoreVert(vert, []), 0, 'No request tags should be neutral (0)');
    assert.strictEqual(scoreVert(makeAd('b'), ['music']), 0, 'Untargeted vert should be neutral (0)');
  });

  test('select-prefers-top-scorers', async () => {
    const verts = [
      makeAd('untargeted'),
      makeAd('targeted', { targeting: { sites: [], categories: ['music'], keywords: ['audio'] } }),
    ];

    // The targeted vert outscores the untargeted one: always selected
    for (let i = 0; i < 25; i++) {
      const selected = selectVert(verts, { parentHost: 'site.example', tags: ['music', 'audio'] });
      assert.strictEqual(selected.id, 'targeted', 'Top scorer should always win');
    }
  });

  test('no-tags-anywhere-is-pure-weighted-shuffle', async () => {
    const verts = [makeAd('a'), makeAd('b'), makeAd('c')];
    const seen = new Set();

    for (let i = 0; i < 200; i++) {
      seen.add(selectVert(verts, { parentHost: 'site.example', tags: [] }).id);
    }

    assert.strictEqual(seen.size, 3, 'All verts should appear in the neutral shuffle');
  });

  test('adid-pin-serves-eligible-pin', async () => {
    const verts = [makeAd('a', { weight: 100 }), makeAd('b', { weight: 1 })];
    const selected = selectVert(verts, { parentHost: 'site.example', vertId: 'b' });

    assert.strictEqual(selected.id, 'b', 'Pinned eligible vert should be served regardless of weight');
  });

  test('adid-pin-ineligible-falls-through', async () => {
    const verts = [
      makeAd('open'),
      makeAd('self', { link: 'https://parent.example/promo' }),
    ];
    const selected = selectVert(verts, { parentHost: 'parent.example', vertId: 'self' });

    assert.strictEqual(selected.id, 'open', 'Ineligible pin should fall through to normal selection');
  });

  test('no-eligible-verts-returns-null', async () => {
    const verts = [makeAd('disabled', { enabled: false })];

    assert.strictEqual(selectVert(verts, { parentHost: 'site.example' }), null, 'No eligible verts should return null');
    assert.strictEqual(selectVert([], {}), null, 'Empty inventory should return null');
  });

  test('weighted-pick-is-deterministic-per-roll', async () => {
    const verts = [makeAd('a', { weight: 1 }), makeAd('b', { weight: 3 })];

    assert.strictEqual(weightedPick(verts, () => 0.1).id, 'a', 'Roll in the first quarter should pick a');
    assert.strictEqual(weightedPick(verts, () => 0.5).id, 'b', 'Roll past the first quarter should pick b');
    assert.strictEqual(weightedPick(verts, () => 0.99).id, 'b', 'High roll should pick b');
  });

  test('weight-distribution-shape', async () => {
    // weight 9 vs 1 → expected 90% share over 1000 draws (±5 sd bounds)
    const verts = [makeAd('heavy', { weight: 9 }), makeAd('light', { weight: 1 })];

    let heavy = 0;

    for (let i = 0; i < 1000; i++) {
      if (selectVert(verts, { parentHost: 'site.example' }).id === 'heavy') {
        heavy++;
      }
    }

    assert.ok(heavy >= (850), `Heavy vert should win ~90% of draws (got ${heavy}/1000)`);
    assert.ok(heavy <= (950), `Heavy vert should win ~90% of draws (got ${heavy}/1000)`);
  });

  test('invalid-weight-defaults-to-1', async () => {
    const verts = [makeAd('a', { weight: 'banana' }), makeAd('b', { weight: -5 })];
    const seen = new Set();

    for (let i = 0; i < 100; i++) {
      seen.add(selectVert(verts, {}).id);
    }

    assert.strictEqual(seen.size, 2, 'Invalid weights should behave as 1 (both verts appear)');
  });
});
