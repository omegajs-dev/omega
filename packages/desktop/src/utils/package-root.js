/**
 * The @omega.js/desktop package's own root, the one home every module reads it
 * and its manifest from: its `test/` holds the framework scope's suites, and
 * its `dist/` the build every consumer runs.
 */
const path = require('path');

// src/utils or its dist/utils mirror, two up.
const PACKAGE_ROOT = path.resolve(__dirname, '..', '..');
// A literal path, so the main-process bundle that reaches build.js carries the manifest.
const PACKAGE_JSON = require('../../package.json');

module.exports = { PACKAGE_ROOT, PACKAGE_JSON };
