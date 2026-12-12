/**
 * The @omega.js/backend package's own root, the one home every module reads it,
 * its manifest and its shipped templates folder from: its `package.json` is the
 * framework's manifest, its `test/` holds the package's suites, its `src/` the
 * source a watch follows.
 */
const path = require('path');

// src/utils or its dist/utils mirror, two up.
const PACKAGE_ROOT = path.resolve(__dirname, '..', '..');
const PACKAGE_JSON = require('../../package.json');
const TEMPLATES_DIR = path.join(PACKAGE_ROOT, 'templates');

module.exports = { PACKAGE_ROOT, PACKAGE_JSON, TEMPLATES_DIR };
