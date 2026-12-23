// applyDefaults(config): the ONE plain-fs defaults-scaffolding engine every
// framework's scaffold runs, copying its defaults tree into the consumer
// project. The file-map options (overwrite, skip, name, path, template, merge,
// mergeLines, retire), the built-ins and the minimatch matching rules live in
// docs/devkit/index.md.

const path = require('path');
const fs = require('fs');
const { isDeepStrictEqual } = require('node:util');
const jetpack = require('fs-jetpack');
const { minimatch } = require('minimatch');
const { deepMerge, isPlainObject } = require('@omega.js/config/merge');
const { mergeLineBasedFiles, hasSectionMarkers, getCustomSection } = require('./merge-line-files');
const { renderTokens } = require('./tokens');
const { pruneEmptyDirs } = require('./ci-workflows');

// Files with these extensions copy byte-for-byte and never go through
// template/merge/transform.
const BINARY_EXTENSIONS = /\.(jpg|jpeg|png|gif|webp|svg|ico|woff|woff2|ttf|otf|eot|pdf|zip|tar|gz|mp3|mp4|avi|mov)$/i;

const RULE_DEFAULTS = {
  overwrite: true,
  skip: false,
  name: null,
  path: null,
  template: null,
  merge: false,
  mergeLines: false,
  retire: false,
  rule: null,
};

/**
 * Scaffold a framework defaults tree into a consumer project.
 * @param {object} config
 * @param {string} config.defaultsDir - Absolute root of the defaults tree (e.g. <framework>/dist/defaults)
 * @param {string} config.outputDir - Absolute consumer project root to scaffold into
 * @param {Object<string, object>} [config.fileMap] - minimatch pattern → rule options (see header)
 * @param {string[]} [config.files] - Only process these absolute source paths (watch single-file mode)
 * @param {Function} [config.transform] - `(contents, item) => contents` global hook, run on every
 *   non-binary file after per-rule processing (e.g. ci-workflows' `renderStandaloneWorkflow`)
 * @param {object} [config.logger] - `{ log, warn, error }` (defaults to console)
 * @returns {{ written: string[], merged: string[], skipped: string[], removed: string[] }} destination-relative paths per outcome
 */
function applyDefaults(config) {
  config = config || {};

  const defaultsDir = config.defaultsDir;
  const outputDir = config.outputDir;
  const fileMap = config.fileMap || {};
  const only = config.files ? config.files.map((f) => path.resolve(f)) : null;
  const transform = config.transform || null;
  const logger = config.logger || console;

  if (!defaultsDir || !outputDir) {
    throw new Error('[devkit defaults-engine] defaultsDir and outputDir are required');
  }
  if (!jetpack.exists(defaultsDir)) {
    throw new Error(`[devkit defaults-engine] defaultsDir does not exist: ${defaultsDir}`);
  }

  const result = { written: [], merged: [], skipped: [], removed: [] };

  for (const source of walkFiles(defaultsDir)) {
    if (only && !only.includes(source)) {
      continue;
    }

    const relative = path.relative(defaultsDir, source).split(path.sep).join('/');
    const segments = relative.split('/');
    const basename = segments[segments.length - 1];

    // Archive dirs: any non-final `_x` segment (but `_.x` files are renames, not archives).
    const dirSegments = segments.slice(0, -1);
    if (dirSegments.some((s) => s.startsWith('_') && !s.startsWith('_.'))) {
      continue;
    }

    if (basename === '.DS_Store') {
      continue;
    }

    // `.gitkeep` → ensure the directory exists, never copy the file itself.
    if (basename === '.gitkeep') {
      jetpack.dir(path.join(outputDir, ...strippedSegments(segments).slice(0, -1)));
      continue;
    }

    const options = resolveOptions(relative, fileMap);

    // Item passed to rule functions — built from the `_.`-stripped path.
    const stripped = strippedSegments(segments);
    const item = {
      source: path.dirname(source),
      name: stripped[stripped.length - 1],
      destination: stripped.slice(0, -1).join('/'),
    };

    if (typeof options.name === 'function') {
      item.name = options.name(item);
    }
    if (typeof options.path === 'function') {
      item.destination = options.path(item);
    }
    if (typeof options.skip === 'function') {
      options.skip = options.skip(item);
    }
    if (typeof options.overwrite === 'function') {
      options.overwrite = options.overwrite(item);
    }

    const finalRelative = path.join(item.destination, item.name);
    const destination = path.join(outputDir, finalRelative);
    const exists = jetpack.exists(destination);
    const isBinary = BINARY_EXTENSIONS.test(item.name);

    if (options.skip) {
      result.skipped.push(finalRelative);
      continue;
    }

    // Retire: the file never scaffolds. An existing framework-owned-only copy
    // is deleted (one-time heal); consumer content is never destroyed.
    if (options.retire) {
      if (!exists) {
        result.skipped.push(finalRelative);
        continue;
      }

      let owned;
      if (isBinary) {
        owned = jetpack.read(source, 'buffer').equals(jetpack.read(destination, 'buffer'));
      } else {
        // Render the template through the same pipeline the scaffold used, so
        // an untouched consumer copy compares equal.
        let rendered = jetpack.read(source);
        if (options.template) {
          rendered = renderTokens(rendered, options.template);
        }
        if (transform) {
          rendered = transform(rendered, item);
        }
        owned = isFrameworkOwned(jetpack.read(destination), rendered);
      }

      if (owned) {
        jetpack.remove(destination);
        pruneEmptyDirs(path.dirname(destination), outputDir);
        result.removed.push(finalRelative);
        logger.warn(`Retired ${finalRelative} — framework-owned per-target doc; in a brand monorepo the BRAND ROOT (AGENTS.md / CHANGELOG.md / docs/) is the one doc home`);
      } else {
        result.skipped.push(finalRelative);
        logger.warn(`Kept ${finalRelative} — it carries consumer content. Per-target docs are retired in brand monorepos: move that content to the brand root (AGENTS.md notes / brand CHANGELOG.md / brand docs/), then delete the file`);
      }
      continue;
    }

    // Binary: copy or preserve — no content processing.
    if (isBinary) {
      if (exists && !options.overwrite) {
        result.skipped.push(finalRelative);
        continue;
      }
      jetpack.copy(source, destination, { overwrite: true });
      result.written.push(finalRelative);
      continue;
    }

    let contents = jetpack.read(source);
    let didMerge = false;

    // Per-rule template render happens BEFORE merging, so merges compare
    // rendered framework defaults against the consumer's file.
    if (options.template) {
      contents = renderTokens(contents, options.template);
    }

    if (options.merge && exists) {
      try {
        contents = mergeJson5Text(jetpack.read(destination), contents);
        didMerge = true;
      } catch (error) {
        logger.error(`Error merging config file ${finalRelative}: ${error.message}`);
        // Fall through to normal processing.
      }
    }

    if (options.mergeLines && exists) {
      try {
        contents = mergeLineBasedFiles(jetpack.read(destination), contents, item.name);
        didMerge = true;
      } catch (error) {
        logger.error(`Error merging line-based file ${finalRelative}: ${error.message}`);
      }
    }

    // Preserve the consumer's file unless a rule says otherwise
    if (exists && !options.overwrite && !didMerge) {
      result.skipped.push(finalRelative);
      continue;
    }

    if (transform) {
      contents = transform(contents, item);
    }

    // Idempotency: identical content is not a write.
    if (exists && jetpack.read(destination) === contents) {
      result.skipped.push(finalRelative);
      continue;
    }

    jetpack.write(destination, contents);
    (didMerge ? result.merged : result.written).push(finalRelative);
    logger.log(`${didMerge ? 'Merged' : 'Scaffolded'} → ${finalRelative}`);
  }

  return result;
}

// Judge whether an existing consumer file is framework-owned-only (safe to
// retire): it equals the rendered template, or both are marked and its Custom
// section is empty, whitespace-only, or exactly the template's own.
function isFrameworkOwned(existing, rendered) {
  if (existing.trim() === rendered.trim()) return true;
  if (!hasSectionMarkers(existing) || !hasSectionMarkers(rendered)) return false;
  const existingCustom = getCustomSection(existing).trim();
  return existingCustom === '' || existingCustom === getCustomSection(rendered).trim();
}

// Depth-first file walk that never follows symlinks.
function* walkFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      yield* walkFiles(abs);
    } else if (entry.isFile()) {
      yield abs;
    }
  }
}

// `_.name` → `.name` on every segment (dotfiles ship past npm's tarball filter).
function strippedSegments(segments) {
  return segments.map((s) => (s.startsWith('_.') ? s.slice(1) : s));
}

// Last-match-wins option resolution across the file map.
function resolveOptions(relativePath, fileMap) {
  let options = { ...RULE_DEFAULTS };

  for (const pattern in fileMap) {
    if (minimatch(relativePath, pattern, { dot: true })) {
      options = { ...options, ...fileMap[pattern] };
      options.rule = pattern;
    }
  }

  return options;
}

// The merge WRITE: the framework's seed fills what the consumer's file leaves out, by the
// one merge rule, so every consumer value and key stays. The consumer's JSON5 is
// hand-edited, so the merged object is never re-stringified over it: only the
// differences go through @omega.js/config's comment-preserving editor.
function mergeJson5Text(existingText, defaultsText) {
  const JSON5 = require('json5');
  const { applyConfigEdits } = require('@omega.js/config');

  const existing = JSON5.parse(existingText);
  const merged = deepMerge(JSON5.parse(defaultsText), existing);

  const edits = {};
  diffConfigPaths(existing, merged, '', edits);

  // Nothing to change is not a write: the file goes back byte for byte, final
  // newline included or not, so a rerun never touches it.
  if (Object.keys(edits).length === 0) {
    return existingText;
  }

  return applyConfigEdits(existingText, edits).replace(/\n*$/, '\n');
}

// Diff the merged object against the one on disk into dot-paths to set. Two objects at
// the same path recurse; anything else (a primitive, an array, a branch landing where
// the file has no object) is one value the editor writes whole.
function diffConfigPaths(existing, merged, prefix, edits) {
  for (const key of Object.keys(merged)) {
    const keyPath = prefix ? `${prefix}.${key}` : key;
    const nextValue = merged[key];
    const priorValue = existing[key];

    if (isPlainObject(nextValue) && isPlainObject(priorValue)) {
      diffConfigPaths(priorValue, nextValue, keyPath, edits);
    } else if (!isDeepStrictEqual(priorValue, nextValue)) {
      edits[keyPath] = nextValue;
    }
  }
}

module.exports = { applyDefaults };
