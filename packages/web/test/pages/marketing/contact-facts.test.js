/**
 * The contact page's facts rail. A fact's number is text, never markup: a raw
 * `<15m` reads as a tag to the production minifier, which then eats the value's
 * closing `</span>` and the item's `</div>`. Pinned over a real production build
 * (the minifier is production-only) of a brand's own contact page.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { buildSite, BARE } = require('../../lib/build.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

/** A brand's /contact on the packaged layout, its own facts in the sidecar. */
function makeConsumer(numbers) {
  const consumerDir = path.join(mkTmp('omega-contact-facts-'), 'src');
  fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
  fs.writeFileSync(
    path.join(consumerDir, 'pages', 'contact.md'),
    ['---', 'layout: blueprint/contact', 'permalink: /contact', '---', ''].join('\n'),
  );
  fs.writeFileSync(
    path.join(consumerDir, 'pages', 'contact.11tydata.json'),
    JSON.stringify({ stats: { items: numbers.map((number) => ({ number, label: 'Fact', sublabel: 'Line' })) } }),
  );

  return consumerDir;
}

describe('contact-facts', () => {
  test('a fact whose number starts with an angle bracket prints it, and the facts stay siblings', async () => {
    const consumerDir = makeConsumer(['<15m', '&lt;2h', '24/7']);
    const pages = await buildSite(consumerDir, bareData, { environment: 'production' }, 'contact-facts');
    const html = pages.get('/contact');
    assert.ok(html, 'the contact page built');

    const values = [...html.matchAll(/data-omega-countup>([^<]*)<\/span>/g)].map(([, value]) => value);
    assert.deepStrictEqual(values, ['&lt;15m', '&lt;2h', '24/7'], 'every value prints as text and closes its own span');
    assert.strictEqual((html.match(/omega-facts__sub/g) || []).length, 3, 'and each keeps its sublabel');
  });
});
