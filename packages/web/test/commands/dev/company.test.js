/**
 * `omega dev` in a brand of a company: the running server renders through a theme and
 * serves a favicon only the company holds. The company tree is as a deploy's runner
 * holds it, the generated layer beside the brand config.
 */
const assert = require('node:assert/strict');
const { describe, test, VERB_CASE_TIMEOUT } = require('@omega.js/web/test');
const { startDevRun } = require('../../lib/dev-run.js');

const CARRIED = 'config/company-resolved';

describe('omega dev in a brand of a company', () => {
  test('serves the company\'s theme and the favicon made from its brandmark', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const { url, dev } = await startDevRun(t, { 'src/pages/skin.html': '---\nlayout: skin\npermalink: /skin\n---\nhello' }, {
      brand: {
        'config/omega.json5': `{
          brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
          company: { id: 'dev-fixture-co' },
          theme: { id: 'company-skin' },
          targets: { web: { type: 'web' } },
        }`,
        [`${CARRIED}.json5`]: `{ config: {}, company: { id: 'dev-fixture-co', name: 'Fixture Co' } }`,
        [`${CARRIED}/assets/logo/brandmark.svg`]: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#ff0000"/></svg>',
        [`${CARRIED}/themes/company-skin/_layouts/skin.html`]: '<main id="company-skin">{{ content }}</main>',
      },
    });

    assert.match(await (await fetch(`${url}/skin`)).text(), /<main id="company-skin">\s*hello/, dev.output());
    assert.strictEqual((await fetch(`${url}/favicon.ico`)).status, 200);
  });
});
