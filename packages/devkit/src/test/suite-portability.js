/**
 * The breaks a framework's shipped `test/` meets in a consumer install, where only
 * what its `files` list names ships: a require or import that is no builtin, runtime dependency,
 * own name or shipped path, a path built from a known base to an unshipped place,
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

// The path forms over a base with literal parts: a path.join or path.resolve call, a
// template literal opening with the base, and a `+` join of the base and string literals.
const PATH_CALL = /(?<![\w$.])path\.(join|resolve)\(\s*([A-Za-z_$][\w$]*)\s*(?:,([^()]*))?\)/g;
const TEMPLATE_PATH = /`\$\{\s*([A-Za-z_$][\w$]*)\s*\}((?:[^`$\\\n]|\$(?!\{))*)`/g;
const PLUS_PATH = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\+\s*((?:(?:'[^'\n]*'|"[^"\n]*")\s*\+\s*)*(?:'[^'\n]*'|"[^"\n]*"))(?!\s*\+)/g;
const DIRNAME_CALL = /(?<![\w$.])path\.dirname\(\s*([A-Za-z_$][\w$]*)\s*\)/g;
const LITERAL = /^(['"])(.*)\1$/;
const PLUS_LITERAL = /'([^'\n]*)'|"([^"\n]*)"/g;

// A constant a file builds, and the names it takes from another module: a destructuring
// require, an import list, an ES re-export list, and an ES re-export of everything.
const CONSTANT = /(?<![\w$.])const\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
const REQUIRE_NAMES = /(?<![\w$.])(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*(['"])([^'"]+)\2\s*\)/g;
const LIST_NAMES = /(?<=^[ \t]*)(?:import|export)\s*\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2/gm;
const EXPORT_ALL = /(?<=^[ \t]*)export\s*\*\s*from\s*(['"])([^'"]+)\1/gm;
const TAKEN_NAME = /^([A-Za-z_$][\w$]*)(?:\s*(?::|\bas\b)\s*([A-Za-z_$][\w$]*))?/;

// The export conditions a require or import of the package's own name can land on.
const CONDITIONS = ['node', 'require', 'import', 'default'];

// npm packs these whatever `files` says.
const ALWAYS_SHIPPED = /^(package\.json|README(\..*)?|LICEN[CS]E(\..*)?)$/i;

// The `files` entries the shipped suite needs to run from an install at all.
const SUITE_ENTRIES = ['test/', 'dist/'];

// Folders a suite makes for itself, so they need not ship: its own `test/`, and the
// package's two gitignored scratch folders.
const MADE_HERE = ['test', '.temp', '.omega'];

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

// Each path form, and the place it lands given the base table; undefined when its base is unknown.
const PATH_FORMS = [
  [PATH_CALL, (match, bases) => {
    const parts = bases.has(match[2]) && literalParts(match[3] || '');
    return parts ? path[match[1]](bases.get(match[2]), ...parts) : undefined;
  }],
  [TEMPLATE_PATH, (match, bases) => (bases.has(match[1]) ? path.resolve(`${bases.get(match[1])}${match[2]}`) : undefined)],
  [PLUS_PATH, (match, bases) => {
    if (!bases.has(match[1])) return undefined;
    const tail = [...match[2].matchAll(PLUS_LITERAL)].map((part) => part[1] ?? part[2]).join('');
    return path.resolve(`${bases.get(match[1])}${tail}`);
  }],
];

// The forms a constant that is a base may take: every path form, and a path.dirname of a base.
const BASE_FORMS = [
  ...PATH_FORMS.map(([pattern, land]) => [new RegExp(pattern.source, 'y'), land]),
  [new RegExp(DIRNAME_CALL.source, 'y'), (match, bases) => (bases.has(match[1]) ? path.dirname(bases.get(match[1])) : undefined)],
];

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
 * The file a load of the package's own name lands on, through its `exports` when it has them.
 * @param {string} packageDir - The package's root
 * @param {object} manifest - Its package.json
 * @param {string} subpath - What follows the name, empty for the name alone
 * @returns {string|undefined}
 */
function ownExport(packageDir, manifest, subpath) {
  const { exports } = manifest;
  if (!exports) return resolveRequire(packageDir, subpath || manifest.main || 'index.js');
  const subpaths = typeof exports === 'string' || !Object.keys(exports).some((key) => key.startsWith('.')) ? { '.': exports } : exports;
  let target = subpaths[subpath ? `./${subpath}` : '.'];
  while (target && typeof target === 'object') target = Object.entries(target).find(([condition]) => CONDITIONS.includes(condition))?.[1];
  return target && resolveRequire(packageDir, target);
}

/**
 * The scan cache and the base table of one package: each file read once, and each
 * file's bases worked out once, following the modules it takes names from.
 * @param {string} packageDir - The package's root, absolute
 * @param {object} manifest - Its package.json
 * @returns {{scanOf: function(string): {source: string, code: string}, basesOf: function(string): Map<string, string>}}
 */
function baseReader(packageDir, manifest) {
  const scans = new Map();
  const scanOf = (file) => {
    if (!scans.has(file)) {
      const source = stripComments(fs.readFileSync(file, 'utf8'));
      scans.set(file, { source, code: stripStrings(source) });
    }
    return scans.get(file);
  };

  // A relative specifier, or the package's own name: any other module is not followed.
  const follow = (fromFile, specifier) => {
    if (specifier.startsWith('.')) return resolveRequire(path.dirname(fromFile), specifier);
    if (specifier === manifest.name || specifier.startsWith(`${manifest.name}/`)) return ownExport(packageDir, manifest, specifier.slice(manifest.name.length + 1));
    return undefined;
  };

  // A file's bases, in source order: `__dirname`, the names it takes from a module it
  // follows, and each constant it builds from a base. A cycle reads the table so far.
  const tables = new Map();
  const basesOf = (file) => {
    if (tables.has(file)) return tables.get(file);
    const bases = new Map([['__dirname', path.dirname(file)]]);
    tables.set(file, bases);
    const scan = scanOf(file);
    const steps = [];

    // A name taken from a module whose own table holds it, renamed where the list says so.
    const imported = (specifier, pick) => () => {
      const target = follow(file, specifier);
      if (!target) return;
      for (const [name, at] of basesOf(target)) {
        const as = pick(name);
        if (as) bases.set(as, at);
      }
    };
    for (const match of [REQUIRE_NAMES, LIST_NAMES].flatMap((pattern) => codeMatches(scan, pattern))) {
      const renames = new Map(match[1].split(',').map((entry) => TAKEN_NAME.exec(entry.trim())).filter(Boolean).map((names) => [names[1], names[2] || names[1]]));
      steps.push([match.index, imported(match[3], (name) => renames.get(name))]);
    }
    for (const match of codeMatches(scan, EXPORT_ALL)) {
      steps.push([match.index, imported(match[2], (name) => name !== '__dirname' && name)]);
    }

    for (const match of codeMatches(scan, CONSTANT)) {
      steps.push([match.index, () => {
        for (const [pattern, land] of BASE_FORMS) {
          pattern.lastIndex = match.index + match[0].length;
          const form = pattern.exec(scan.source);
          const at = form && land(form, bases);
          if (!at) continue;
          bases.set(match[1], at);
          return;
        }
      }]);
    }

    for (const [, step] of steps.sort((a, b) => a[0] - b[0])) step();
    return bases;
  };

  return { scanOf, basesOf };
}

/**
 * The breaks of one suite file.
 * @param {string} file - The file, absolute, under the package's `test/`
 * @param {object} view - What `portabilityBreaks` reads once per package: `manifest`, its `runtime`
 *   dependencies, `ships(absolute)`, `relative(absolute)`, the `madeHere` folders and the base `reader`
 * @returns {string[]} One line per break, `<file>:<line> ...`
 */
function suiteBreaks(file, { manifest, runtime, ships, relative, madeHere, reader }) {
  const breaks = [];
  const scan = reader.scanOf(file);
  const { source } = scan;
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

  const bases = reader.basesOf(file);
  const paths = PATH_FORMS.flatMap(([pattern, land]) => codeMatches(scan, pattern).map((match) => [match, land(match, bases)]));
  for (const [match, resolved] of paths.sort(([a], [b]) => a.index - b.index)) {
    if (resolved && !madeHere.some((dir) => isInside(dir, resolved)) && !ships(resolved)) breaks.push(`${at(match)} reads ${relative(resolved)}, which the package does not ship`);
  }

  // A literal whose quotes are both code: one inside another string is fixture source.
  const quoted = (match) => scan.code[match.index] === match[1] && scan.code[match.index + match[0].length - 1] === match[1];
  for (const match of codeMatches(scan, STRING_LITERAL, quoted)) {
    // One that names nothing here is prose, or a path in some other tree.
    if (SRC_LITERAL.test(match[2]) && fs.existsSync(path.resolve(dir, match[2].split('${')[0]))) breaks.push(`${at(match)} names '${match[2]}', and only dist/ ships`);
  }
  return breaks;
}

/**
 * The shipped-suite breaks in one framework package.
 * @param {string} packageDir - The package's root, absolute, its `package.json` beside its `test/`
 * @param {{monorepoOnly?: string[]}} [options] - Folders or files under `test/` that run only in the monorepo by design,
 *   their breaks excused; an entry whose files hold no break is a break itself
 * @returns {string[]} One line per break, `<file>:<line> ...`; empty when the suite runs from an install
 */
function portabilityBreaks(packageDir, { monorepoOnly = [] } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  const files = manifest.files || [];
  const testDir = path.join(packageDir, 'test');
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

  const view = {
    manifest,
    runtime: { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies },
    ships,
    relative,
    madeHere: MADE_HERE.map((each) => path.join(packageDir, each)),
    reader: baseReader(packageDir, manifest),
  };
  const exemptions = monorepoOnly.map((entry) => ({ entry, at: path.join(testDir, entry), excuses: false }));

  const suites = fs.readdirSync(testDir, { recursive: true })
    .map((entry) => path.join(testDir, entry))
    .filter((file) => MODULE_FILE.test(file) && fs.lstatSync(file).isFile());

  for (const file of suites) {
    const found = suiteBreaks(file, view);
    const covering = exemptions.filter(({ at }) => isInside(at, file));
    if (!covering.length) breaks.push(...found);
    else if (found.length) covering.forEach((exemption) => { exemption.excuses = true; });
  }
  return [...breaks, ...exemptions.filter(({ excuses }) => !excuses).map(({ entry }) => `monorepoOnly lists ${entry}, which holds no break`)];
}

module.exports = { portabilityBreaks };
