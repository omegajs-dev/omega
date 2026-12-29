/**
 * The compiled Firestore rules (docs/backend/index.md § Firestore rules): the
 * brand's firestore.rules plus this package's firestore.framework.rules make
 * dist/firestore.rules, the deployed artifact.
 *
 * Firestore ORs `allow` across sibling match blocks, so a sibling block could only
 * WIDEN the framework's. A brand tightens by MERGE-BY-MATCH: its block on the same
 * path merges in, its condition ANDed onto an op both declare.
 *
 * `compileFirestoreRules()` writes the staged tree ONLY; `ensureBrandRulesSource()`
 * alone writes the brand's authored file.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { loadJSON, hasContent } = require('../commands/setup-tests/helpers.js');
const { TEMPLATES_DIR } = require('../../utils/package-root.js');

// The rules SCHEMA version: the stamp in the compiled artifact's header and in
// `database.rules.json`'s marker block. Bump it ONLY when the generated rules'
// meaning changes, never with the package version, which would rewrite every
// consumer's rules files at each release.
const RULES_VERSION = '5.0.0';

// The brand's authored source, at the target root — the file the brand edits.
const BRAND_RULES_FILE = 'firestore.rules';

// The compiled artifact, inside the staged output tree (src/dist pillar:
// dist/ is the generated tree every runtime surface reads — emulator, serve,
// test, deploy). Relative to the target root, which is how firebase.json spells
// it. Re-created by every stage, so it can never go stale or missing.
const COMPILED_RULES_FILE = 'dist/firestore.rules';

// The two halves that ship inside this package.
const FRAMEWORK_RULES_TEMPLATE = path.join(TEMPLATES_DIR, 'firestore.framework.rules');
const BRAND_RULES_SEED = path.join(TEMPLATES_DIR, BRAND_RULES_FILE);

// Firestore's `allow` aliases in primitive terms. Merge-by-match pairs ops by
// NAME, so a brand `allow create` beside a framework `allow write` does not
// tighten it — Firestore ORs the two. That case is reported, never silent.
const OP_ALIASES = { read: ['get', 'list'], write: ['create', 'update', 'delete'] };

// A write op the framework itself closes, alone or already joined to a brand's condition
const CLOSED = /^false( &&|$)/;

// What a build says of a brand's write op on such a path: an admin's writes are allowed on another
const CLOSES_NOTHING = 'closes nothing here: an admin\'s browser writes through `match /{collection}/{document=**}`. Meant to tighten? Write `allow create, update, delete` there.';

function defaultWarn(message) {
  console.warn(chalk.yellow(message));
}

/**
 * The index just past the comment or string literal starting at `index`, or -1
 * when code starts there. The ONE place the parser knows what is not code, so a
 * `// }` never closes a block and a `'match /x'` never opens one. A quote behind
 * a backslash does not end its string.
 * @param {string} source
 * @param {number} index
 * @returns {number}
 */
function skipNonCode(source, index) {
  const char = source[index];
  const next = source[index + 1];

  if (char === '/' && next === '/') {
    const end = source.indexOf('\n', index);
    return end === -1 ? source.length : end;
  }
  if (char === '/' && next === '*') {
    const end = source.indexOf('*/', index + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (char === '\'' || char === '"') {
    for (let end = index + 1; end < source.length; end++) {
      if (source[end] === '\\') {
        end++;
      } else if (source[end] === char) {
        return end + 1;
      }
    }
    return source.length;
  }

  return -1;
}

/**
 * Index of the `}` closing the `{` at `open`, skipping comments and strings.
 * @param {string} source
 * @param {number} open - Index of the opening brace.
 * @param {string} label - What to name the file in an error.
 * @returns {number}
 */
function findClosingBrace(source, open, label) {
  let depth = 0;

  for (let i = open; i < source.length; i++) {
    const skip = skipNonCode(source, i);
    if (skip !== -1) {
      i = skip - 1;
      continue;
    }

    const char = source[i];
    if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }

  throw new Error(`${label}: unbalanced braces — could not find the block closing the one at offset ${open}`);
}

/**
 * The body of the `match /databases/{database}/documents { … }` block.
 *
 * Brace-matched rather than regexed: a rules file nests match blocks and
 * functions arbitrarily deep.
 * @param {string} source - A whole rules file.
 * @param {string} label - What to name the file in an error.
 * @returns {string} The block's inner text (indentation preserved).
 */
function extractDocumentsBody(source, label) {
  const opener = /match\s+\/databases\/\{[A-Za-z0-9_]+\}\/documents\s*\{/.exec(source);
  if (!opener) {
    throw new Error(`${label}: no \`match /databases/{database}/documents\` block found — a Firestore rules file must carry one`);
  }

  const open = opener.index + opener[0].length - 1;
  const close = findClosingBrace(source, open, label);

  return source.slice(open + 1, close);
}

/**
 * Parse a rules block's body into its top-level nodes: `match` blocks,
 * `function` definitions, `allow` statements, and the plain text between them
 * (comments, blank lines).
 *
 * Every node keeps its RAW text and they tile the input end to end, so
 * concatenating them reproduces the body byte for byte — the merge rewrites the
 * two or three nodes it touches and re-emits everything else untouched.
 * @param {string} body - A block's inner text.
 * @param {string} label - What to name the file in an error.
 * @returns {object[]}
 */
function parseNodes(body, label) {
  const nodes = [];
  let plainStart = 0;
  let index = 0;

  const pushPlain = (end) => {
    if (end > plainStart) {
      nodes.push({ type: 'text', raw: body.slice(plainStart, end) });
    }
  };

  while (index < body.length) {
    const skip = skipNonCode(body, index);
    if (skip !== -1) {
      index = skip;
      continue;
    }

    // Keywords only count at a token boundary: `isMatching(` is not a block.
    if (/[A-Za-z0-9_]/.test(body[index - 1] || '')) {
      index++;
      continue;
    }

    const rest = body.slice(index);

    // A match PATH carries braces of its own (`/users/{uid}`), so it is spelled
    // out segment by segment rather than "everything up to the first {".
    const block = /^match\s+((?:\/(?:[A-Za-z0-9_.$~%-]+|\{[A-Za-z0-9_]+(?:=\*\*)?\}))+)\s*\{/.exec(rest)
      || /^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*\{/.exec(rest);
    if (block) {
      const isMatch = block[0].startsWith('match');
      const open = index + block[0].length - 1;
      const close = findClosingBrace(body, open, label);

      pushPlain(index);
      nodes.push({
        type: isMatch ? 'match' : 'function',
        path: isMatch ? block[1] : null,
        name: isMatch ? null : block[1],
        inner: body.slice(open + 1, close),
        indent: lineIndent(body, index),
        raw: body.slice(index, close + 1),
      });
      index = close + 1;
      plainStart = index;
      continue;
    }

    const allow = /^allow\s+([a-z]+(?:\s*,\s*[a-z]+)*)\s*:\s*if\s/.exec(rest);
    if (allow) {
      const conditionStart = index + allow[0].length;
      const end = findStatementEnd(body, conditionStart, label);

      pushPlain(index);
      nodes.push({
        type: 'allow',
        ops: allow[1].split(',').map((op) => op.trim()),
        condition: body.slice(conditionStart, end).trim(),
        indent: lineIndent(body, index),
        raw: body.slice(index, end + 1),
      });
      index = end + 1;
      plainStart = index;
      continue;
    }

    index++;
  }

  pushPlain(body.length);

  return nodes;
}

/**
 * Index of the `;` ending the statement that starts at `index`.
 * @param {string} source
 * @param {number} index
 * @param {string} label - What to name the file in an error.
 * @returns {number}
 */
function findStatementEnd(source, index, label) {
  for (let i = index; i < source.length; i++) {
    const skip = skipNonCode(source, i);
    if (skip !== -1) {
      i = skip - 1;
      continue;
    }
    if (source[i] === ';') {
      return i;
    }
  }

  throw new Error(`${label}: an \`allow\` statement at offset ${index} is never terminated with \`;\``);
}

/**
 * The indentation of the line `index` sits on, or '' when code precedes it.
 * @param {string} source
 * @param {number} index
 * @returns {string}
 */
function lineIndent(source, index) {
  const start = source.lastIndexOf('\n', index - 1) + 1;
  const before = source.slice(start, index);

  return /^\s*$/.test(before) ? before : '';
}

/**
 * A match path with its wildcard NAMES normalized away, so `/users/{uid}` and
 * `/users/{userId}` are the same block — and `/{doc=**}` (recursive) stays
 * distinct from `/{doc}` (one segment).
 * @param {string} matchPath
 * @returns {string}
 */
function canonicalPath(matchPath) {
  return matchPath.trim().replace(/\{[A-Za-z0-9_]+(=\*\*)?\}/g, (whole, recursive) => (recursive ? '{**}' : '{*}'));
}

/**
 * The wildcard variable names of a match path, in order.
 * @param {string} matchPath
 * @returns {string[]}
 */
function wildcardNames(matchPath) {
  return [...matchPath.matchAll(/\{([A-Za-z0-9_]+)(?:=\*\*)?\}/g)].map((match) => match[1]);
}

/**
 * Rename identifiers in rules text, skipping comments and string literals —
 * how a brand's `{userId}` becomes the framework's `{uid}` inside the merged
 * conditions.
 * @param {string} text
 * @param {object} renames - `{ from: to }`.
 * @returns {string}
 */
function renameIdentifiers(text, renames) {
  const names = Object.keys(renames);
  if (!names.length) {
    return text;
  }

  const identifier = /[A-Za-z0-9_]/;
  let output = '';
  let index = 0;

  while (index < text.length) {
    const skip = skipNonCode(text, index);
    if (skip !== -1) {
      output += text.slice(index, skip);
      index = skip;
      continue;
    }

    const rest = text.slice(index);
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (word && !identifier.test(text[index - 1] || '')) {
      output += Object.prototype.hasOwnProperty.call(renames, word[0]) ? renames[word[0]] : word[0];
      index += word[0].length;
      continue;
    }

    output += text[index];
    index++;
  }

  return output;
}

/**
 * Shift every line of `text` from one indentation to another, so a brand's
 * block reads correctly once it lands inside the framework's.
 * @param {string} text
 * @param {string} from
 * @param {string} to
 * @returns {string}
 */
function reindent(text, from, to) {
  if (from === to) {
    return text;
  }

  return text
    .split('\n')
    .map((line) => {
      if (!line.trim()) {
        return '';
      }
      return line.startsWith(from) ? to + line.slice(from.length) : to + line.trim();
    })
    .join('\n');
}

/**
 * Merge ONE brand match block into the framework block it matches: a shared op is
 * ANDed (tightens), a brand-only op is appended verbatim (widens), the rest of the
 * brand block splices in as written. The result comes back in PARTS, because the
 * marker comment quotes the brand's path, braces and all: nothing downstream can
 * find the block's own brace by scanning for one.
 * @param {object} frameworkNode - A parsed framework `match` node, carrying the
 *   `markers` and `label` any earlier merge into it left behind.
 * @param {object} brandNode - The parsed brand `match` node merging into it.
 * @param {string[]} warnings - Collector for ops that widen, or close nothing, instead of tightening.
 * @returns {{ raw: string, inner: string, markers: string[] }}
 */
function mergeMatchBlock(frameworkNode, brandNode, warnings) {
  const label = `${BRAND_RULES_FILE} match ${brandNode.path}`;
  const renames = {};
  const brandWildcards = wildcardNames(brandNode.path);

  wildcardNames(frameworkNode.path).forEach((name, position) => {
    if (brandWildcards[position] && brandWildcards[position] !== name) {
      renames[brandWildcards[position]] = name;
    }
  });

  const brandChildren = parseNodes(renameIdentifiers(brandNode.inner, renames), label);
  const frameworkChildren = parseNodes(frameworkNode.inner, frameworkNode.label);
  const frameworkOps = new Set(frameworkChildren.filter((node) => node.type === 'allow').flatMap((node) => node.ops));

  // What the brand asks of each op it names.
  const brandConditions = new Map();
  for (const node of brandChildren) {
    if (node.type === 'allow') {
      for (const op of node.ops) {
        brandConditions.set(op, node.condition);
      }
    }
  }

  // The write ops, in primitive terms, the framework allows nobody here, so a brand has none to tighten
  const closedWrites = frameworkChildren
    .filter((node) => node.type === 'allow' && CLOSED.test(node.condition))
    .flatMap((node) => node.ops.flatMap(primitiveOps))
    .filter((op) => OP_ALIASES.write.includes(op));
  const isClosedWrite = (op) => primitiveOps(op).every((primitive) => closedWrites.includes(primitive));

  const childIndent = frameworkChildren.find((node) => node.type === 'allow')?.indent || `${frameworkNode.indent}  `;
  let inner = '';

  for (const node of frameworkChildren) {
    if (node.type !== 'allow' || !node.ops.some((op) => brandConditions.has(op))) {
      inner += node.raw;
      continue;
    }

    // One statement per distinct brand condition, ops in their original order,
    // so `allow create, update` splits only when the brand tightens just one.
    const groups = [];
    for (const op of node.ops) {
      const condition = brandConditions.get(op) || null;
      // `isAdmin()` is what the framework asks of an admin's writes anyway, so it loses nothing
      if (condition && condition !== 'isAdmin()' && CLOSED.test(node.condition) && isClosedWrite(op)) {
        warnings.push(`${BRAND_RULES_FILE}: in \`match ${brandNode.path}\`, your \`allow ${op}\` opens nothing and ${CLOSES_NOTHING}`);
      }

      const group = groups.find((entry) => entry.condition === condition);
      if (group) {
        group.ops.push(op);
      } else {
        groups.push({ condition, ops: [op] });
      }
    }

    inner += groups
      .map(({ condition, ops }) => `allow ${ops.join(', ')}: if ${node.condition}${condition ? ` && (${condition})` : ''};`)
      .join(`\n${node.indent}`);
  }

  // Everything the framework block has no opinion about, appended as written.
  const appended = [];
  for (const node of brandChildren) {
    if (node.type === 'allow') {
      const ops = node.ops.filter((op) => !frameworkOps.has(op));
      if (!ops.length) {
        continue;
      }
      for (const op of ops) {
        if (isClosedWrite(op)) {
          warnings.push(`${BRAND_RULES_FILE}: in \`match ${brandNode.path}\`, your \`allow ${op}\` GRANTS ${op} on top of the framework's rules, and ${CLOSES_NOTHING}`);
          continue;
        }

        // EVERY framework op the brand op covers, in the framework's own
        // order: `write` beside `allow create, update` overlaps both, and a
        // remedy naming only the first would tighten half the rule.
        const overlapping = [...frameworkOps].filter((frameworkOp) => primitiveOps(frameworkOp).some((primitive) => primitiveOps(op).includes(primitive)));
        if (overlapping.length) {
          const named = overlapping.join(', ');
          warnings.push(`${BRAND_RULES_FILE}: in \`match ${brandNode.path}\`, your \`allow ${op}\` overlaps the framework's \`allow ${named}\` without being the same op — merging pairs ops by NAME, so Firestore ORs these two: your condition GRANTS ${op} on top of the framework rule instead of tightening it. Deliberate? Fine. Meant to tighten? Write \`allow ${named}\`.`);
        }
      }
      appended.push(`${childIndent}allow ${ops.join(', ')}: if ${node.condition};`);
      continue;
    }
    if (node.type === 'match' || node.type === 'function') {
      // A block of its own keeps the air it had in the brand file.
      appended.push(`\n${childIndent}${reindent(node.raw, node.indent, childIndent).trimStart()}`);
    }
  }

  if (appended.length) {
    inner = `${inner.replace(/\s+$/, '')}\n\n${childIndent}// ⤷ from your ${BRAND_RULES_FILE}\n${appended.join('\n')}\n${frameworkNode.indent}`;
  }

  // The text node ahead of this one already carries the block's indentation, so
  // the FIRST marker line opens flush and every line after it is indented. The
  // markers accumulate: a second brand block on this path adds its own, and the
  // artifact keeps a line per merge.
  const markers = [...frameworkNode.markers, `// ⤷ merged with your ${BRAND_RULES_FILE} \`match ${brandNode.path}\``];

  return {
    raw: `${markers.join(`\n${frameworkNode.indent}`)}\n${frameworkNode.indent}match ${frameworkNode.path} {${inner}}`,
    inner,
    markers,
  };
}

/**
 * An `allow` op in primitive terms (`write` → create/update/delete).
 * @param {string} op
 * @returns {string[]}
 */
function primitiveOps(op) {
  return OP_ALIASES[op] || [op];
}

/**
 * The compiled artifact's header: the ONE place a reader learns where the
 * two sources live and which one to edit.
 * @returns {string}
 */
function compiledHeader() {
  return [
    '// ============================================================================',
    '//  GENERATED FILE — DO NOT EDIT.',
    `//  Compiled by @omega.js/backend (rules schema v${RULES_VERSION}) from TWO sources:`,
    `//    1. YOUR rules        ./${BRAND_RULES_FILE}  (EDIT THAT FILE)`,
    '//    2. Framework rules   ./node_modules/@omega.js/backend/templates/firestore.framework.rules',
    '//  A block of yours on a framework path is MERGED, your condition ANDed on (`⤷ merged`).',
    '//  Every `omega build` rewrites this file, the one the emulator and `firebase deploy` read.',
    '// ============================================================================',
  ].join('\n');
}

/**
 * Compile the framework half + a brand half into one deployable ruleset.
 *
 * Pure string work, no disk writes.
 * @param {object} options
 * @param {string} options.brandSource - The brand's whole firestore.rules.
 * @returns {{ compiled: string, merged: string[], warnings: string[] }}
 */
function compileRules(options) {
  const framework = jetpack.read(FRAMEWORK_RULES_TEMPLATE);
  const brandNodes = parseNodes(extractDocumentsBody(options.brandSource, BRAND_RULES_FILE), BRAND_RULES_FILE);
  const frameworkNodes = parseNodes(extractDocumentsBody(framework, 'firestore.framework.rules'), 'firestore.framework.rules');

  const merged = [];
  const warnings = [];
  const frameworkBlocks = new Map();
  for (const node of frameworkNodes) {
    if (node.type === 'match') {
      // What a merge into this block accumulates: its marker lines, and the
      // name an error in its text should carry once a brand block merges in.
      node.markers = [];
      node.label = 'firestore.framework.rules';
      frameworkBlocks.set(canonicalPath(node.path), node);
    }
  }

  let brandRendered = '';
  for (const node of brandNodes) {
    const target = node.type === 'match' ? frameworkBlocks.get(canonicalPath(node.path)) : null;
    if (!target) {
      brandRendered += node.raw;
      continue;
    }

    // Merged in place: a second brand block on the same path tightens what the
    // first one already produced, so the merged parts go back on the node as
    // they were built: merged text is not safe to re-split on a brace.
    const rewritten = mergeMatchBlock(target, node, warnings);
    target.raw = rewritten.raw;
    target.inner = rewritten.inner;
    target.markers = rewritten.markers;
    target.label = `the merged \`match ${target.path}\` block (firestore.framework.rules + ${BRAND_RULES_FILE})`;
    merged.push(target.path);
  }

  const compiled = [
    compiledHeader(),
    'rules_version = \'2\';',
    'service cloud.firestore {',
    '  match /databases/{database}/documents {',
    '    // ─── Brand rules (from firestore.rules) ───────────────────────────────',
    collapseBlankRuns(trimBlankEdges(brandRendered)),
    '',
    '    // ─── Framework rules (@omega.js/backend) ──────────────────────────────',
    collapseBlankRuns(trimBlankEdges(frameworkNodes.map((node) => node.raw).join(''))),
    '  }',
    '}',
    '',
  ].join('\n');

  return { compiled, merged, warnings };
}

/**
 * Compile and write `dist/firestore.rules` for a consumer app.
 *
 * Writes the STAGED tree only, never the brand's authored file. A brand with no
 * source yet compiles against the seed, so the emulator still boots.
 * @param {object} options
 * @param {string} options.projectDir - The target root.
 * @param {string} [options.distDir] - The staged tree it goes into (default: the target's `dist/`).
 * @param {function} [options.onWarn] - Loud reporter (defaults to a yellow console line).
 * @returns {{ compiledPath: string, merged: string[], seededFallback: boolean }}
 */
function compileFirestoreRules(options) {
  const { projectDir, distDir = path.join(projectDir, path.dirname(COMPILED_RULES_FILE)) } = options;
  const onWarn = options.onWarn || defaultWarn;
  const sourcePath = path.join(projectDir, BRAND_RULES_FILE);
  const compiledPath = path.join(distDir, path.basename(COMPILED_RULES_FILE));

  const seededFallback = !jetpack.exists(sourcePath);
  if (seededFallback) {
    onWarn(`No ${BRAND_RULES_FILE} at the target root — compiling the framework half against the shipped defaults. Any verb seeds your own.`);
  }

  const brandSource = seededFallback ? jetpack.read(BRAND_RULES_SEED) : jetpack.read(sourcePath);

  const { compiled, merged, warnings } = compileRules({ brandSource });

  for (const warning of warnings) {
    onWarn(warning);
  }

  // A running emulator loads its rules and its functions again on each write of this file
  if (jetpack.read(compiledPath) !== compiled) jetpack.write(compiledPath, compiled);

  // A firebase.json that names the brand SOURCE boots and deploys the brand half
  // alone, every framework rule silently gone. The build never rewrites authored
  // config, so it warns.
  const firebaseJSON = loadJSON(path.join(projectDir, 'firebase.json'));
  const target = firebaseJSON.firestore?.rules;
  if (hasContent(firebaseJSON) && target !== COMPILED_RULES_FILE) {
    onWarn(`firebase.json points firestore.rules at "${target}": it must be "${COMPILED_RULES_FILE}" or the framework rules never load.`);
  }

  return { compiledPath, merged, seededFallback };
}

/**
 * Seed the brand's AUTHORED firestore.rules when it is missing or empty. A file
 * with content is the brand's and is never touched.
 * @param {object} options
 * @param {string} options.projectDir - The target root.
 * @returns {{ created: boolean }}
 */
function ensureBrandRulesSource(options) {
  const sourcePath = path.join(options.projectDir, BRAND_RULES_FILE);

  if ((jetpack.read(sourcePath) || '').trim()) {
    return { created: false };
  }

  jetpack.write(sourcePath, jetpack.read(BRAND_RULES_SEED));

  return { created: true };
}

/**
 * Drop leading/trailing blank lines, keeping indentation on the rest.
 * @param {string} text
 * @returns {string}
 */
function trimBlankEdges(text) {
  return text.replace(/^(\s*\n)+/, '').replace(/(\n\s*)+$/, '');
}

/**
 * Collapse a run of blank lines (what removing a block leaves behind) to one.
 * @param {string} text
 * @returns {string}
 */
function collapseBlankRuns(text) {
  return text.replace(/\n[^\S\n]*\n(?:[^\S\n]*\n)+/g, '\n\n');
}

module.exports = {
  RULES_VERSION,
  BRAND_RULES_FILE,
  BRAND_RULES_SEED,
  COMPILED_RULES_FILE,
  FRAMEWORK_RULES_TEMPLATE,
  collapseBlankRuns,
  compileRules,
  compileFirestoreRules,
  ensureBrandRulesSource,
  extractDocumentsBody,
  findClosingBrace,
  renameIdentifiers,
  skipNonCode,
  trimBlankEdges,
};
