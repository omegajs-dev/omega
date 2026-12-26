/**
 * The `.json` data files of an `_includes` folder, which a template reads as
 * `site.data._includes.<path>`. One that cannot be read fails the build, as a broken
 * `omega.json5` does: its menu or sidebar would be gone from every page. That
 * `omega dev` goes on after such a save: test/commands/dev/watch/rebuild.serial.test.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildSite, BARE } = require('../lib/build.js');
const { ownSite } = require('../lib/own-site.js');

const siteData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

describe('data-includes', () => {
  test('a data file with a typo fails the build, naming the file and the reason', async () => {
    const site = ownSite(BARE);
    const file = path.join(site, '_includes', 'frontend', 'sections', 'nav.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{\n  links: [ { label: "Docs" } \n}\n');

    await assert.rejects(buildSite(site, siteData, {}, 'data-includes'), ({ message }) => {
      assert.ok(message.includes(file), message);
      assert.match(message, /invalid character '}' at 3:1/);
      return true;
    });
  });
});
