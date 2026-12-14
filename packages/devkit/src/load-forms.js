/**
 * The ONE scanner of the forms that load a package by name: `require('<pkg>')`,
 * `import ... from` and `export ... from '<pkg>'`, `import('<pkg>')` and a bare
 * `import '<pkg>'`, read after comments are blanked. Stdlib-only, like every vendorable module.
 */

// A file Node loads as a module, whichever of its three names it takes.
const MODULE_FILE = /\.[cm]?js$/;

// A module, or the types TypeScript reads beside a `.mjs` one: every shipped file that names packages.
const LOADING_FILE = /\.(?:[cm]?js|d\.mts)$/;

// Group 2 is the specifier: a bare name, never a path, and never with whitespace.
const BARE_LOAD_PATTERNS = [
  /\brequire\(\s*(['"])([^'"\s./][^'"\s]*)\1/g,
  /\bfrom\s+(['"])([^'"\s./][^'"\s]*)\1/g,
  /\bimport\s*\(\s*(['"])([^'"\s./][^'"\s]*)\1/g,
  /\bimport\s+(['"])([^'"\s./][^'"\s]*)\1/g,
];

/**
 * The ONE walk over a source's comments and string literals: each run the
 * options name is blanked to spaces, newlines kept, so an index into the result
 * is the same index into the source. String and template literals are tracked,
 * the code inside a template's `${}` included; regex literals are not, so a
 * quote inside a regex literal can still mislead the walk.
 *
 * @param {string} source
 * @param {{ comments?: boolean, strings?: boolean }} blank - Which runs to blank.
 * @returns {string}
 */
function blankRuns(source, { comments = false, strings = false }) {
  let result = '';
  let index = 0;

  const take = (end, blanked) => {
    const text = source.slice(index, end);
    result += blanked ? text.replace(/[^\n]/g, ' ') : text;
    index = Math.min(end, source.length);
  };

  // A literal's text, from just past its opening quote through its closing one.
  const literal = (quote, inTemplate) => {
    let end = index;
    while (end < source.length) {
      const char = source[end];
      if (char === '\\') {
        end += 2;
        continue;
      }
      if (char === quote) {
        take(end, strings);
        take(end + 1, false);
        return;
      }
      if (quote === '`' && char === '$' && source[end + 1] === '{') {
        take(end, strings);
        take(end + 2, false);
        code(true);
        take(index + 1, false);
        end = index;
        continue;
      }
      if (quote !== '`' && char === '\n') break;
      end += 1;
    }
    // Inside a template's `${}`, a quote whose closing one is not on its line is
    // no string: take nothing, so the `}` and backtick after it still close.
    if (quote !== '`' && inTemplate) return;
    // At the top level it takes the rest of its line rather than the file.
    take(end, strings);
  };

  // Code to the end of the source, or inside a template to the `}` closing its `${`.
  const code = (inTemplate) => {
    let depth = 0;
    while (index < source.length) {
      const char = source[index];
      const next = source[index + 1];

      if (char === '/' && next === '/') {
        const end = source.indexOf('\n', index);
        take(end === -1 ? source.length : end, comments);
        continue;
      }

      if (char === '/' && next === '*') {
        const end = source.indexOf('*/', index + 2);
        take(end === -1 ? source.length : end + 2, comments);
        continue;
      }

      if (char === '"' || char === "'" || char === '`') {
        take(index + 1, false);
        literal(char, inTemplate);
        continue;
      }

      if (char === '\\') {
        take(index + 2, false);
        continue;
      }

      if (inTemplate && char === '{') depth += 1;
      if (inTemplate && char === '}') {
        if (depth === 0) return;
        depth -= 1;
      }

      take(index + 1, false);
    }
  };

  code(false);

  return result;
}

/**
 * The source with every comment blanked to spaces, newlines kept, so an index
 * into the result is the same index into the source.
 *
 * @param {string} source
 * @returns {string}
 */
function stripComments(source) {
  return blankRuns(source, { comments: true });
}

/**
 * The source with the text of every quoted and template string blanked to
 * spaces, its quotes, newlines and the code inside a template's `${}` kept, so
 * an index into the result is the same index into the source. Comments are
 * walked but kept: run it after `stripComments` to drop both.
 *
 * @param {string} source
 * @returns {string}
 */
function stripStrings(source) {
  return blankRuns(source, { strings: true });
}

/**
 * Every bare specifier the source loads, outside comments, in source order.
 *
 * @param {string} source
 * @returns {Array<{ specifier: string, index: number }>} index is the offset into source.
 */
function bareSpecifiers(source) {
  const stripped = stripComments(source);
  const found = [];

  for (const pattern of BARE_LOAD_PATTERNS) {
    for (const match of stripped.matchAll(pattern)) found.push({ specifier: match[2], index: match.index });
  }

  return found.sort((a, b) => a.index - b.index);
}

/**
 * The PACKAGE a specifier resolves to: `@scope/name` keeps two segments,
 * everything else keeps one, and the subpath is not the dependency.
 *
 * @param {string} specifier
 * @returns {string}
 */
function packageName(specifier) {
  const segments = specifier.split('/');

  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
}

module.exports = { MODULE_FILE, LOADING_FILE, bareSpecifiers, packageName, stripComments, stripStrings };
