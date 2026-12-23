/**
 * The helpers of the two run-alone rules verbs, `omega migrate:rules` and
 * `omega migrate:markers`, and nothing else: the older rules shapes they convert
 * (the early marker block, the v2 hooks and the helpers v3 renamed, the
 * pre-family markers) are read here alone. No other code requires this module.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { loadJSON } = require('../commands/setup-tests/helpers.js');
const {
  BRAND_RULES_FILE,
  BRAND_RULES_SEED,
  COMPILED_RULES_FILE,
  collapseBlankRuns,
  extractDocumentsBody,
  findClosingBrace,
  renameIdentifiers,
  skipNonCode,
  trimBlankEdges,
} = require('./compile-rules');

// The one-time conversion of a PRE-FAMILY marker file onto the family grammar.
const MARKER_MIGRATION_COMMAND = 'npx omega migrate:markers';

// The v2 hooks and the DEFAULT body each shipped with. A brand file carrying
// the default body had never edited it: the migration deletes it outright. A
// body that differs is the brand's own work and is KEPT (as a plain function)
// and reported.
const RETIRED_HOOKS = {
  protectedFields: 'return [];',
  canWriteUser: 'return true;',
};

// The helpers v3 RENAMED, old to new. A brand source still CALLING an old name
// calls a function neither half defines, so the migration renames the call.
const RENAMED_HELPERS = {
  emailVerified: 'isEmailVerified',
  isWritingProtectedUserField: 'isWritingFrameworkField',
  belongsTo: 'isUser',
  authUid: 'getAuthUid',
  authEmail: 'getAuthEmail',
  existingData: 'getExistingData',
  incomingData: 'getIncomingData',
};

// Every name v3 retired: the two hooks plus the renamed helpers. A brand source
// naming one is pre-v3 and gets migrated, and the rename sweep greps this list.
const RETIRED_NAMES = [...Object.keys(RETIRED_HOOKS), ...Object.keys(RENAMED_HELPERS)];

// The seed's example-rules block: what a migration replaces with the brand's
// own extracted rules. Kept verbatim in templates/firestore.rules.
const SEED_RULES_PLACEHOLDER = [
  '    // match /posts/{id} {',
  '    //   allow read: if true;',
  '    //   allow write: if isAdmin();',
  '    // }',
].join('\n');

/**
 * Seed / migrate the brand's AUTHORED firestore.rules, idempotently:
 *   - no file: write the seed
 *   - pre-family: REFUSED, untouched (only `omega migrate:markers` speaks it)
 *   - legacy markers: extract the non-managed region into the new source ONCE
 *   - v2 hook era: delete a hook with its default body, KEEP a customized one as a
 *     brand function, and refresh a header that still documents the hook model
 * @param {object} options
 * @param {string} options.projectDir - The target root.
 * @returns {{ created: boolean, migrated: boolean, refused: boolean, strippedHooks: string[], keptHooks: string[] }}
 */
function migrateBrandRulesSource(options) {
  const projectDir = options.projectDir;
  const sourcePath = path.join(projectDir, BRAND_RULES_FILE);
  const seed = jetpack.read(BRAND_RULES_SEED);
  const result = { created: false, migrated: false, refused: false, strippedHooks: [], keptHooks: [] };

  let contents = jetpack.exists(sourcePath) ? jetpack.read(sourcePath) : '';

  if (!contents.trim()) {
    jetpack.write(sourcePath, seed);

    return { ...result, created: true };
  }

  // Nothing below speaks a PRE-FAMILY marker, so the hook-era pass would rename
  // the helpers, report a MIGRATION, and leave every old marker in the file.
  // Refuse instead; the caller names the run-alone verb that does speak it.
  if (isPreFamilyMarkerFile(contents)) {
    return { ...result, refused: true };
  }

  if (isLegacyMarkerFile(contents)) {
    contents = migrateLegacyMarkerFile(contents);
    result.migrated = true;
  }

  if (hasRetiredHookEra(contents)) {
    const retired = retireHooks(contents, seed);

    result.migrated = result.migrated || retired.contents !== contents;
    result.strippedHooks = retired.stripped;
    result.keptHooks = retired.kept;
    contents = retired.contents;
  }

  if (result.migrated) {
    jetpack.write(sourcePath, contents);
  }

  return result;
}

/**
 * A marker-era rules file: the framework's marker block regenerated in place.
 * @param {string} contents
 * @returns {boolean}
 */
function isLegacyMarkerFile(contents) {
  // Fresh regex per call: the shared one is /g and carries lastIndex.
  return /\/\/ ========== OMEGA Rules \(v.*?\) ==========/.test(contents);
}

/**
 * The pre-family hand-written insertion placeholder, whitespace-tolerant.
 * Fresh regex per call: these are /g for the replace paths.
 * @returns {RegExp}
 */
function preFamilyPlaceholderRegex() {
  return /{{\s*?backend-manager\s*?}}/g;
}

/**
 * The pre-family managed BLOCK, open marker through end marker:
 * `///---backend-manager---///` and its `///---omega---///` flavor, which
 * differ only in that word.
 * @returns {RegExp}
 */
function preFamilyBlockRegex() {
  return /\/\/\/---(?:backend-manager|omega)---\/\/\/[\s\S]*?\/\/\/---------end---------\/\/\//g;
}

/**
 * A PRE-FAMILY marker file: one the family grammar cannot see at all.
 *
 * Both rules files ask here: firestore.rules and database.rules.json carried the
 * same two shapes (the placeholder, and the bracket block).
 * @param {string} contents
 * @returns {boolean}
 */
function isPreFamilyMarkerFile(contents) {
  return preFamilyPlaceholderRegex().test(contents) || preFamilyBlockRegex().test(contents);
}

/**
 * A v2 (hook-era) rules file: it still carries something the migration would
 * CHANGE, a strippable hook, a call to a renamed helper, or a header that teaches a
 * retired name. Nothing else counts, or the question never settles: a KEPT hook is
 * the brand's own function, and would be reported again on every run.
 * @param {string} contents
 * @returns {boolean}
 */
function hasRetiredHookEra(contents) {
  if (Object.keys(RETIRED_HOOKS).some((hook) => findRetiredHook(contents, hook)?.strippable)) {
    return true;
  }

  if (Object.keys(RENAMED_HELPERS).some((name) => referencesName(contents, name))) {
    return true;
  }

  const header = leadingCommentBlock(contents);

  return !!header && RETIRED_NAMES.some((name) => new RegExp(`\\b${name}\\b`).test(contents.slice(0, header.end)));
}

/**
 * Convert a legacy marker-block file into the new source: drop the managed
 * block, keep everything the brand wrote, and land it in the seed's shape.
 * Runs ONCE: the result carries no markers.
 * @param {string} contents - The legacy file.
 * @returns {string} The new brand source.
 */
function migrateLegacyMarkerFile(contents) {
  return spliceIntoSeed(contents.replace(/\/\/ ========== OMEGA Rules \(v.*?\) ==========.*?\/\/ ========== End OMEGA Rules ==========/s, ''));
}

/**
 * Convert a PRE-FAMILY firestore.rules (a `///---backend-manager---///` /
 * `///---omega---///` managed block, or the bare `{{ backend-manager }}`
 * placeholder) into the new source, the same three steps
 * `migrateLegacyMarkerFile()` takes: only the markers stripped differ. Runs
 * ONCE.
 * @param {string} contents - The pre-family file.
 * @returns {string} The new brand source.
 */
function migratePreFamilyMarkerFile(contents) {
  return spliceIntoSeed(contents
    .replace(preFamilyBlockRegex(), '')
    .replace(preFamilyPlaceholderRegex(), ''));
}

/**
 * The tail every rules-marker migration shares: take what the brand wrote out of
 * a now-markerless file and land it in the seed's example-rules slot.
 * @param {string} stripped - The file with its managed block/placeholder gone.
 * @returns {string} The new brand source.
 */
function spliceIntoSeed(stripped) {
  const seed = jetpack.read(BRAND_RULES_SEED);
  const custom = trimBlankEdges(extractDocumentsBody(stripped, BRAND_RULES_FILE));

  if (!seed.includes(SEED_RULES_PLACEHOLDER)) {
    // The placeholder is a literal block of templates/firestore.rules, in this
    // same package: drift here is a framework bug, never a consumer's.
    throw new Error(`templates/${BRAND_RULES_FILE}: the example-rules placeholder the migration replaces is gone`);
  }

  // Function replacement, never a replacement STRING: brand-authored rules are
  // arbitrary text, and `$$` / `$&` / `` $` `` / `$'` in a replacement string
  // are directives that would rewrite the brand's own bytes on the way in.
  return seed.replace(SEED_RULES_PLACEHOLDER, () => (custom.trim() ? custom : SEED_RULES_PLACEHOLDER));
}

/**
 * Retire the v2 hooks out of a brand source: a hook still carrying its shipped
 * default body is deleted outright, a customized one is KEPT as an ordinary
 * brand function (nothing calls it now, which is why the caller reports it),
 * and a header that still teaches the hook model is replaced with the seed's.
 * @param {string} contents - The brand's whole firestore.rules.
 * @param {string} seed - templates/firestore.rules.
 * @returns {{ contents: string, stripped: string[], kept: string[] }}
 */
function retireHooks(contents, seed) {
  const stripped = [];
  const kept = [];
  let output = contents;

  for (const hook of Object.keys(RETIRED_HOOKS)) {
    const found = findRetiredHook(output, hook);
    if (!found) {
      continue;
    }

    const { block, strippable } = found;
    if (strippable) {
      output = `${output.slice(0, block.start)}${output.slice(block.end)}`;
      stripped.push(hook);
    } else {
      // The brand's own code: keep the function, drop the doc comment that
      // describes the retired hook contract.
      output = [
        output.slice(0, block.start),
        `${block.indent}// Kept from the retired \`${hook}()\` framework hook (rules v2): nothing\n`,
        `${block.indent}// calls it now \u2014 call it from your own match block, or delete it.\n`,
        output.slice(block.definitionStart, block.end),
        output.slice(block.end),
      ].join('');
      kept.push(hook);
    }
  }

  // Calls to the helpers v3 renamed, including from inside a hook body kept
  // above. A rules file that calls a function no half defines does not load.
  output = renameIdentifiers(output, RENAMED_HELPERS);

  // The hook-era section header, left dangling once its functions are gone.
  output = output.replace(/[^\S\n]*\/\/ ─+ Framework hooks ─+\n(?:[^\S\n]*\/\/[^\n]*\n)*/g, '');


  // The file's opening header is OURS (every era's seed shipped one). One that
  // still teaches names v3 retired is replaced wholesale with the current seed's.
  const header = leadingCommentBlock(output);
  const seedHeader = leadingCommentBlock(seed);
  if (header && seedHeader && RETIRED_NAMES.some((name) => new RegExp(`\\b${name}\\b`).test(output.slice(0, header.end)))) {
    output = `${seed.slice(0, seedHeader.end)}${output.slice(header.end)}`;
  }

  // Collapse what the removals left: a run of blank lines, and the blank line
  // a hook at the end of a block leaves in front of its closing brace.
  return { contents: collapseBlankRuns(output).replace(/\n[^\S\n]*\n([^\S\n]*\})/g, '\n$1'), stripped, kept };
}

/**
 * A retired hook as this file defines it, and whether the migration would DELETE
 * it outright. Strippable means the shipped default body AND nothing calling it:
 * a body the brand edited is its own work, and deleting a hook something still
 * calls would emit a ruleset Firestore cannot load. The ONE place that verdict
 * is reached: the migration acts on it, and `hasRetiredHookEra` asks it so the
 * question settles once every strippable hook is gone.
 * @param {string} source - The brand's whole firestore.rules.
 * @param {string} hook - A key of RETIRED_HOOKS.
 * @returns {?{ block: object, strippable: boolean }}
 */
function findRetiredHook(source, hook) {
  const block = findFunctionBlock(source, hook);
  if (!block) {
    return null;
  }

  const called = referencesName(`${source.slice(0, block.start)}${source.slice(block.end)}`, hook);

  return { block, strippable: !called && block.body.replace(/\s+/g, ' ').trim() === RETIRED_HOOKS[hook] };
}

/**
 * A function definition plus the contiguous `//` comment lines above it.
 * @param {string} source
 * @param {string} name
 * @returns {?{ start: number, definitionStart: number, end: number, body: string, indent: string }}
 */
function findFunctionBlock(source, name) {
  const match = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{`).exec(source);
  if (!match) {
    return null;
  }

  const open = match.index + match[0].length - 1;
  const close = findClosingBrace(source, open, BRAND_RULES_FILE);
  const definitionStart = source.lastIndexOf('\n', match.index) + 1;

  // Walk back over the comment lines introducing it, so a delete takes the
  // hook's docs with it.
  let start = definitionStart;
  while (start > 0) {
    const previousStart = source.lastIndexOf('\n', start - 2) + 1;
    if (!source.slice(previousStart, start - 1).trim().startsWith('//')) {
      break;
    }
    start = previousStart;
  }

  return {
    start,
    definitionStart,
    end: source[close + 1] === '\n' ? close + 2 : close + 1,
    body: source.slice(open + 1, close),
    indent: source.slice(definitionStart, match.index),
  };
}

/**
 * Is `name` named by the CODE (never by a comment or a string) in this text?
 * @param {string} source
 * @param {string} name
 * @returns {boolean}
 */
function referencesName(source, name) {
  let index = 0;

  while (index < source.length) {
    const skip = skipNonCode(source, index);
    if (skip !== -1) {
      index = skip;
      continue;
    }

    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (word) {
      if (word[0] === name) {
        return true;
      }
      index += word[0].length;
      continue;
    }

    index++;
  }

  return false;
}

/**
 * The file's opening `//` comment block, if it has one.
 * @param {string} source
 * @returns {?{ end: number }}
 */
function leadingCommentBlock(source) {
  const lines = source.split('\n');
  let end = 0;

  for (const line of lines) {
    if (!line.trim().startsWith('//')) {
      break;
    }
    end += line.length + 1;
  }

  return end ? { end } : null;
}

/**
 * Has this brand DEFERRED the compiled-rules migration?
 *
 * A brand whose firebase.json names its own rules file deploys the brand half
 * alone, deliberately. Migrating it changes what the live project enforces, so a
 * human runs that step alone. A target naming nothing, or a missing file, is a
 * fresh brand and has deferred nothing.
 * @param {object} options
 * @param {string} options.projectDir - The target root.
 * @param {object} [options.firebaseJSON] - The parsed firebase.json (read from disk when omitted).
 * @returns {string|null} The deferred target firebase.json names, or null.
 */
function deferredRulesTarget(options) {
  const projectDir = options.projectDir;
  const firebaseJSON = options.firebaseJSON || loadJSON(path.join(projectDir, 'firebase.json'));
  const target = firebaseJSON.firestore?.rules;

  if (!target || target === COMPILED_RULES_FILE) {
    return null;
  }

  return jetpack.exists(path.join(projectDir, target)) === 'file' ? target : null;
}

module.exports = {
  MARKER_MIGRATION_COMMAND,
  RETIRED_HOOKS,
  RENAMED_HELPERS,
  RETIRED_NAMES,
  SEED_RULES_PLACEHOLDER,
  deferredRulesTarget,
  findFunctionBlock,
  findRetiredHook,
  hasRetiredHookEra,
  isLegacyMarkerFile,
  isPreFamilyMarkerFile,
  leadingCommentBlock,
  migrateBrandRulesSource,
  migrateLegacyMarkerFile,
  migratePreFamilyMarkerFile,
  preFamilyBlockRegex,
  preFamilyPlaceholderRegex,
  referencesName,
  retireHooks,
  spliceIntoSeed,
};
