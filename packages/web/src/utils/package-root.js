/**
 * The @omega.js/web package's own root, the one home every module reads it and
 * its manifest from: its `test/` holds the framework scope's suites, and its
 * shipped folders (`themes/`, `core/`, `runtime/`, `sw/`, ...) sit beside `src/`.
 */
const path = require('path');

// src/utils or its dist/utils mirror, two up.
const PACKAGE_ROOT = path.resolve(__dirname, '..', '..');
const PACKAGE_JSON = require('../../package.json');

module.exports = { PACKAGE_ROOT, PACKAGE_JSON };
