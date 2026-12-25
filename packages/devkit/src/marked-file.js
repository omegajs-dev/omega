/**
 * The ONE writer of a whole marked file at a project root (.gitignore,
 * .gitattributes, AGENTS.md): the framework's lines under Default, rewritten on
 * every run, and the project's own under Custom, kept verbatim. The merge itself
 * is merge-line-files.js.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mergeLineBasedFiles, hasSectionMarkers, DEFAULT_MARKER, CUSTOM_MARKER } = require('./merge-line-files');

/**
 * The marked text of a file's framework lines, its Custom section empty.
 *
 * @param {string[]} lines - The Default section's lines
 * @returns {string}
 */
function renderMarked(lines) {
  return [DEFAULT_MARKER, ...lines, '', CUSTOM_MARKER, ''].join('\n');
}

/**
 * Ensure {root}/{fileName} is the marked file for this template: created when
 * missing, a marked file's Default section healed, a file from before the
 * markers converged once with its own lines under Custom. Idempotent.
 *
 * @param {string} root - Directory whose file is ensured
 * @param {string} fileName - The file's name (e.g. `.gitignore`), which picks the marker flavor
 * @param {string} template - The marked template
 * @param {{ dryRun?: boolean, converge?: function(string): string }} [options] - dryRun: the same
 *   verdict, nothing written. converge: the lines an unmarked file keeps (default: every line)
 * @returns {'present'|'created'|'healed'|'converged'}
 */
function ensureMarkedFile(root, fileName, template, { dryRun = false, converge = (text) => text } = {}) {
  const file = path.join(root, fileName);
  const existing = jetpack.read(file);

  if (existing === undefined) {
    if (!dryRun) jetpack.write(file, template);
    return 'created';
  }

  const marked = hasSectionMarkers(existing, fileName);
  const next = mergeLineBasedFiles(marked ? existing : converge(existing), template, fileName);
  if (next === existing) {
    return 'present';
  }
  if (!dryRun) jetpack.write(file, next);
  return marked ? 'healed' : 'converged';
}

module.exports = { renderMarked, ensureMarkedFile };
