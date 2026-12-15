/**
 * Secrets and placeholders.
 *
 * `${NAME}` in an upstream's command/args/env resolves from the session env override,
 * then the overlay `.env`, then the environment, so tokens never live in a tracked
 * config.json. `${NAME:-default}` takes the literal default when they all miss; other
 * shell forms (`${VAR:+...}`) pass through untouched.
 *
 * `${MCP_ROUTER_ROOT}` is reserved: it is this package's root, ahead of every lookup. A
 * bare `node`/`npm`/`npx` command becomes an absolute path, so a child comes up where
 * those names are not on the router's own PATH.
 */

const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const { log } = require('./log.js');
const { PACKAGE_ROOT, envFile } = require('./paths.js');

const RESERVED = { MCP_ROUTER_ROOT: PACKAGE_ROOT };
const RESOLVABLE_BINS = new Set(['node', 'npm', 'npx']);

/**
 * Read the overlay .env into a plain object. Node's own `util.parseEnv` does
 * the parsing: quoting, escapes inside double quotes, `export` prefixes and
 * trailing comments are all its business, never ours.
 *
 * @param {string} [file] - Path to read; defaults to the resolved env file
 * @param {object} [options]
 * @param {object} [options.env] - The environment that names that file (default: process.env)
 * @returns {object} NAME → value (a missing file is not an error: the environment may still answer)
 */
function loadEnvFile(file, { env } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(file || envFile({ env }), 'utf8');
  } catch {
    return {};
  }
  return parseEnv(raw);
}

/**
 * Substitute `${NAME}` and `${NAME:-default}` placeholders in one string.
 *
 * @param {string} str - The raw command/arg/env value
 * @param {object} secrets - Values from the overlay .env
 * @param {object} [overrides] - Session env override; beats both ambient sources
 * @param {object} [options]
 * @param {object} [options.env] - The environment asked after the secrets (default: process.env)
 * @returns {string} The resolved string; a placeholder with no value and no default stays literal
 */
function interpolate(str, secrets, overrides = {}, { env = process.env } = {}) {
  return String(str).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, name, fallback) => {
    if (RESERVED[name] !== undefined) return RESERVED[name];
    if (overrides[name] !== undefined) return overrides[name];
    if (secrets[name] !== undefined) return secrets[name];
    if (env[name] !== undefined) return env[name];
    // A default IS a value — nothing is missing, so nothing is warned about.
    if (fallback !== undefined) return fallback;
    log('warn', `No value for placeholder ${whole} (expected in ${envFile({ env })} or the environment); leaving literal`);
    return whole;
  });
}

/**
 * Resolve a bare `node`/`npm`/`npx` to the binary beside this process's own
 * node. process.execPath is the real, already-resolved node even when the
 * router was launched through a shell shim or from an nvm-only PATH, so its
 * siblings are reachable where the bare name is not — which is the difference
 * between a child that starts and a `Request timed out`.
 *
 * @param {string} cmd - The interpolated command from a registry entry
 * @returns {string} The absolute sibling when it exists; otherwise `cmd` untouched, to fall back to PATH
 */
function resolveBin(cmd) {
  if (cmd.includes('/') || cmd.includes('\\')) return cmd;
  if (!RESOLVABLE_BINS.has(cmd)) return cmd;
  if (cmd === 'node') return process.execPath;
  // win32 names these npx.cmd/npm.cmd on disk; probe rather than assume.
  const names = process.platform === 'win32' ? [`${cmd}.cmd`, cmd] : [cmd];
  for (const name of names) {
    const candidate = path.join(path.dirname(process.execPath), name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return cmd;
}

/**
 * Resolve an upstream's spawn shape. Re-reads .env on every call so a rotated
 * token is picked up without a router restart.
 *
 * A session env override (`router__enable_upstream {env}`) has to be passed in:
 * the values are baked here, never expanded later by a child shell.
 *
 * @param {object} upstream - A registry entry (`command`, `args`, `env`)
 * @param {object} [overrideEnv] - Session env override for placeholder resolution
 * @param {object} [options] - `env`, which names the .env file and is asked after it (default: process.env)
 * @returns {{command: string, args: string[], env: object}} Interpolated spawn shape
 */
function resolveSpawn(upstream, overrideEnv = {}, { env } = {}) {
  const secrets = loadEnvFile(undefined, { env });
  const fill = (value) => interpolate(value, secrets, overrideEnv, { env });
  return {
    command: resolveBin(fill(upstream.command)),
    args: (upstream.args || []).map(fill),
    env: Object.fromEntries(Object.entries(upstream.env || {}).map(([key, value]) => [key, fill(value)])),
  };
}

module.exports = { loadEnvFile, interpolate, resolveBin, resolveSpawn, RESERVED };
