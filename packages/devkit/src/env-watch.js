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
const { resolveEnvChain, envLayerFiles, envEnvironment, reloadEnv } = require('@omega.js/config');

// Long enough to collapse an editor's save burst into one reload — the same
// settle the other dev watchers use.
const DEBOUNCE_MS = 250;

/**
 * The `.env` files a dev watcher treats as inputs, weakest layer first: each
 * layer of the chain and the overlay that wins over it. Existence is not checked
 * here: a layer's file can appear mid-session. Not the backend's `envWatchInputs`,
 * which is brand and company only.
 * @param {string} projectDir - The target root (its .env is the local layer).
 * @param {object} [options]
 * @param {string} [options.environment] - The environment whose overlay counts
 *   (defaults to the running one, the same answer loadEnv resolves).
 * @param {object} [options.env] - What names the running one and the machine's brand registry (default: process.env).
 * @returns {Array<{ layer: 'company'|'brand'|'target', path: string }>} Absolute paths.
 */
function envChainWatchInputs(projectDir, { env = process.env, environment = envEnvironment({ env }) } = {}) {
  const chain = resolveEnvChain(projectDir, { env });

  return [
    ...envLayerFiles(chain.company, environment).map((file) => ({ layer: 'company', path: file })),
    ...envLayerFiles(chain.brand, environment).map((file) => ({ layer: 'brand', path: file })),
    ...envLayerFiles(chain.local, environment).map((file) => ({ layer: 'target', path: file })),
  ];
}

/**
 * Watch the whole `.env` chain and reload the cascade into `env` on a change, so the
 * NEXT rebuild reads the new values: added, edited and dropped keys alike. A SHELL-set
 * value always wins. A directory that does not exist is skipped.
 * @param {object} options - Beside the keys below, `env`, the environment reloaded (default: process.env).
 * @param {string} options.projectDir - The target root.
 * @param {string} [options.target] - Target name, which delivers the schema's `deliverAs` renames.
 * @param {string} [options.environment] - The environment whose overlay is an input (default: the running one).
 * @param {function} [options.log] - Line logger (silent by default).
 * @param {number} [options.debounceMs]
 * @returns {{ inputs: Array<{ layer: string, path: string }>, close: function }}
 */
function watchEnvChain(options) {
  const { projectDir, env = process.env } = options;
  const environment = options.environment || envEnvironment({ env });
  const log = options.log || (() => {});
  const debounceMs = options.debounceMs || DEBOUNCE_MS;
  const inputs = envChainWatchInputs(projectDir, { env, environment });

  // dir → the file names that dir contributes to the chain
  const byDir = new Map();
  for (const input of inputs) {
    const dir = path.dirname(input.path);
    if (!byDir.has(dir)) byDir.set(dir, new Set());
    byDir.get(dir).add(path.basename(input.path));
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

module.exports = { envChainWatchInputs, watchEnvChain, DEBOUNCE_MS };
