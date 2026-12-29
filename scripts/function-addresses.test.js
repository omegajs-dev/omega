/**
 * function-addresses: omega's own source is held to the check every target runs.
 * A package or an in-repo brand calls no function by its raw address, but for
 * the files the list allows, and the list allows no file that holds none.
 * Run: npm test -- scripts/function-addresses.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, before, mkTmp, trackedFiles } = require('@omega.js/devkit/test');
const { collectFunctionAddresses } = require('@omega.js/devkit/function-addresses');
const { allow, files: extensions } = require('../packages/devkit/src/function-addresses.json');

const ROOT = path.join(__dirname, '..');
const SOURCES = ['packages', 'brands'];

// Every place in omega's source that holds one, each file by its path from the root.
let places;

describe('function-addresses: omega\'s own source', () => {
  // The check reads whole folders, and a build leaves thousands of files git ignores in ours:
  // it reads a copy of the files git knows.
  before(() => {
    const copy = mkTmp('omega-own-source-');
    const sources = trackedFiles(ROOT, SOURCES)
      .filter((file) => extensions.includes(path.extname(file)) && fs.existsSync(path.join(ROOT, file)));

    for (const file of sources) fs.cpSync(path.join(ROOT, file), path.join(copy, file));
    places = collectFunctionAddresses(copy, { dirs: SOURCES })
      .map((place) => ({ ...place, file: place.file.split(path.sep).join('/') }));
  });

  test('no package and no in-repo brand calls a function by its raw address, but for the files on the list', () => {
    const unlisted = places.filter(({ file }) => !(file in allow));

    assert.deepStrictEqual(unlisted.map(({ file, line, found }) => `${file}:${line} ${found}`), []);
  });

  test('each file on the list still holds one, so a line nobody needs is taken out', () => {
    const holding = places.map(({ file }) => file);
    // The other lines name a folder of a brand
    const own = Object.keys(allow).filter((file) => file.startsWith('packages/'));

    assert.deepStrictEqual(own.filter((file) => !holding.includes(file)), []);
  });
});
