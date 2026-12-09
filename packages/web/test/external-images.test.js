/**
 * External-image guard (#154): a theme never hotlinks a picture. Classy's
 * default about/pricing pages (and the about sections behind them) shipped
 * `images.unsplash.com` URLs, so a consumer's live site pulled its own
 * default imagery off a third-party CDN — the same violation the exit
 * popup's `i.pravatar.cc` faces were fixed for. Default imagery SHIPS with
 * the framework (core/images/*, bridged to /assets/images/core) or the page
 * carries none at all.
 *
 * Scope is the theme layer plus the defaults layer (#158), where the default
 * pages, section defaults, and the sample posts/team members live. Prose
 * elsewhere may still name the hosts (the admin editor's URL input
 * placeholder, cachebreak's external-URL unit fixture) — those load nothing.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { WEB, CORE_DIR, THEMES_DIR } = require('./lib/web-target.js');
const SCAN_ROOTS = [THEMES_DIR, path.join(WEB, 'defaults')];

// Hotlink hosts the framework has already retired once.
const BANNED = [/images\.unsplash\.com/, /i\.pravatar\.cc/];

const SKIP_DIRS = new Set(['node_modules', 'dist', 'bootstrap']);
const SCAN_EXTENSIONS = new Set(['.html', '.json5', '.json', '.md', '.js', '.scss', '.css']);

/**
 * Every scannable file under a directory.
 * @param {string} dir
 * @returns {string[]}
 */
function walk(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      files.push(...walk(path.join(dir, entry.name)));
    } else if (SCAN_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

describe('external-images', () => {
  test('#154: no packaged theme or default hotlinks an image host', () => {
    const sightings = [];

    for (const file of SCAN_ROOTS.flatMap(walk)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const pattern of BANNED) {
        if (!pattern.test(text)) continue;
        const line = text.split('\n').findIndex((each) => pattern.test(each)) + 1;
        sightings.push(`${path.relative(WEB, file)}:${line}: ${pattern}`);
      }
    }

    assert.deepStrictEqual(sightings, [], `packaged imagery is hotlinked again:\n${sightings.join('\n')}`);
  });

  test('#154: the placeholder imagery the defaults point at ships with the package', () => {
    const referenced = [];
    for (const file of SCAN_ROOTS.flatMap(walk)) {
      const text = fs.readFileSync(file, 'utf8');
      referenced.push(...[...text.matchAll(/\/assets\/images\/core\/(\S+?\.jpg)/g)].map((match) => match[1]));
    }

    assert.ok(referenced.length >= 3, 'the theme defaults ride the shipped pictures');
    for (const rel of new Set(referenced)) {
      assert.ok(fs.existsSync(path.join(CORE_DIR, 'images', ...rel.split('/'))), `core/images/${rel} ships with the package`);
    }
  });
});
