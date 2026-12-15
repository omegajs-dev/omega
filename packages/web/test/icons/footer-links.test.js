/**
 * The footer's link-column icons: a link carries its OWN Font Awesome classes, so
 * an authored `icon: 'fa-brands fa-github'` renders as the icon it names, with
 * no name-to-markup lookup in between.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const jetpack = require('fs-jetpack');

const { buildSite, miniData, MINI } = require('../lib/build.js');
const { ownSite } = require('../lib/own-site.js');

/** The one link column the fixture override declares, as rendered markup. */
function linkColumn(html) {
  const match = html.match(/<nav class="omega-footer__col"[\s\S]*?<\/nav>/);
  assert.ok(match, 'the footer renders its link columns');
  return match[0];
}

describe('footer-link-icons', () => {
  test('a bare fa-* link icon renders, with no icons map in config', async () => {
    const root = ownSite(MINI);
    jetpack.write(
      path.join(root, '_includes', 'frontend', 'sections', 'footer.json'),
      JSON.stringify({
        links: [{ label: 'Community', links: [{ label: 'GitHub', href: 'https://github.com/minico', icon: 'fa-brands fa-github' }] }],
        socials: { enabled: false },
        copyright: { enabled: true },
      }),
    );

    const column = linkColumn((await buildSite(root, miniData, {}, 'footer-link-icons')).get('/'));

    assert.ok(column.includes('fa-brands fa-github'), `the authored classes reach the markup: ${column}`);
    assert.ok(column.includes('GitHub'), 'beside the label the link carries');
  });
});
