/**
 * env-watch: the `.env` chain as a WATCH INPUT for the web, desktop and extension
 * dev lanes. The backend's stage watch has its own (stage-functions.js).
 *
 * Every layer is watched (company, brand, target), each as TWO files, its `.env`
 * and the `.env.<environment>` overlay that wins over it. DIRECTORIES are
 * watched, not the files: an editor's save replaces the inode, which a file watch
 * does not survive, and a layer's `.env` may not exist yet.
 *
 * Values NEVER reach a log line: a reload names the FILE that changed.
 */

const fs = require('node:fs');
const path = require('node:path');
const { envLevelFiles, envEnvironment, reloadEnv } = require('@omega.js/config');

// Long enough to collapse an editor's save burst into one reload — the same
// settle the other dev watchers use.
const DEBOUNCE_MS = 250;

/**
 * Watch every file config's `envLevelFiles` lists and reload the cascade into `env` on a
 * change, so the NEXT rebuild reads the added, edited and dropped keys alike. A SHELL-set
 * value always wins. A directory that does not exist is skipped.
 * @param {object} options - Beside the keys below, `env`, the environment reloaded (default: process.env).
 * @param {string} options.projectDir - The target root.
 * @param {string} [options.target] - Target name, which delivers the schema's `deliverAs` renames.
 * @param {string} [options.environment] - The environment whose overlay is an input (default: the running one).
 * @param {function} [options.log] - Line logger (silent by default).
 * @param {number} [options.debounceMs]
 * @returns {{ inputs: Array<{ level: string, file: string }>, close: function }} `inputs`: absolute paths, weakest level first.
 */
function watchEnvChain(options) {
  const { projectDir, env = process.env } = options;
  const environment = options.environment || envEnvironment({ env });
  const log = options.log || (() => {});
  const debounceMs = options.debounceMs || DEBOUNCE_MS;
  const inputs = envLevelFiles(projectDir, { environment, env });

  // dir → the file names that dir contributes to the chain
  const byDir = new Map();
  for (const input of inputs) {
    const dir = path.dirname(input.file);
    if (!byDir.has(dir)) byDir.set(dir, new Set());
    byDir.get(dir).add(path.basename(input.file));
  }

  const watchers = [];
  let timer = null;

  for (const [dir, names] of byDir) {
    if (!fs.existsSync(dir)) continue;

    const watcher = fs.watch(dir, (event, filename) => {
      if (!names.has(filename)) return;

      clearTimeout(timer);
      timer = setTimeout(() => {
        reloadEnv(projectDir, { target: options.target, env, environment });
        log(`Reloaded the .env cascade — ${path.join(dir, filename)} changed`);
      }, debounceMs);
    });

    // UNREF'd: this watch rides ALONG with a dev lane, it never IS one. An
    // open fs.watch holds the event loop, so a ref'd handle would leave gulp
    // running forever after the app it served quits (desktop's `serve` ends
    // its task on electron's exit, and nothing else keeps that process up).
    watcher.unref();
    watchers.push(watcher);
  }

  return {
    inputs,
    close: () => {
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    },
  };
}

module.exports = { watchEnvChain, DEBOUNCE_MS };
