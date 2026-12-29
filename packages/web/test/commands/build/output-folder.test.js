/**
 * What a build does to the folder it writes into: it empties `dist/` where it stands, so
 * nothing of an earlier build ships, and the target's own folder is not written.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, writeTree, VERB_CASE_TIMEOUT } = require('@omega.js/web/test');
const { buildSite } = require('../../../dist/build.js');
const { BARE } = require('../../lib/build.js');
const { CLIENT_ENTRY } = require('../../lib/web-target.js');

const page = (permalink) => `---\nlayout: frontend/core/base\npermalink: ${permalink}\n---\nA page.\n`;

describe('the output folder of a build', () => {
  test('a second build leaves the folder around it as it was, and keeps nothing of the first', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const target = writeTree({ 'src/pages/index.md': page('/'), 'src/pages/gone.md': page('/gone') }, 'omega-output-folder-');
    const outDir = path.join(target, 'dist');
    const build = () => buildSite({
      consumerDir: path.join(target, 'src'),
      siteData: JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8')),
      outDir,
      clientEntry: CLIENT_ENTRY,
      env: ownEnv({ OMEGA_ENVIRONMENT: 'development' }),
      skipPurge: true,
    });
    const pages = () => ['index.html', 'gone.html'].filter((file) => fs.existsSync(path.join(outDir, file)));
    // Moves when anything in the folder is made, renamed or removed
    const changedAt = () => fs.statSync(target, { bigint: true }).ctimeNs;

    await build();
    assert.deepStrictEqual(pages(), ['index.html', 'gone.html']);
    fs.rmSync(path.join(target, 'src', 'pages', 'gone.md'));
    const before = changedAt();
    await build();

    assert.deepStrictEqual(pages(), ['index.html']);
    assert.strictEqual(changedAt(), before);
  });
});
