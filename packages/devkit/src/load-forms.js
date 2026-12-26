/**
 * The ONE scanner of the forms that load a package by name: `require('<pkg>')`,
 * `import ... from` and `export ... from '<pkg>'`, `import('<pkg>')` and a bare
 * `import '<pkg>'`, read where the word stands in code: never in a comment, never in
 * a text, never as the method of an object. Stdlib-only, like every vendorable module.
 */

// A file Node loads as a module, whichever of its three names it takes.
const MODULE_FILE = /\.[cm]?js$/;

// A module, or the types TypeScript reads beside a `.mjs` one: every shipped file that names packages.
const LOADING_FILE = /\.(?:[cm]?js|d\.mts)$/;

// Group 2 is the specifier: a bare name, never a path, and never with whitespace.
// The two calls take no dot before the word, which makes it a method of an object;
// the last dot of a spread's `...` is none.
const BARE_LOAD_PATTERNS = [
  /\b(?<!(?<!\.\.)\.\s*)require\(\s*(['"])([^'"\s./][^'"\s]*)\1/g,
  /\bfrom\s+(['"])([^'"\s./][^'"\s]*)\1/g,
  /\b(?<!(?<!\.\.)\.\s*)import\s*\(\s*(['"])([^'"\s./][^'"\s]*)\1/g,
  /\bimport\s+(['"])([^'"\s./][^'"\s]*)\1/g,
];

// A `/` opens a regex literal where a value may start: after nothing, one of these characters
// or one of these words. Anywhere else it divides, after `i++` and a property named `in` too.
const VALUE_MAY_FOLLOW = /(?:^|[(,=:[!&|?{};%*~^<>]|\.{3}|(?<!\+)\+|(?<!-)-|(?<![\w$.])(?:await|case|default|delete|do|else|in|instanceof|new|of|return|throw|typeof|void|yield))$/;

// The words whose `(...)` a statement follows, so a `/` after that `)` opens a regex literal.
const STATEMENT_HEAD = /(?<![\w$.])(?:for(?:\s+await)?|if|while|with)$/;

/**
 * The ONE walk over a source's comments and string literals: each run the
 * options name is blanked to spaces, newlines kept, so an index into the result
 * is the same index into the source. String and template literals are tracked,
 * the code inside a template's `${}` included, and a regex literal is stepped
 * over, so a quote, a backtick or a `/*` inside one opens nothing.
 *
 * @param {string} source
 * @param {{ comments?: boolean, strings?: boolean }} blank - Which runs to blank.
 * @returns {string}
 */
function blankRuns(source, { comments = false, strings = false }) {
  let result = '';
  let index = 0;

  // The last character of code before `index`, and what stood before the `(` of the last `)`
  let last = -1;
  let beforeGroup = -1;
  const groups = [];

  const take = (end, blanked) => {
    const text = source.slice(index, end);
    result += blanked ? text.replace(/[^\n]/g, ' ') : text;
    index = Math.min(end, source.length);
  };

  // The code up to and with `end`, as long as the longest word above and the character before it.
  const codeUpTo = (end) => source.slice(Math.max(0, end - 10), end + 1);

  // The end of the regex literal opening at `index`, or -1: the `/` divides, or none closes it on its line.
  const regexEnd = () => {
    const opens = source[last] === ')'
      ? STATEMENT_HEAD.test(codeUpTo(beforeGroup))
      : VALUE_MAY_FOLLOW.test(codeUpTo(last));
    if (!opens) return -1;

    let inClass = false;
    for (let end = index + 1; end < source.length && source[end] !== '\n'; end += 1) {
      const char = source[end];
      if (char === '\\') end += 1;
      else if (char === '[') inClass = true;
      else if (char === ']') inClass = false;
      else if (char === '/' && !inClass) return end + 1;
    }
    return -1;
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
        last = index - 1;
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

      const regex = char === '/' ? regexEnd() : -1;
      if (regex !== -1) {
        take(regex, false);
        last = index - 1;
        continue;
      }

      if (char === '"' || char === "'" || char === '`') {
        take(index + 1, false);
        literal(char, inTemplate);
        last = index - 1;
        continue;
      }

      if (char === '\\') {
        take(index + 2, false);
        last = index - 1;
        continue;
      }

      if (char === '(') groups.push(last);
      if (char === ')') beforeGroup = groups.pop() ?? -1;
      if (inTemplate && char === '{') depth += 1;
      if (inTemplate && char === '}') {
        if (depth === 0) return;
        depth -= 1;
      }

      if (/\S/.test(char)) last = index;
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
 * Every bare specifier the source loads, outside comments and texts, in source order.
 * The match is read with the strings kept, since the package's name is one itself.
 *
 * @param {string} source
 * @returns {Array<{ specifier: string, index: number }>} index is the offset into source.
 */
function bareSpecifiers(source) {
  const stripped = stripComments(source);
  const code = stripStrings(stripped);
  const found = [];

  for (const pattern of BARE_LOAD_PATTERNS) {
    for (const match of stripped.matchAll(pattern)) {
      if (code[match.index] !== ' ') found.push({ specifier: match[2], index: match.index });
    }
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
