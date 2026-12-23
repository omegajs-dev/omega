/**
 * The git REMOTE boundary: the url a checkout points at, parsed, retargeted and
 * written. The CLI BOOT prelude loads this module, so keep it light: never
 * require `deploy.js` here, whose load pulls in the pack and snapshot modules.
 *
 * Transport: `git` through execFile with an ARGV ARRAY, never a shell string, so
 * a remote url can never inject a command. Every call names its directory with
 * `-C`.
 */

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const jetpack = require('fs-jetpack');

/**
 * Parse a git remote URL into { owner, repo }.
 * Handles ssh (git@github.com:o/r.git), https (https://github.com/o/r.git),
 * and .git-less forms.
 * @param {string} url - remote URL
 * @returns {{ owner: string, repo: string }|null} Null for anything that is not a GitHub remote.
 */
function parseRemoteUrl(url) {
  const match = (url || '').trim().match(/github\.com[/:]([^/]+)\/([^/\s]+?)(?:\.git)?$/);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

/**
 * The address git clones a GitHub repo from and pushes to, the form `parseRemoteUrl` reads back.
 * @param {string} owner - Org or user.
 * @param {string} repo - The repo's bare name.
 * @returns {string} The https url.
 */
function repoUrl(owner, repo) {
  return `https://github.com/${owner}/${repo}.git`;
}

/**
 * The same remote url, addressing another repo: the slug is substituted in
 * place, so the url keeps its OWN form (an ssh remote stays ssh, an https
 * remote stays https, a `.git` suffix stays or stays absent). A rewrite that
 * normalized the form would change how the checkout authenticates.
 *
 * @param {string} url - The current remote url.
 * @param {string} slug - The `owner/name` to point it at.
 * @returns {string} The retargeted url.
 * @throws {Error} When the url is not a GitHub remote (the caller parsed it already).
 */
function retargetRemoteUrl(url, slug) {
  const current = parseRemoteUrl(url);
  if (!current) {
    throw new Error(`Cannot retarget a remote url that names no GitHub repo: ${String(url).trim() || '(none)'}`);
  }

  const trimmed = url.trim();
  const currentSlug = `${current.owner}/${current.repo}`;
  const at = trimmed.lastIndexOf(currentSlug);

  return trimmed.slice(0, at) + slug + trimmed.slice(at + currentSlug.length);
}

/**
 * A remote's url, as the checkout has it.
 * @param {object} options
 * @param {string} options.dir - The repository directory.
 * @param {string} [options.remote] - Remote name (default: origin).
 * @param {function} [options.execFn] - Injectable `(file, args, opts) => stdout` (tests).
 * @param {object} [options.env] - The environment git runs in and is found on (default: process.env).
 * @returns {string} The trimmed url.
 * @throws {Error} When git has no such remote, or the directory is no repository.
 */
function remoteUrl(options) {
  const { env = process.env } = options;
  const execFn = options.execFn || execFileSync;
  const args = ['-C', options.dir, 'remote', 'get-url', options.remote || 'origin'];

  return String(execFn('git', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env })).trim();
}

/**
 * Point a remote at another url.
 * @param {object} options
 * @param {string} options.dir - The repository directory.
 * @param {string} options.url - The url to set.
 * @param {string} [options.remote] - Remote name (default: origin).
 * @param {function} [options.execFn] - Injectable exec (tests).
 * @param {object} [options.env] - As remoteUrl takes it.
 * @returns {void}
 * @throws {Error} When git refuses the write.
 */
function setRemoteUrl(options) {
  const { env = process.env } = options;
  const execFn = options.execFn || execFileSync;
  const args = ['-C', options.dir, 'remote', 'set-url', options.remote || 'origin', options.url];

  execFn('git', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env });
}

/**
 * A brand's OWN `origin`, read and parsed: the one read the boot prelude, the
 * manage walk and the deploy share. The `.git` must sit AT the directory: a brand
 * nested in another repo has no origin of its own, and git, which walks UP, would
 * answer the ENCLOSING repo's. No origin, and one that is not a GitHub remote, are
 * expected conditions, so each answers its reason rather than throwing.
 *
 * @param {object} options - `dir`, the brand root, with `execFn` and `env` as remoteUrl takes them.
 * @returns {{ url: string, owner: string, repo: string, slug: string }|{ reason: 'no-git'|'no-origin'|'foreign-remote' }}
 */
function readOrigin(options) {
  if (!jetpack.exists(path.join(options.dir, '.git'))) return { reason: 'no-git' };

  let url;
  try {
    url = remoteUrl({ dir: options.dir, execFn: options.execFn, env: options.env });
  } catch (e) {
    return { reason: 'no-origin' };
  }

  const parsed = parseRemoteUrl(url);
  if (!parsed) return { reason: 'foreign-remote' };

  return { url, owner: parsed.owner, repo: parsed.repo, slug: `${parsed.owner}/${parsed.repo}` };
}

/**
 * Refuse when the brand's `origin` names another repo than the source repo its
 * config derives, for the verbs that ACT on the derived repo. The boot prelude
 * only states the same line: a fatal boot would lock out the verbs that fix it.
 * Nothing to compare (no origin, no derived repo) is no refusal.
 * @param {object} options - `dir`, `execFn` and `env` as readOrigin takes them; the config loads by `env` too.
 * @param {object} [options.config] - The composed config (default: the brand's PRODUCTION config, from `dir`).
 * @returns {object} The `readOrigin` answer, so a caller can read why there was no origin.
 * @throws {Error} The drift line, from `@omega.js/config`'s `repoDrift`.
 */
function assertOriginMatches(options) {
  const origin = readOrigin(options);
  if (!origin.slug) return origin;

  const { loadConfig, repoDrift } = require('@omega.js/config');
  const config = options.config || loadConfig(options.dir, null, { environment: 'production', env: options.env }).config;
  const drift = repoDrift(origin.slug, config);

  if (drift) throw new Error(drift);

  return origin;
}

module.exports = {
  parseRemoteUrl,
  repoUrl,
  retargetRemoteUrl,
  remoteUrl,
  setRemoteUrl,
  readOrigin,
  assertOriginMatches,
};
