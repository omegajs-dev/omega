/**
 * private-refs tests: the self-containment gate's reference shape has ONE
 * home, devkit's PRIVATE_REFERENCE, and every reader derives it: vendor.test's
 * dist assertions read the export, and release-check scans with scanTree.
 * Each reader must catch every whitespace form a shipped raw reference can take.
 *
 * Run: npm test -- scripts/private-refs.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { PRIVATE_REFERENCE } = require('../packages/devkit/tools/vendor');
const { scanTree } = require('./private-refs.js');

// The forms a line-bound or `\s`-less grep misses.
const WHITESPACE_FORMS = {
  'spaced-require.js': `const config = require( '@omega.js/config');\n`,
  'from-newline.mjs': `import { track } from\n  '@omega.js/analytics';\n`,
  'spaced-import.cjs': `const load = () => import (  '@omega.js/analytics');\n`,
  'types.d.mts': `export * from\n  '@omega.js/devkit/test';\n`,
};

// A tree holding every whitespace form plus lines that are NOT private references.
function fixtureTree() {
  const dir = mkTmp('private-refs-');
  for (const [name, contents] of Object.entries(WHITESPACE_FORMS)) {
    fs.writeFileSync(path.join(dir, name), contents);
  }
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'clean.js'), [
    `const client = require('@omega.js/client');`,
    `const tag = '[@omega.js/config:load]';`,
    `module.exports = { client, tag };`,
  ].join('\n'));
  return dir;
}

describe('private-refs', () => {
  test('PRIVATE_REFERENCE: every whitespace form is a hit', () => {
    for (const [name, contents] of Object.entries(WHITESPACE_FORMS)) {
      assert.match(contents, PRIVATE_REFERENCE, `${name} is invisible to the export`);
    }
  });

  test('scanTree: every whitespace form is a hit, reported at its line; published refs and prose are not', () => {
    const dir = fixtureTree();

    const { hits, files } = scanTree(dir);

    assert.deepStrictEqual(hits.sort(), ['from-newline.mjs:1', 'spaced-import.cjs:1', 'spaced-require.js:1', 'types.d.mts:1']);
    assert.strictEqual(files, 5);
  });
});
