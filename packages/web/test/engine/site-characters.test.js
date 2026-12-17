/**
 * `site.characters`, the literal-character set the core templates
 * interpolate. head.html's copyright meta reads `site.characters.copyright`;
 * nothing in OMEGA defined the set, so every page fleet-wide shipped
 * `content=" 2026 Brand"`. The engine composes it beside site.omega (the
 * other UJM-runtime site values the core includes read).
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/web/test');
const { buildWith, miniData } = require('../lib/build.js');

describe('site-characters', () => {
  test('the copyright meta carries the © character, the year, and the brand', async () => {
    const pages = await buildWith(miniData, {}, 'site-characters');
    const html = pages.get('/');
    const match = html.match(/<meta name="copyright" content="([^"]*)"/);

    assert.ok(match, 'the head renders a copyright meta');
    assert.strictEqual(match[1], `© ${new Date().getUTCFullYear()} MiniCo`);
  });

  test('the copyright year is the UTC year, wherever the build runs', async (t) => {
    // TZ belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'Pacific/Kiritimati' }));
    // Already New Year's Day in Kiritimati, still New Year's Eve in UTC
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T12:00:00Z') });

    const pages = await buildWith(miniData, {}, 'site-characters-utc');
    const match = pages.get('/').match(/<meta name="copyright" content="([^"]*)"/);

    assert.strictEqual(match[1], '© 2026 MiniCo');
  });

  test('a brand may override a character; the rest of the set still stands', async () => {
    const pages = await buildWith(
      { ...miniData, characters: { copyright: '(c)' } },
      {},
      'site-characters-override',
    );
    const html = pages.get('/');

    assert.ok(html.includes(`<meta name="copyright" content="(c) ${new Date().getUTCFullYear()} MiniCo"`), 'the brand value wins');
  });
});
