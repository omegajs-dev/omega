/**
 * The project root's .gitattributes: the ONE list of the files that are content
 * and not code, each marked `linguist-documentation`. A commit of marked files
 * alone needs no test run, and nobody writes a test for one
 * (docs/shared/testing.md § What needs no test in a brand). A project adds its
 * own lines under Custom.
 */
const { renderMarked, ensureMarkedFile } = require('./marked-file');

const FILE_NAME = '.gitattributes';

// Every built-in collection of @omega.js/web: a new one there joins the list here
const CONTENT_DIRS = ['_posts', '_team', '_updates', '_alternatives'];

const PICTURE_ENDINGS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.icns', '.psd'];
const MEDIA_ENDINGS = ['.mp4', '.webm', '.mov', '.mp3', '.wav', '.ogg', '.m4a'];
const FONT_ENDINGS = ['.woff', '.woff2', '.ttf', '.otf'];

const content = (pattern) => `${pattern} linguist-documentation`;
const byEnding = (endings) => endings.map((ending) => content(`*${ending}`));

const DEFAULT_LINES = [
  '# Content: no test is written for these files, and a commit of them alone needs',
  '# no test run. Add your own under Custom; `-linguist-documentation` there makes a',
  '# file code again. See @omega.js/manager/docs/shared/testing.md.',
  ...CONTENT_DIRS.map((dir) => content(`**/${dir}/**`)),
  '',
  '# Pictures',
  ...byEnding(PICTURE_ENDINGS),
  '',
  '# Video and sound',
  ...byEnding(MEDIA_ENDINGS),
  '',
  '# Fonts',
  ...byEnding(FONT_ENDINGS),
  '',
  '# Saved translations: machine-written build input, committed, collapsed in a pull',
  '# request. See @omega.js/manager/docs/shared/translation.md.',
  `${content('**/translations/**')} linguist-generated=true`,
];

/**
 * The .gitattributes a fresh project gets and every run heals to, its Custom
 * section empty.
 * @returns {string}
 */
function renderGitattributes() {
  return renderMarked(DEFAULT_LINES);
}

/**
 * Ensure {root}/.gitattributes is that marked file, as ensureMarkedFile does.
 *
 * @param {string} root - The brand root, or the root of a website used alone
 * @param {{ dryRun?: boolean }} [options] - dryRun: the same verdict, nothing written
 * @returns {'present'|'created'|'healed'|'converged'}
 */
function ensureGitattributes(root, options) {
  return ensureMarkedFile(root, FILE_NAME, renderGitattributes(), options);
}

module.exports = { renderGitattributes, ensureGitattributes, PICTURE_ENDINGS, MEDIA_ENDINGS };
