/**
 * The one place a suite's own consumer site goes, so no two runs share one: a
 * fresh folder inside the package, gone when the process exits. Eleventy matches
 * its ignores against CWD-relative paths, so a site in the temp dir would leak
 * its own `_layouts/**` into the build. A build's OUTPUT has no such need: it
 * goes to `mkTmp`, as everything else a suite writes does.
 */
const fs = require('node:fs');
const path = require('node:path');

const { WEB } = require('./web-target.js');

const made = [];
process.on('exit', () => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/**
 * @param {string} [from] - a fixture site to start as a copy of; empty without one
 * @returns {string} the site's folder
 */
function ownSite(from) {
  const parent = path.join(WEB, '.omega');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'test-site-'));
  made.push(dir);
  if (from) fs.cpSync(from, dir, { recursive: true });
  return dir;
}

module.exports = { ownSite };
