/**
 * `omega update` core: the ONE dependency-freshness implementation behind every
 * framework's update verb (docs/shared/updates.md). Omega sets no wait for a new
 * release: one the person's own npm would refuse is QUARANTINED (readHold). A breaking
 * release needs the explicit --major opt-in.
 *
 * `file:`/`link:`/git specs have no registry story: skipped with a note, never
 * updated. The registry read is the one npm is set to (npm-registry.js).
 */
const path = require('node:path');
const fs = require('node:fs');
const { dryRunLine } = require('./dry-run.js');
const { findInstallRoot, isLocalCheckout, resolvePackageRealDir } = require('./local.js');
const { packageUrl } = require('./npm-registry.js');
const { installRoute, installWords, lookForRoute } = require('./safe-install.js');
const { runProgram } = require('./start-program.js');

const DAY_MS = 24 * 60 * 60 * 1000;

// How long newerRelease looks before it gives up: the command that asked is waiting to get on
const LOOK_LIMIT_MS = 10 * 1000;

// The first npm that holds a min-release-age, and the first that reads its list: an
// older one answers what is written and heeds none of it
const AGE_SINCE = '11.10.0';
const LIST_SINCE = '11.17.0';

// What makes npm write a spec back in the shape it had; with neither it writes `^<version>`
const SAVE_TILDE = ' --save-prefix="~"';
const SAVE_EXACT = ' --save-exact';

// What a run with no update to make says, a dry one too
const NOTHING_DUE = 'Nothing to install.';

// Specs with no registry story: local links, git, tarball URLs, and the
// bare `owner/repo` GitHub shorthand (never a valid version range).
const NON_REGISTRY_SPEC = /^(file:|link:|workspace:|portal:|git\+|git:|github:|https?:)/;

/**
 * Parse a semver-ish version string into comparable parts.
 * @param {string} value - e.g. '1.2.3', 'v1.2.3', '1.2.3-beta.1'
 * @returns {{ major: number, minor: number, patch: number, prerelease: string|null }|null}
 */
function parseVersion(value) {
  const match = String(value || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || null,
  };
}

/**
 * Compare two version strings (-1 / 0 / 1). A prerelease sorts BEFORE its
 * release triple; two prereleases compare lexically (enough for max-picking).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return 0;

  for (const key of ['major', 'minor', 'patch']) {
    if (va[key] !== vb[key]) return va[key] < vb[key] ? -1 : 1;
  }
  if (va.prerelease === vb.prerelease) return 0;
  if (va.prerelease === null) return 1;
  if (vb.prerelease === null) return -1;
  return va.prerelease < vb.prerelease ? -1 : 1;
}

/**
 * Whether a version is a release: a prerelease, or a string that is no version, is not.
 * @param {string} version
 * @returns {boolean}
 */
function isStable(version) {
  return parseVersion(version)?.prerelease === null;
}

/**
 * Whether a package is one of the family, which ships together at one version.
 * @param {string} [name] - package name
 * @returns {boolean}
 */
function isFamily(name = '') {
  return name.startsWith('@omega.js/');
}

/**
 * The one breaking rule: the first number that is not 0 moved, so a 0.x minor and a
 * 0.0.x patch break. The family breaks on a new first number alone, since `omega update`
 * is its only mover and would hold every one of its 0.x releases.
 * @param {string} from - a version
 * @param {string} to - a version
 * @param {string} [name] - package name, left out for npm's own reading of a caret
 * @returns {boolean}
 */
function isBreaking(from, to, name) {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (a.major !== b.major) return true;
  if (a.major !== 0 || isFamily(name)) return false;
  return a.minor !== b.minor || (a.minor === 0 && a.patch !== b.patch);
}

/**
 * Classify the jump between two versions.
 * @param {string} from
 * @param {string} to
 * @param {string} [name] - package name, as isBreaking takes it
 * @returns {'major'|'minor'|'patch'|null} null when equal/unparseable
 */
function classifyBump(from, to, name) {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (!a || !b || compareVersions(from, to) === 0) return null;
  if (isBreaking(from, to, name)) return 'major';
  return a.minor !== b.minor ? 'minor' : 'patch';
}

/**
 * Whether a spec points at the npm registry at all.
 * @param {string} spec - package.json dependency value
 * @returns {boolean}
 */
function isRegistrySpec(spec) {
  const value = String(spec || '').trim();
  if (NON_REGISTRY_SPEC.test(value)) return false;
  // GitHub shorthand: owner/repo — a '/' never appears in a version range
  if (value.includes('/')) return false;
  return true;
}

/**
 * Extract the base version from a range spec ('^1.2.3' → '1.2.3').
 * @param {string} spec
 * @returns {string|null} null when the spec has no single base ('*', 'latest', '1.x')
 */
function cleanSpec(spec) {
  const match = String(spec || '').trim().match(/^[\^~=]?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
  return match ? match[1] : null;
}

/**
 * Highest stable version satisfying a range spec — npm-outdated's "wanted".
 * Understands the specs this ecosystem actually writes: exact, ^, ~, >=,
 * x-ranges ('1.2.x', '1.x', '1'), and '*'/''/'latest'. Anything else → null.
 * @param {string} spec
 * @param {string[]} versions - all published versions
 * @returns {string|null}
 */
function resolveWanted(spec, versions) {
  const value = String(spec || '').trim();
  const stable = versions.filter(isStable).sort(compareVersions);
  const max = (list) => (list.length > 0 ? list[list.length - 1] : null);

  if (value === '*' || value === '' || value === 'latest') return max(stable);

  const base = cleanSpec(value);
  if (base) {
    const parsed = parseVersion(base);
    const atLeast = stable.filter((v) => compareVersions(v, base) >= 0);

    if (value.startsWith('^')) {
      // No name: npm reads a family caret as it reads any other
      return max(atLeast.filter((v) => !isBreaking(base, v)));
    }
    if (value.startsWith('~')) {
      return max(atLeast.filter((v) => {
        const candidate = parseVersion(v);
        return candidate.major === parsed.major && candidate.minor === parsed.minor;
      }));
    }
    // Exact (with or without '=')
    return versions.includes(base) ? base : null;
  }

  if (value.startsWith('>=')) {
    const floor = cleanSpec(value.slice(2));
    return floor ? max(stable.filter((v) => compareVersions(v, floor) >= 0)) : null;
  }

  // x-ranges: '1', '1.x', '1.2', '1.2.x', '1.2.*' ('1.2.3' exact was handled above)
  const xMatch = value.match(/^(\d+)(?:\.(\d+|[x*]))?(?:\.[x*])?$/);
  if (xMatch) {
    const major = Number(xMatch[1]);
    const minor = xMatch[2] === undefined || /[x*]/.test(xMatch[2]) ? null : Number(xMatch[2]);
    return max(stable.filter((v) => {
      const candidate = parseVersion(v);
      return candidate.major === major && (minor === null || candidate.minor === minor);
    }));
  }

  return null;
}

/**
 * What an npm holds, from its answer to readHold's question: a `<name>=<value>` line for each
 * setting. A written `before` wins over an age.
 * @param {string} answer - npm's answer
 * @param {object} [options]
 * @param {number|Date} [options.now] - the moment an age counts back from (default: now)
 * @returns {{ before: Date|null, exempt: string[] }} the date npm takes no release after, and
 *   the names it takes all the same: an exact one or a `<scope>/*`
 */
function parseHold(answer, { now = Date.now() } = {}) {
  // '' for a setting nobody wrote, which npm spells three ways
  const read = (name) => {
    const value = answer.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1].trim() ?? '';
    return ['null', 'undefined'].includes(value) ? '' : value;
  };
  const isSince = (version) => compareVersions(read('npm-version'), version) >= 0;

  // No date at all where none is written, or where npm answers `Invalid Date` for one that is none
  const date = new Date(read('before'));
  const list = isSince(LIST_SINCE) ? read('min-release-age-exclude') : '';
  // An age of 0 is no wait, to npm as here
  const age = isSince(AGE_SINCE) ? Number(read('min-release-age')) : 0;

  let before = null;
  if (!Number.isNaN(date.getTime())) before = date;
  else if (age > 0) before = new Date(now - age * DAY_MS);

  return { before, exempt: list.split(',').map((name) => name.trim()).filter(Boolean) };
}

/**
 * Ask the npm that does the install which releases it takes, from the install root, whose
 * `.npmrc` counts. Never with `--prefix`, which moves npm's global settings file as well.
 * `--no-workspaces`: npm refuses the question in a workspace folder.
 * @param {object} options
 * @param {string} options.dir - target directory
 * @param {'npu'|'sfw'|'npm'} options.route - the way the install goes (installRoute): npu adds a wait of its own
 * @param {object} [options.env] - the environment npm runs in and is found on (default: process.env)
 * @param {AbortSignal} [options.signal] - ends the question, and the npm that was asked with all it started
 * @returns {Promise<{ before: Date|null, exempt: string[] }>} as parseHold
 * @throws {Error} npm's own message: the install after it would fail too
 */
async function readHold({ dir, route, env = process.env, signal }) {
  const question = `${route === 'npu' ? 'npu npm' : 'npm'} config get npm-version before min-release-age min-release-age-exclude --no-workspaces`;
  return parseHold(await runProgram(question, { cwd: findInstallRoot(dir), stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true, env, signal }));
}

/**
 * The one hold rule: a release published after npm's date is held, unless its package is on
 * npm's list. One with no publish time is never held.
 * @param {object} options
 * @param {string} options.name - package name
 * @param {string|Date|null} [options.publishedAt] - the release's publish time
 * @param {{ before: Date|null, exempt: string[] }|null} [options.hold] - parseHold's answer; none holds nothing
 * @returns {boolean}
 */
function isHeld({ name, publishedAt, hold }) {
  if (!hold?.before || !publishedAt || new Date(publishedAt) <= hold.before) return false;
  return !hold.exempt.some((entry) => (entry.endsWith('/*')
    ? name.startsWith(entry.slice(0, -1))
    : name === entry));
}

/**
 * The day of a date, as the report prints it.
 * @param {Date} date
 * @returns {string} e.g. '2026-01-31'
 */
function dayOf(date) {
  return date.toISOString().split('T')[0];
}

/**
 * A release's age in whole days.
 * @param {string} [publishedAt] - its publish time, ISO
 * @returns {number|null} null when the registry gave no time
 */
function ageInDays(publishedAt) {
  return publishedAt ? Math.floor((Date.now() - new Date(publishedAt).getTime()) / DAY_MS) : null;
}

/**
 * The one pick: the newest version the run may take, or, when that one is held, the highest
 * below it that is not and that moves the installed copy. A bare run may take every release
 * short of a breaking one, a --major run every one up to the registry's `latest` tag.
 * @param {object} row - a buildUpdateReport row
 * @param {object} [options]
 * @param {boolean} [options.major] - allow breaking jumps
 * @param {object|null} [options.hold] - as isHeld takes it
 * @returns {{ to: string|null, held: string|null }} the version to install, and the newer one held
 */
function pickTarget(row, { major, hold } = {}) {
  const inRange = row.versions.filter((version) => {
    // 0 for a version nothing can compare, so what is left parses
    if (compareVersions(version, row.current) <= 0) return false;
    if (major) return version === row.latest || (isStable(version) && compareVersions(version, row.latest) < 0);
    return isStable(version) && !isBreaking(row.current, version, row.name);
  }).sort(compareVersions);

  const waits = (version) => isHeld({ name: row.name, publishedAt: row.time?.[version], hold });
  const newest = inRange.at(-1) ?? null;
  if (newest === null || newest === row.installed || !waits(newest)) return { to: newest, held: null };

  const onDisk = row.installed ?? row.current;
  return { to: inRange.findLast((version) => compareVersions(version, onDisk) > 0 && !waits(version)) ?? null, held: newest };
}

/**
 * Find a dependency's physically installed version: the nearest copy
 * `resolvePackageRealDir` finds from dir (npm hoists to the brand root in
 * brand monorepos).
 * @param {string} name - package name
 * @param {string} dir - starting directory
 * @returns {string|null}
 */
function findInstalledVersion(name, dir) {
  const installed = resolvePackageRealDir(name, dir);
  if (!installed) return null;

  try {
    return JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version || null;
  } catch (e) {
    return null;
  }
}

/**
 * Live registry lookup — full packument (the abbreviated form has no publish
 * times). The ONE network call of the verb.
 * @param {string} name - package name
 * @param {object} [options]
 * @param {object} [options.env] - the environment npm's registry setting is read from (default: process.env)
 * @param {AbortSignal} [options.signal] - ends the lookup
 * @returns {Promise<{ latest: string|null, versions: string[], time: object }>}
 */
async function fetchPackument(name, { env, signal } = {}) {
  const response = await fetch(packageUrl(name, { env }), {
    headers: { Accept: 'application/json' },
    signal,
  });
  if (response.status === 404) {
    // Zero publishes so far for @omega.js/* (HARD RULE 2) — a 404 is expected
    // in-monorepo, so say what it means instead of a bare status code
    throw new Error('not on the registry (unpublished?)');
  }
  if (!response.ok) {
    throw new Error(`registry ${response.status} for ${name}`);
  }
  const body = await response.json();
  return {
    latest: body['dist-tags']?.latest || null,
    versions: Object.keys(body.versions || {}),
    time: body.time || {},
  };
}

/**
 * Build the full update report for one target's package.json.
 * @param {object} options
 * @param {string} options.dir - target directory (package.json + node_modules climb)
 * @param {string[]} [options.only] - check just these package names
 * @param {string[]} [options.skip] - leave these package names out: no lookup and no row
 * @param {object|null} [options.hold] - as isHeld takes it
 * @param {object} [options.env] - the environment npm's registry setting is read from (default: process.env)
 * @param {AbortSignal} [options.signal] - ends the lookups, each left as its row's error
 * @returns {Promise<{ project: string, rows: object[], locals: object[] }>}
 */
async function buildUpdateReport(options) {
  const { dir, hold, env = process.env, signal } = options;

  const manifestPath = path.join(dir, 'package.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No package.json in ${dir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  // `only` narrows the manifest to a named set — the brand-root shell rides
  // the fan-out for its @omega.js/manager pin alone, and a brand's own
  // root tooling is none of that leg's business.
  const only = Array.isArray(options.only) ? new Set(options.only) : null;
  const skip = new Set(options.skip);
  const pick = (deps) => Object.fromEntries(Object.entries(deps).filter(([name]) => (!only || only.has(name)) && !skip.has(name)));

  const groups = [
    ['prod', pick(manifest.dependencies || {})],
    ['dev', pick(manifest.devDependencies || {})],
  ];

  const locals = [];
  const rows = [];

  await Promise.all(groups.flatMap(([group, deps]) => Object.entries(deps).map(async ([name, spec]) => {
    if (!isRegistrySpec(spec)) {
      locals.push({ name, group, spec });
      return;
    }

    const installed = findInstalledVersion(name, dir);
    const current = cleanSpec(spec) || installed;

    const row = {
      name, group, spec, current, installed,
      wanted: null, latest: null, versions: [],
      bump: null, publishedAt: null, ageDays: null, quarantined: false, error: null,
    };
    rows.push(row);

    let packument;
    try {
      packument = await fetchPackument(name, { env, signal });
    } catch (e) {
      row.error = e.message;
      return;
    }

    row.versions = packument.versions;
    row.time = packument.time;
    row.wanted = resolveWanted(spec, packument.versions);
    row.latest = packument.latest
      || resolveWanted('*', packument.versions);
    row.bump = classifyBump(current, row.latest, name);

    const publishedAt = packument.time?.[row.latest];
    if (publishedAt) {
      row.publishedAt = new Date(publishedAt);
      row.ageDays = ageInDays(publishedAt);
      row.quarantined = isHeld({ name, publishedAt, hold }) && installed !== row.latest;
    }
  })));

  // Only rows needing attention, prod before dev, alpha within group
  const rank = { prod: 0, dev: 1 };
  const attention = rows
    .filter((row) => row.error || (row.latest && row.latest !== row.current) || (row.installed && row.current && row.installed !== row.current))
    .sort((a, b) => (rank[a.group] - rank[b.group]) || a.name.localeCompare(b.name));

  locals.sort((a, b) => a.name.localeCompare(b.name));

  return { project: manifest.name || path.basename(dir), rows: attention, locals };
}

/**
 * Pick the updates a run installs (pickTarget), and what it holds: the release npm would
 * refuse, with the version installed `instead`, and the breaking one that waits for --major.
 * @param {object[]} rows - buildUpdateReport rows
 * @param {object} [options]
 * @param {boolean} [options.major] - allow breaking jumps to latest
 * @param {object|null} [options.hold] - as isHeld takes it
 * @returns {{ updates: object[], quarantined: object[], majorsHeld: object[] }}
 */
function selectUpdates(rows, options = {}) {
  const { major, hold } = options;

  const updates = [];
  const quarantined = [];
  const majorsHeld = [];

  for (const row of rows) {
    if (row.error || !row.current) continue;

    const { name, group, spec, current: from } = row;
    const { to, held } = pickTarget(row, { major, hold });

    if (to) updates.push({ name, group, spec, from, to, bump: classifyBump(from, to, name) });
    if (held) quarantined.push({ name, from, to: held, ageDays: ageInDays(row.time?.[held]), instead: to });

    // An installed `latest` is held from nothing, unless this run puts an older version over it
    if (!major && row.bump === 'major' && (to || row.latest !== row.installed)) {
      majorsHeld.push({ name, from, to: row.latest });
    }
  }

  return { updates, quarantined, majorsHeld };
}

/**
 * The release of one package `omega update` could move a target to, a breaking one included:
 * the installed copy, npm's registry and what the person's npm takes, read as that verb reads them.
 * @param {object} options
 * @param {string} options.dir - target directory
 * @param {string} options.name - package name
 * @param {object} [options.env] - as buildUpdateReport and readHold take it (default: process.env)
 * @returns {Promise<{ installed: string, latest: string, isBreaking: boolean }|null>} null when the target
 *   is current or works on a checkout of the package, or the person's npm would hold what is out
 * @throws {Error} `unanswered` on it when the registry or npm failed, or gave no answer in LOOK_LIMIT_MS
 */
async function newerRelease({ dir, name, env = process.env }) {
  // A checkout is ahead of every release, whatever version the manifest names
  if (isLocalCheckout(resolvePackageRealDir(name, dir))) return null;

  const signal = AbortSignal.timeout(LOOK_LIMIT_MS);
  const { rows: [row] } = await buildUpdateReport({ dir, only: [name], env, signal });
  if (!row) return null;
  const noAnswer = (why) => Object.assign(new Error(`no answer about ${name}: ${why}`), { unanswered: true });
  if (row.error) throw noAnswer(row.error);

  const installed = row.installed ?? row.current;
  const pick = (hold) => {
    const { to } = pickTarget(row, { major: true, hold });
    return compareVersions(to, installed) > 0 ? to : null;
  };

  // npm is asked what it holds only when something newer is out: a start of npm costs the most here
  if (pick(null) === null) return null;
  let hold;
  try {
    hold = await readHold({ dir, route: await lookForRoute({ env, signal }), env, signal });
  } catch (error) {
    // A stop is the command's, and an error with neither an exit code nor the limit behind it is a fault here
    if (error.stopped || (error.exitCode === undefined && !signal.aborted)) throw error;
    throw noAnswer(error.message);
  }
  const latest = pick(hold);
  return latest === null ? null : { installed, latest, isBreaking: isBreaking(installed, latest, name) };
}

/**
 * The one line that names a newer omega.
 * @param {{ installed: string, latest: string, isBreaking: boolean }} release - newerRelease's answer
 * @param {string} [aside] - the command's own words on the installed version, after it
 * @returns {string}
 */
function releaseLine({ installed, latest, isBreaking: breaks }, aside = '') {
  return `omega ${latest} is out, and this target has ${installed}${aside}. To move every target: npx omega update${breaks ? ' --major' : ''} at the project's root.`;
}

/**
 * What npm needs to write a dependency back in the shape its manifest held. The family is
 * exact by name, so a range somebody typed by hand heals to the pin.
 * @param {string} name - package name
 * @param {string} spec - the manifest's spec
 * @returns {string} '' for a caret, and for any other shape, which npm's own prefix writes
 */
function saveFlag(name, spec) {
  const value = String(spec || '').trim();
  if (isFamily(name)) return SAVE_EXACT;
  if (value.startsWith('~')) return SAVE_TILDE;
  return cleanSpec(value) && !value.startsWith('^') ? SAVE_EXACT : '';
}

/**
 * Build the install command(s) for a selected update set, started as safe-install.js starts
 * every install: one per dep group (npm relocates a dev dep to dependencies without
 * --save-dev) and per save flag, which npm applies to a whole command.
 * @param {object[]} updates - selectUpdates().updates
 * @param {object} [options]
 * @param {'npu'|'sfw'|'npm'} [options.route] - as installWords takes it
 * @param {object} [options.env] - as installWords takes it
 * @param {boolean} [options.forceFresh] - pass the person's own wait, npm's and npu's, for these installs
 * @returns {Array<{ command: string, group: string }>}
 */
function buildInstallCommands(updates, { route, env, forceFresh } = {}) {
  const bin = installWords({ env, route }).join(' ');
  const fresh = forceFresh ? ' --min-release-age=0' : '';
  const commands = [];

  for (const [group, flag] of [['prod', ''], ['dev', ' --save-dev']]) {
    for (const save of ['', SAVE_TILDE, SAVE_EXACT]) {
      const specs = updates
        .filter((update) => update.group === group && saveFlag(update.name, update.spec) === save)
        .map((update) => `${update.name}@${update.to}`);
      if (specs.length > 0) {
        commands.push({ command: `${bin} ${specs.join(' ')}${flag}${save}${fresh}`, group });
      }
    }
  }

  return commands;
}

/**
 * Render the report as plain padded-table lines (framework wrappers print
 * them through their own logger; no color dependency in the shared core).
 * @param {{ project: string, rows: object[], locals: object[] }} report
 * @param {object} [options]
 * @param {object|null} [options.hold] - the one the report was built with
 * @param {boolean} [options.major] - the run allows breaking jumps
 * @returns {string[]}
 */
function formatReport(report, options = {}) {
  const { major, hold } = options;
  const lines = [];

  if (report.rows.length === 0) {
    lines.push('All registry dependencies are up to date.');
  } else {
    const header = ['Package', 'Group', 'Current', 'Installed', 'Wanted', 'Latest', 'Bump', 'Released', 'Status'];
    // The run's own pick, so a dry run names what an install takes: a release npm refuses is
    // held whether it is `latest` or the newest this run may take
    const statusOf = (row) => {
      if (row.error) return `lookup failed: ${row.error}`;
      const { to, held } = pickTarget(row, { major, hold });
      if (!row.quarantined && !held) return '';
      return to ? `QUARANTINED, takes ${to}` : 'QUARANTINED';
    };
    const body = report.rows.map((row) => {
      const released = row.publishedAt
        ? `${dayOf(row.publishedAt)} (${row.ageDays}d)`
        : '-';
      return [
        row.name, row.group, row.current || '-', row.installed || '-',
        row.wanted || '-', row.latest || '-', row.bump || '-', released, statusOf(row),
      ];
    });

    const widths = header.map((cell, index) => Math.max(cell.length, ...body.map((cells) => String(cells[index]).length)));
    const render = (cells) => cells.map((cell, index) => String(cell).padEnd(widths[index])).join('  ').trimEnd();
    lines.push(render(header));
    lines.push(widths.map((width) => '-'.repeat(width)).join('  '));
    for (const cells of body) lines.push(render(cells));

    if (body.some((cells) => cells.at(-1).startsWith('QUARANTINED'))) {
      lines.push(`QUARANTINED = your npm takes no release published after ${dayOf(hold.before)} (its before or min-release-age setting; --force-fresh passes it)`);
    }
    if (report.rows.some((row) => row.bump === 'major')) {
      lines.push('major = breaking (a 0.x minor counts): never auto-applied (explicit --major opt-in)');
    }
  }

  for (const local of report.locals) {
    lines.push(`skipped ${local.name} (${local.spec}) — local spec, no registry story`);
  }

  return lines;
}

/**
 * The flags `omega update` takes, for a command to spread into its `runUpdate` call.
 * @param {object} options - The parsed command line.
 * @returns {{ dryRun: *, major: *, forceFresh: * }} Each as typed, undefined when it was not.
 */
function updateFlags({ dryRun, major, forceFresh }) {
  return { dryRun, major, forceFresh };
}

/**
 * The one verb body every wrapper calls: ask npm what it holds, report, then install.
 * @param {object} [options] - buildUpdateReport's own (`dir` defaults to the cwd, and npm runs in `env`
 *   too), `logger` (log/warn, default console), `route` (installRoute's answer, looked up when left out),
 *   `hold` (readHold's, the same) and the test seam `execFn`, which runs each install
 * @param {boolean} [options.dryRun] - report, name what a real run would install, and install nothing
 * @param {boolean} [options.major] - allow breaking jumps
 * @param {boolean} [options.forceFresh] - pass the person's own wait: ask nothing and hold nothing
 * @returns {Promise<{ report: object, selection: object|null, commands: object[] }>}
 */
async function runUpdate(options = {}) {
  const dir = options.dir || process.cwd();
  const logger = options.logger || console;
  const { env = process.env, route = installRoute({ env }), major, forceFresh } = options;
  const { hold = await readHold({ dir, route, env }) } = forceFresh ? { hold: null } : options;

  const report = await buildUpdateReport({ dir, env, hold, only: options.only, skip: options.skip });
  logger.log(`Dependency report for ${report.project}:`);
  for (const line of formatReport(report, { major, hold })) logger.log(line);

  const selection = selectUpdates(report.rows, { major, hold });

  if (options.dryRun) {
    const releases = selection.updates.map(({ name, to }) => `${name}@${to}`);
    logger.log(releases.length > 0 ? dryRunLine(`install ${releases.join(', ')}`) : NOTHING_DUE);
    // No selection: a caller acts on what an install moved
    return { report, selection: null, commands: [] };
  }

  for (const held of selection.quarantined) {
    const instead = held.instead ? `, installing ${held.instead} instead` : '';
    logger.warn(`held ${held.name}@${held.to}: published ${held.ageDays}d ago, and your npm takes none after ${dayOf(hold.before)}${instead}`);
  }
  for (const held of selection.majorsHeld) {
    logger.warn(`held ${held.name} ${held.from} → ${held.to} — major (breaking); re-run with --major to include`);
  }

  if (selection.updates.length === 0) {
    logger.log(NOTHING_DUE);
    return { report, selection, commands: [] };
  }

  const commands = buildInstallCommands(selection.updates, { route, env, forceFresh });
  const install = options.execFn || runProgram;
  for (const entry of commands) {
    logger.log(`Running: ${entry.command}`);
    await install(entry.command, { cwd: dir, stdio: 'inherit', env });
  }

  logger.log(`Installed ${selection.updates.length} update(s).`);
  return { report, selection, commands };
}

module.exports = {
  parseHold,
  readHold,
  isHeld,
  parseVersion,
  compareVersions,
  isBreaking,
  classifyBump,
  isRegistrySpec,
  cleanSpec,
  resolveWanted,
  pickTarget,
  findInstalledVersion,
  fetchPackument,
  buildUpdateReport,
  selectUpdates,
  newerRelease,
  releaseLine,
  saveFlag,
  buildInstallCommands,
  formatReport,
  updateFlags,
  runUpdate,
};
