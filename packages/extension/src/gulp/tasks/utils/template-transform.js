// Libraries
const { Transform } = require('node:stream');
const path = require('path');
const { renderTokens, unresolvedTokens } = require('@omega.js/devkit/tokens');

// The static files that take tokens
const EXTENSIONS = ['html', 'md', 'liquid', 'json', 'yml', 'yaml'];

// The package task renders the manifest value by value, so a brand name with an
// apostrophe never breaks the file: here it passes through with its tokens.
const MANIFEST = 'manifest.json';

/**
 * The stream that renders the `{{ path }}` tokens of a project's static files on
 * their way from `src/` to `dist/`. A token nothing resolves ships as written
 * with a warning, since a static file may hold another engine's own `{{ }}`.
 *
 * @param {object} data - The values the token paths resolve against.
 * @param {object} options
 * @param {function(string): void} options.warn - Takes the line naming a file's unresolved tokens.
 * @returns {Transform} An object stream over the task's Vinyl files.
 */
function createTemplateTransform(data, { warn }) {
  return new Transform({
    objectMode: true,
    transform(file, encoding, callback) {
      // Skip directories
      if (file.isDirectory()) {
        return callback(null, file);
      }

      // The path under src/, forward slashes on every platform
      const relativePath = file.relative.replace(/\\/g, '/');
      const ext = path.extname(relativePath).toLowerCase().slice(1);
      if (relativePath === MANIFEST || !EXTENSIONS.includes(ext)) {
        return callback(null, file);
      }

      const contents = file.contents.toString();
      const rendered = renderTokens(contents, data);
      const leftover = unresolvedTokens(rendered);

      if (leftover.length > 0) {
        warn(`src/${relativePath}: unresolved token(s) ship literally: ${leftover.join(', ')}. Check config/omega.json5`);
      }

      // Update file contents if changed
      if (contents !== rendered) {
        file.contents = Buffer.from(rendered);
      }

      // Pass the file through
      callback(null, file);
    },
  });
}

module.exports = createTemplateTransform;
