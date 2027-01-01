/**
 * Whether a brand was built green after a commit of omega, read from the log its own
 * `omega build` leaves at its root. Nothing here starts a build or changes a file of a brand.
 */

// Libraries
const fs = require('node:fs');
const path = require('node:path');
const { readLogHeader } = require('@omega.js/devkit/attach-log-file');
const { isInside } = require('@omega.js/devkit/typed-path');
const { companyCodePaths, resolveCompanyRoot } = require('../packages/config/src/company.js');
const { selectTargets } = require('../packages/manager/src/lib/target-selection.js');
const { readFanout } = require('../packages/manager/src/lib/verb-fanout.js');
const { git } = require('./changed-parts.js');

// Constants
// The folders a build is made from, in a brand and in its company
const SHARED = ['config', 'assets', 'themes'];
// The brand's own words about itself or a target. A page under src/pages/docs/ is built
const NOT_BUILT = /^(?:targets\/[^/]+\/)?(?:CHANGELOG\.md$|docs\/)/;

/**
 * The paths in a company's folder that a build of one of its brands is made from.
 * @param {Array<{ name: string, target: string }>} targets - The brand's targets, of discoverTargets().
 * @returns {string[]}
 */
function sharedPlaces(targets) {
  return [...SHARED, ...targets.filter(({ target }) => target === 'backend').flatMap(({ name }) => companyCodePaths(name))];
}

/**
 * A file as it is printed for a brand.
 * @param {string} folder - The brand's folder.
 * @param {string} file - The whole path.
 * @returns {string} From the brand's folder on, or whole when it lies elsewhere.
 */
function shownFrom(folder, file) {
  return isInside(folder, file) ? path.relative(folder, file).split(path.sep).join('/') : file;
}

/**
 * The first file of a folder that was changed after a build. One the build itself wrote is older
 * than the last line of its log.
 * @param {string} folder - A brand's folder, or its company's.
 * @param {string[]} places - The paths in it that a build is made from.
 * @param {number} builtAt - When the log was last written, in milliseconds.
 * @param {object} env - Git's environment.
 * @returns {{ file?: string, fault?: string }} `file` from the folder on, none for no change, or
 *   git's line as `fault` when it could not tell.
 */
function changeSince(folder, places, builtAt, env) {
  const status = git(folder, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...places], env);
  if (status.status !== 0) return { fault: status.fault ?? `git status ended with ${status.status ?? status.signal}` };

  // Git names each file from the top of its repo, which can lie above the folder
  const above = git(folder, ['rev-parse', '--show-prefix'], env).stdout.trim();
  return {
    file: status.stdout.split('\0').filter(Boolean)
      .map((entry) => entry.slice('XY '.length + above.length))
      .filter((file) => !NOT_BUILT.test(file))
      // A file that is gone has no time of its own
      .find((file) => fs.lstatSync(path.join(folder, file), { throwIfNoEntry: false })?.mtimeMs > builtAt),
  };
}

/**
 * Whether a brand's last build proves it for a commit.
 * @param {string} folder - The brand's folder.
 * @param {object} options
 * @param {string} options.since - The commit's time, of lastShipped().
 * @param {Array<{ name: string, target: string }>} options.targets - The targets that have to be in it, of discoverTargets().
 * @param {object} [options.env] - The environment of git, and of the list its company is found on (default: process.env).
 * @returns {string|null} null for a green build, else the words that say what is missing.
 */
function buildState(folder, { since, targets, env = process.env }) {
  const log = path.join(folder, 'logs', 'build.log');
  if (!fs.existsSync(log)) return 'never built';

  const text = fs.readFileSync(log, 'utf8');
  const header = readLogHeader(text.split('\n', 1)[0]);
  if (header === null) return 'never built';
  if (Date.parse(header.startedAt) < Date.parse(since)) return `built before the commit of ${since}`;

  const { dryRun, targets: ended } = readFanout(text);
  if (ended === null) return 'its build did not end';
  for (const { name } of targets) {
    if (dryRun || !Object.hasOwn(ended, name)) return `${name} was not built`;
    if (!ended[name]) return `${name} failed to build, see ${log}`;
  }

  // What a company shares is built into each of its brands
  const company = resolveCompanyRoot(folder, { env });
  for (const [root, places] of [[folder, [...SHARED, 'targets']], ...(company ? [[company, sharedPlaces(targets)]] : [])]) {
    const { file, fault } = changeSince(root, places, fs.statSync(log).mtimeMs, env);
    if (fault) return `git could not tell what changed after the build: ${fault}`;
    if (file) return `${shownFrom(folder, path.join(root, file))} changed after the build`;
  }
  return null;
}

/**
 * The command that builds a brand, for a person to run.
 * @param {string} folder - The brand's folder.
 * @param {Array<{ name: string, target: string }>} targets - Of discoverTargets(), in any order.
 * @returns {string} It names each target in the order a build takes them, and pays no AI for a translation.
 */
function buildCommand(folder, targets) {
  const names = selectTargets({ targets }).selected.map(({ name }) => name);
  return `cd ${/\s/.test(folder) ? `"${folder}"` : folder} && npx omega build --target=${names.join(',')} --cached-only`;
}

module.exports = { sharedPlaces, shownFrom, buildState, buildCommand };
