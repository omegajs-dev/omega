/**
 * `omega update` core: the ONE dependency-freshness implementation behind every
 * framework's update verb (docs/shared/updates.md). A release younger than --min-age
 * days is QUARANTINED: a brand-new publish may be a compromised one. A breaking release
 * needs the explicit --major opt-in.
 *
 * `file:`/`link:`/git specs have no registry story: skipped with a note, never
 * updated. The registry read is the one npm is set to (npm-registry.js).
 */
const path = require('node:path');
const fs = require('node:fs');
const { execSync } = require('node:child_process');
const { resolvePackageRealDir } = require('./local.js');
const { packageUrl } = require('./npm-registry.js');
const { runProgram } = require('./start-program.js');

const DEFAULT_MIN_AGE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

// The packages the age quarantine never holds: an exact name or a `<scope>/*`.
// The family is the brand's own lockstep framework, and workkit-core is the test
// runner it depends on, made in the same house, so both move the day they ship.
const QUARANTINE_EXEMPT = ['@omega.js/*', 'workkit-core'];

// What makes npm write a spec back in the shape it had; with neither it writes `^<version>`
const SAVE_TILDE = ' --save-prefix="~"';
const SAVE_EXACT = ' --save-exact';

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
 * Whether a package is on the quarantine allowlist (QUARANTINE_EXEMPT).
 * @param {string} name - package name
 * @returns {boolean}
 */
function isQuarantineExempt(name) {
  return QUARANTINE_EXEMPT.some((entry) => (entry.endsWith('/*')
    ? name.startsWith(entry.slice(0, -1))
    : name === entry));
}

/**
 * The one age rule: a release younger than minAge days is held, unless its
 * package is exempt. An unknown age (no publish time) is never held.
 * @param {object} options
 * @param {string} options.name - package name
 * @param {number|null} options.ageDays - the release's age in whole days
 * @param {number} options.minAge - quarantine threshold in days (0 disables)
 * @returns {boolean}
 */
function isHeld({ name, ageDays, minAge }) {
  return minAge > 0 && ageDays !== null && ageDays < minAge && !isQuarantineExempt(name);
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
 * @param {number} [options.minAge] - quarantine threshold in days (0 disables)
 * @returns {{ to: string|null, held: string|null }} the version to install, and the newer one held
 */
function pickTarget(row, { major, minAge = DEFAULT_MIN_AGE_DAYS } = {}) {
  const inRange = row.versions.filter((version) => {
    // 0 for a version nothing can compare, so what is left parses
    if (compareVersions(version, row.current) <= 0) return false;
    if (major) return version === row.latest || (isStable(version) && compareVersions(version, row.latest) < 0);
    return isStable(version) && !isBreaking(row.current, version, row.name);
  }).sort(compareVersions);

  const young = (version) => isHeld({ name: row.name, ageDays: ageInDays(row.time?.[version]), minAge });
  const newest = inRange.at(-1) ?? null;
  if (newest === null || newest === row.installed || !young(newest)) return { to: newest, held: null };

  const onDisk = row.installed ?? row.current;
  return { to: inRange.findLast((version) => compareVersions(version, onDisk) > 0 && !young(version)) ?? null, held: newest };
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
 * @returns {Promise<{ latest: string|null, versions: string[], time: object }>}
 */
async function fetchPackument(name, options) {
  const response = await fetch(packageUrl(name, options), {
    headers: { Accept: 'application/json' },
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
 * @param {number} [options.minAge] - quarantine threshold in days (default 7; 0 disables)
 * @param {object} [options.env] - the environment npm's registry setting is read from (default: process.env)
 * @returns {Promise<{ project: string, rows: object[], locals: object[] }>}
 */
async function buildUpdateReport(options) {
  const { dir, env = process.env } = options;
  const minAge = options.minAge ?? DEFAULT_MIN_AGE_DAYS;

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
      packument = await fetchPackument(name, { env });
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

    // Quarantine display: how fresh is the latest release?
    const publishedAt = packument.time?.[row.latest];
    if (publishedAt) {
      row.publishedAt = new Date(publishedAt);
      row.ageDays = ageInDays(publishedAt);
      row.quarantined = isHeld({ name, ageDays: row.ageDays, minAge }) && installed !== row.latest;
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
 * Pick the updates a run installs (pickTarget), and what it holds: the release too young
 * to take, with the version installed `instead`, and the breaking one that waits for --major.
 * @param {object[]} rows - buildUpdateReport rows
 * @param {object} [options]
 * @param {boolean} [options.major] - allow breaking jumps to latest
 * @param {number} [options.minAge] - quarantine threshold in days (0 disables)
 * @returns {{ updates: object[], quarantined: object[], majorsHeld: object[] }}
 */
function selectUpdates(rows, options = {}) {
  const { major, minAge } = options;

  const updates = [];
  const quarantined = [];
  const majorsHeld = [];

  for (const row of rows) {
    if (row.error || !row.current) continue;

    const { name, group, spec, current: from } = row;
    const { to, held } = pickTarget(row, { major, minAge });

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
 * Whether npu (node-power-user — the Socket-firewalled npm wrapper) exists
 * on this machine.
 * @param {object} [options]
 * @param {function} [options.execFn] - injectable exec
 * @param {object} [options.env] - the environment npu is found on (default: process.env)
 * @returns {boolean}
 */
function detectNpu(options = {}) {
  const { env = process.env } = options;
  const execFn = options.execFn || ((cmd, opts) => execSync(cmd, opts));
  try {
    execFn('npu --version', { stdio: ['ignore', 'pipe', 'ignore'], env });
    return true;
  } catch (e) {
    return false;
  }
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
 * Build the install command(s) for a selected update set, through `npu install` (the
 * Socket firewall) when npu exists: one per dep group (npm relocates a dev dep to
 * dependencies without --save-dev) and per save flag, which npm applies to a whole command.
 * @param {object[]} updates - selectUpdates().updates
 * @param {object} options
 * @param {boolean} options.hasNpu
 * @returns {Array<{ command: string, group: string }>}
 */
function buildInstallCommands(updates, options) {
  const bin = options.hasNpu ? 'npu install' : 'npm install';
  const commands = [];

  for (const [group, flag] of [['prod', ''], ['dev', ' --save-dev']]) {
    for (const save of ['', SAVE_TILDE, SAVE_EXACT]) {
      const specs = updates
        .filter((update) => update.group === group && saveFlag(update.name, update.spec) === save)
        .map((update) => `${update.name}@${update.to}`);
      if (specs.length > 0) {
        commands.push({ command: `${bin} ${specs.join(' ')}${flag}${save}`, group });
      }
    }
  }

  return commands;
}

/**
 * npm's own flags for the age rule, for an install that writes a lock omega ships.
 * `--before` and not `--min-release-age`, which an older npm ignores in silence; npm before
 * 11.17 ignores the exclude list, and fails naming the package and the date.
 * @returns {string}
 */
function releaseAgeFlags() {
  const before = new Date(Date.now() - DEFAULT_MIN_AGE_DAYS * DAY_MS).toISOString();
  return [`--before=${before}`, ...QUARANTINE_EXEMPT.map((entry) => `--min-release-age-exclude=${entry}`)].join(' ');
}

/**
 * Render the report as plain padded-table lines (framework wrappers print
 * them through their own logger; no color dependency in the shared core).
 * @param {{ project: string, rows: object[], locals: object[] }} report
 * @param {object} [options]
 * @param {number} [options.minAge]
 * @param {boolean} [options.major] - the run allows breaking jumps
 * @returns {string[]}
 */
function formatReport(report, options = {}) {
  const { major, minAge = DEFAULT_MIN_AGE_DAYS } = options;
  const lines = [];

  if (report.rows.length === 0) {
    lines.push('All registry dependencies are up to date.');
  } else {
    const header = ['Package', 'Group', 'Current', 'Installed', 'Wanted', 'Latest', 'Bump', 'Released', 'Status'];
    // The run's own pick, so a dry run names what an install takes: a young release is held
    // whether it is `latest` or the newest this run may take
    const statusOf = (row) => {
      if (row.error) return `lookup failed: ${row.error}`;
      const { to, held } = pickTarget(row, { major, minAge });
      if (!row.quarantined && !held) return '';
      return to ? `QUARANTINED, takes ${to}` : 'QUARANTINED';
    };
    const body = report.rows.map((row) => {
      const released = row.publishedAt
        ? `${row.publishedAt.toISOString().split('T')[0]} (${row.ageDays}d)`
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
      lines.push(`QUARANTINED = the newest release this run may take, or latest, is under ${minAge} days old (held from the install; --min-age 0 or --force-fresh overrides; ${QUARANTINE_EXEMPT.join(', ')} exempt)`);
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
 * @returns {{ dryRun: *, major: *, minAge: *, forceFresh: * }} Each as typed, undefined when it was not.
 */
function updateFlags({ dryRun, major, minAge, forceFresh }) {
  return { dryRun, major, minAge, forceFresh };
}

/**
 * The one verb body every wrapper calls: report, then install.
 * @param {object} [options] - buildUpdateReport's own (`dir` defaults to the cwd, and the install runs in
 *   `env` too), `logger` (log/warn, default console), and the seams (tests): `execFn` and `hasNpu`
 * @param {boolean} [options.dryRun] - report only, install nothing
 * @param {boolean} [options.major] - allow breaking jumps
 * @param {boolean} [options.forceFresh] - disable the age quarantine
 * @returns {Promise<{ report: object, selection: object|null, commands: object[] }>}
 */
async function runUpdate(options = {}) {
  const dir = options.dir || process.cwd();
  const logger = options.logger || console;
  const { env = process.env } = options;
  const minAge = options.forceFresh ? 0 : Number(options.minAge ?? DEFAULT_MIN_AGE_DAYS);

  const report = await buildUpdateReport({ dir, env, minAge, only: options.only, skip: options.skip });
  logger.log(`Dependency report for ${report.project}:`);
  for (const line of formatReport(report, { minAge, major: options.major })) logger.log(line);

  if (options.dryRun) {
    if (report.rows.length > 0) {
      logger.log('Dry run (--dry-run): nothing installed; a bare `omega update` installs the non-quarantined, non-breaking set (--major for breaking).');
    }
    return { report, selection: null, commands: [] };
  }

  const selection = selectUpdates(report.rows, { major: options.major, minAge });

  for (const held of selection.quarantined) {
    const instead = held.instead ? `, installing ${held.instead} instead` : '';
    logger.warn(`held ${held.name}@${held.to}: published ${held.ageDays}d ago (< ${minAge}d quarantine)${instead}`);
  }
  for (const held of selection.majorsHeld) {
    logger.warn(`held ${held.name} ${held.from} → ${held.to} — major (breaking); re-run with --major to include`);
  }

  if (selection.updates.length === 0) {
    logger.log('Nothing to install.');
    return { report, selection, commands: [] };
  }

  const hasNpu = options.hasNpu ?? detectNpu({ execFn: options.execFn, env });
  if (!hasNpu) {
    logger.warn('npu (node-power-user) is NOT on this machine — installing via plain `npm install`, WITHOUT the Socket supply-chain firewall.');
  }

  const commands = buildInstallCommands(selection.updates, { hasNpu });
  const install = options.execFn || runProgram;
  for (const entry of commands) {
    logger.log(`Running: ${entry.command}`);
    await install(entry.command, { cwd: dir, stdio: 'inherit', env });
  }

  logger.log(`Installed ${selection.updates.length} update(s).`);
  return { report, selection, commands };
}

module.exports = {
  DEFAULT_MIN_AGE_DAYS,
  QUARANTINE_EXEMPT,
  isQuarantineExempt,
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
  detectNpu,
  buildInstallCommands,
  releaseAgeFlags,
  formatReport,
  updateFlags,
  runUpdate,
};
