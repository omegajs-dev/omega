/**
 * The breaks a framework's shipped `test/` meets in a consumer install, where only
 * what its `files` list names ships: a require or import that is no builtin, runtime dependency,
 * own name or shipped path, a `__dirname` path out of `test/` to an unshipped place,
 * and a string literal naming the source tree. Each framework pins it to `[]`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');
const { MODULE_FILE, packageName, stripComments, stripStrings } = require('../load-forms.js');
const { isInside } = require('../typed-path.js');

// A require or require.resolve with a quoted specifier, and the same with a backtick
// one: everything before its first `${` is static, and the folder that names must ship.
const REQUIRE_CALL = /(?<![\w$.])require(?:\.resolve)?\(\s*(['"])([^'"]+)\1\s*\)/g;
const TEMPLATE_REQUIRE = /(?<![\w$.])require(?:\.resolve)?\(\s*`([^`]+)`\s*\)/g;

// An ES suite's static loads (`import ... from`, `export ... from`, a bare `import`), each its own
// statement, so anchored to a line's start: a check's regex literal holding one is no load.
const STATIC_LOAD = /(?<=^[ \t]*)(?:import|export)\b(?:[^'"`;()=]*?\bfrom)?\s*(['"])([^'"]+)\1/gm;
const DYNAMIC_IMPORT = /(?<![\w$.])import\s*\(\s*(['"])([^'"\\]+)\1/g;

// Any string literal, and the shape of a file-relative one naming the package's source tree.
const STRING_LITERAL = /(['"`])([^'"`\n]*)\1/g;
const SRC_LITERAL = /^(\.\.\/)+src\//;

// A path.join or path.resolve off a `__dirname`-rooted base, and the file-local
// constants that are such a base themselves (`const ROOT = path.join(__dirname, '..')`).
const PATH_CALL = /\bpath\.(?:join|resolve)\(\s*([A-Za-z_$][\w$]*)\s*,([^()]*)\)/g;
const ROOT_CONSTANT = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*path\.(?:join|resolve)\(\s*__dirname\s*,([^()]*)\)/g;
const LITERAL = /^(['"])(.*)\1$/;

// npm packs these whatever `files` says.
const ALWAYS_SHIPPED = /^(package\.json|README(\..*)?|LICEN[CS]E(\..*)?)$/i;

// The `files` entries the shipped suite needs to run from an install at all.
const SUITE_ENTRIES = ['test/', 'dist/'];

// Folders a suite makes for itself, so they need not ship: its own `test/`, and the
// package's gitignored scratch folder.
const MADE_HERE = ['test', '.temp'];

/**
 * The matches of `pattern` that sit in code: outside every comment, and with the
 * match's first character outside every string, so fixture source a suite writes
 * as a string is no load of its own.
 * @param {{source: string, code: string}} file - The source with comments blanked, and with strings blanked too
 * @param {RegExp} pattern - A global pattern
 * @param {function(RegExpMatchArray): boolean} [inCode] - Whether a match sits in code; its first character by default
 * @returns {RegExpMatchArray[]}
 */
function codeMatches({ source, code }, pattern, inCode = (match) => code[match.index] !== ' ') {
  return [...source.matchAll(pattern)].filter(inCode);
}

/**
 * The literal parts of a path.join argument list, or null when one is an expression.
 * @param {string} args - The text between the base's comma and the closing paren
 * @returns {string[]|null}
 */
function literalParts(args) {
  const parts = [];
  for (const argument of args.split(',')) {
    const trimmed = argument.trim();
    if (!trimmed) continue;
    const match = LITERAL.exec(trimmed);
    if (!match) return null;
    parts.push(match[2]);
  }
  return parts;
}

/**
 * Where a relative specifier lands the way require resolves it: as written, `.js`, `/index.js`.
 * @param {string} fromDir - The requiring file's folder
 * @param {string} specifier - The relative specifier
 * @returns {string|undefined} The file, when one exists
 */
function resolveRequire(fromDir, specifier) {
  const base = path.resolve(fromDir, specifier);
  return [base, `${base}.js`, path.join(base, 'index.js')].find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
}

/**
 * The shipped-suite breaks in one framework package.
 * @param {string} packageDir - The package's root, absolute, its `package.json` beside its `test/`
 * @param {{monorepoOnly?: string[]}} [options] - Folders or files under `test/` that run only in the monorepo by design, left out
 * @returns {string[]} One line per break, `<file>:<line> ...`; empty when the suite runs from an install
 */
function portabilityBreaks(packageDir, { monorepoOnly = [] } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  const files = manifest.files || [];
  const runtime = { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
  const testDir = path.join(packageDir, 'test');
  const under = (at, dirs) => dirs.some((dir) => isInside(dir, at));
  const skipped = monorepoOnly.map((each) => path.join(testDir, each));
  const madeHere = MADE_HERE.map((each) => path.join(packageDir, each));
  const breaks = SUITE_ENTRIES.filter((entry) => !files.includes(entry)).map((entry) => `package.json files does not list ${entry}`);

  const relative = (absolute) => path.relative(packageDir, absolute).split(path.sep).join('/');

  // `files` is the shipped set: an entry ships what is under it and the folders above
  // it up to the package root, which counts itself.
  const shipped = files.map((entry) => path.join(packageDir, entry));
  const ships = (absolute) => {
    if (!isInside(packageDir, absolute)) return false;
    if (absolute === packageDir || ALWAYS_SHIPPED.test(relative(absolute))) return true;
    return shipped.some((root) => isInside(root, absolute) || isInside(absolute, root));
  };

  const suites = fs.readdirSync(testDir, { recursive: true })
    .map((entry) => path.join(testDir, entry))
    .filter((file) => MODULE_FILE.test(file) && fs.lstatSync(file).isFile() && !under(file, skipped));

  for (const file of suites) {
    const source = stripComments(fs.readFileSync(file, 'utf8'));
    const scan = { source, code: stripStrings(source) };
    const at = (match) => `${relative(file)}:${source.slice(0, match.index).split('\n').length}`;
    const dir = path.dirname(file);

    for (const match of [REQUIRE_CALL, STATIC_LOAD, DYNAMIC_IMPORT].flatMap((pattern) => codeMatches(scan, pattern))) {
      const specifier = match[2];
      if (specifier.startsWith('.')) {
        const resolved = resolveRequire(dir, specifier);
        if (!resolved) breaks.push(`${at(match)} requires '${specifier}', which does not resolve`);
        else if (!ships(resolved)) breaks.push(`${at(match)} requires '${specifier}', which the package does not ship`);
      } else if (!specifier.startsWith('/')) {
        const name = packageName(specifier);
        if (!isBuiltin(name) && !runtime[name] && name !== manifest.name) breaks.push(`${at(match)} requires '${specifier}', which is no builtin or runtime dependency`);
      }
    }

    for (const match of codeMatches(scan, TEMPLATE_REQUIRE)) {
      if (!match[1].startsWith('.')) continue;
      if (!ships(path.dirname(path.resolve(dir, `${match[1].split('${')[0]}#`)))) breaks.push(`${at(match)} requires \`${match[1]}\` out of a folder the package does not ship`);
    }

    const roots = new Map([['__dirname', dir]]);
    for (const match of codeMatches(scan, ROOT_CONSTANT)) {
      const parts = literalParts(match[2]);
      if (parts) roots.set(match[1], path.resolve(dir, ...parts));
    }
    for (const match of codeMatches(scan, PATH_CALL)) {
      const root = roots.get(match[1]);
      const parts = root && literalParts(match[2]);
      if (!parts) continue;
      const resolved = path.resolve(root, ...parts);
      if (!under(resolved, madeHere) && !ships(resolved)) breaks.push(`${at(match)} reads ${relative(resolved)}, which the package does not ship`);
    }

    // A literal whose quotes are both code: one inside another string is fixture source.
    const quoted = (match) => scan.code[match.index] === match[1] && scan.code[match.index + match[0].length - 1] === match[1];
    for (const match of codeMatches(scan, STRING_LITERAL, quoted)) {
      // One that names nothing here is prose, or a path in some other tree.
      if (SRC_LITERAL.test(match[2]) && fs.existsSync(path.resolve(dir, match[2].split('${')[0]))) breaks.push(`${at(match)} names '${match[2]}', and only dist/ ships`);
    }
  }
  return breaks;
}

module.exports = { portabilityBreaks };
