/**
 * productionFiles(), parse(source) and visit(node, see): the packages' production
 * code, read as code. One home for the guards that say what no production file may do.
 */
const fs = require('node:fs');
const path = require('node:path');
// acorn resolves from the monorepo root's devDependencies only; devkit declares it nowhere.
const acorn = require('acorn');

const PACKAGES_DIR = path.join(__dirname, '..', '..', '..');

// Tests and fixtures stand in for consumer code; build output and installs are not source.
const EXEMPT_PATH = /(^|\/)(test|tests|fixtures|__fixtures__|node_modules|dist|vendor)(\/|$)/;

/**
 * Every production source file: each package's src/ and web's browser runtime under core/.
 * @returns {string[]} Absolute paths
 */
function productionFiles() {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (EXEMPT_PATH.test(path.relative(PACKAGES_DIR, full))) continue;
      if (entry.isDirectory()) walk(full);
      else if (/\.[cm]?js$/.test(entry.name)) files.push(full);
    }
  };
  for (const pkg of fs.readdirSync(PACKAGES_DIR)) {
    for (const tree of ['src', 'core']) {
      const dir = path.join(PACKAGES_DIR, pkg, tree);
      if (fs.existsSync(dir)) walk(dir);
    }
  }
  return files;
}

/**
 * Module syntax first; a CommonJS file using `package` as a name parses as a script.
 * @param {string} source
 * @returns {object} acorn's program node, each node with its `loc`
 */
function parse(source) {
  const options = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, locations: true };
  try {
    return acorn.parse(source, { ...options, sourceType: 'module' });
  } catch {
    return acorn.parse(source, { ...options, sourceType: 'script' });
  }
}

/**
 * Call `see` on a node and on every node under it, a parent before its children.
 * @param {object} node
 * @param {function(object): void} see
 */
function visit(node, see) {
  if (!node || typeof node.type !== 'string') return;
  see(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => visit(child, see));
    else if (value && typeof value.type === 'string') visit(value, see);
  }
}

module.exports = { PACKAGES_DIR, productionFiles, parse, visit };
