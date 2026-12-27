/**
 * Preflight, run before any service: the gating env keys @omega.js/config's
 * missingEnvKeys says `manage` asks of each service (names only, never values)
 * and the Google permissions it needs (googleScopes) against the ones Google
 * gave, as saved, printed as ONE fix walkthrough instead of N mid-run skips.
 * Verdicts per failing service (absorb, never crash): `run` when interactive
 * and the run collects the fix itself, `skip` when it needs the operator (the
 * skip carries the missingEnv list the 🔑 summary aggregates), `error` under
 * --strict. The file's OTHER gate is assertFamilyVersions: a mixed
 * @omega.js family is REFUSED, because every service below it would reconcile
 * on top of two copies of the runtime.
 */
const fs = require('node:fs');
const path = require('node:path');
const chalk = require('chalk').default;
const { resolvePackageDir } = require('@omega.js/devkit/local');
const { isInside } = require('@omega.js/devkit/typed-path');

const { serviceAskedKeys, googleScopes, noteMissing, permissionById, permissionLine, targetType } = require('@omega.js/config');
const { REQUIRES, serviceInputs, describeServiceInputs } = require('../config.js');
const { isShared } = require('./answer-home.js');
const { envHome, addByHand } = require('./env-secret.js');
const { canPrompt } = require('./run-gates.js');
const { googleTokenStorePath } = require('./google-auth.js');

// The family's ONE version: the manager's own, read at run time. A
// published brand installs the manager and its frameworks from the same
// release, so the manager's number IS what every target must carry.
const FAMILY_VERSION = require('../../package.json').version;

// The client rides inside every framework (web/backend/desktop/extension all
// depend on it), so a drifted client is the second way one brand ends up
// running two copies of the runtime — checked per target beside the framework.
const CLIENT_PACKAGE = '@omega.js/client';

/** Shorten a Google scope URL to its trailing name for display. */
function shortScope(scope) {
  return scope.split('/').at(-1);
}

/**
 * Read the ONE Google token store's granted-scopes record. Stores from
 * before scope tracking (no `scopes` array) count as granting nothing —
 * the same rule google-auth's getAccessToken applies.
 *
 * @param {object} roots - googleTokenStorePath's: `brandRoot` and `companyRoot`
 * @returns {{ exists: boolean, scopes: string[], accountEmail: string|null, storePath: string }}
 */
function readTokenStore({ brandRoot, companyRoot }) {
  const storePath = googleTokenStorePath({ brandRoot, companyRoot });

  try {
    const stored = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    return {
      exists: true,
      scopes: Array.isArray(stored.scopes) ? stored.scopes : [],
      accountEmail: stored.account_email || null,
      storePath,
    };
  } catch {
    return { exists: false, scopes: [], accountEmail: null, storePath };
  }
}

/**
 * Check one service's declaration against the environment + token store.
 *
 * @param {string} serviceName - Service being checked
 * @param {object} declaration - REQUIRES row ({ why, prompted?, gates? })
 * @param {object} brandConfig - Merged brand config
 * @param {object} tokenStore - readTokenStore() result
 * @param {object} [options] - `env`: the environment checked (default: process.env)
 * @returns {object|null} Finding ({ service, why, missingEnv, missingScopes,
 *   noConsent }) or null when the service's requirements are met (or don't
 *   apply to this brand)
 */
function checkService(serviceName, declaration, brandConfig, tokenStore, { env = process.env } = {}) {
  // `gates: false` inputs are OPTIONAL: the service runs without them, so their
  // absence is not a preflight finding; the operation asks for one in place.
  // describeServiceInputs joins each to its env-schema entry, so the walk
  // prints the label, mint page and hint the interactive gate would show.
  const owed = serviceAskedKeys(brandConfig, serviceName);
  const envEntries = describeServiceInputs(serviceName, serviceInputs(serviceName, declaration), { strict: false })
    .filter((entry) => entry.gates !== false && owed.has(entry.name));

  // No gating key owed = the service does not apply to this brand
  if (envEntries.length === 0) {
    return null;
  }

  const missingEnv = envEntries.filter((entry) => !env[entry.name]);

  const requiredScopes = googleScopes(serviceName);
  let missingScopes = [];
  let noConsent = false;

  if (requiredScopes.length > 0) {
    if (!tokenStore.exists) {
      noConsent = true;
    } else {
      missingScopes = requiredScopes.filter((scope) => !tokenStore.scopes.includes(scope));
    }
  }

  if (missingEnv.length === 0 && missingScopes.length === 0 && !noConsent) {
    return null;
  }

  return {
    service: serviceName,
    why: declaration.why || null,
    missingEnv,
    missingScopes,
    noConsent,
  };
}

/**
 * WHERE a fix line sends a missing key: the file a paste of it is saved in, and for
 * the company's, that a value of the brand's own still wins.
 *
 * @param {object} folders - { brandRoot, companyRoot }
 * @param {string} name - The key
 * @returns {string} The place a fix line names.
 */
function fixPlace(folders, name) {
  const home = envHome(folders, name);
  return `${home.place}${isShared(folders, home) ? '; the brand .env overrides it' : ''}`;
}

/**
 * Build the machine-readable skip/error reason for a finding — always names
 * the exact vars/scopes (never values) so run records and the 🔑 aggregate
 * say precisely what to add where.
 */
function buildReason(finding, folders) {
  const parts = [];

  if (finding.missingEnv.length > 0) {
    parts.push(`missing ${addByHand(folders, finding.missingEnv.map((entry) => entry.name))}, or rerun interactively to paste`);
  }
  parts.push(...consentParts(finding));

  return `preflight: ${parts.join('; ')}`;
}

/** The consent/scope half of a finding's wording — ONE home for both users. */
function consentParts(finding) {
  const parts = [];

  if (finding.noConsent) {
    parts.push('Google consent not granted yet: rerun interactively once to consent');
  }
  if (finding.missingScopes.length > 0) {
    parts.push(`Google token missing scopes ${finding.missingScopes.map(shortScope).join(', ')}: rerun interactively for the one re-consent`);
  }

  return parts;
}

/**
 * The gate's human-pending summary: what the run summary's ⚑ section
 * prints for this skip, so the item is NAMED with a rerun hint instead of
 * counting as an anonymous "skipped". Consent/scope gaps only: a missing
 * secret already rides the 🔑 section, and double-listing is noise.
 *
 * @param {object} finding - A checkService finding.
 * @returns {string|null} The pending line, or null for env-only gaps.
 */
function buildPending(finding) {
  const parts = consentParts(finding);
  return parts.length > 0 ? parts.join('; ') : null;
}

/**
 * The line of each permission Google did not give and the service needs. It is kept for the run's
 * summary when it holds a service of this walk back: an interactive run asks for it instead.
 *
 * @param {object} finding - A checkService finding.
 * @param {{ kept: boolean, env: object }} options - Whether the summary lists it, and the run's environment.
 * @returns {string[]}
 */
function permissionLines(finding, { kept, env }) {
  const word = kept ? noteMissing : permissionLine;

  return finding.missingScopes.map((scope) => word('GOOGLE_SIGN_IN', permissionById('GOOGLE_SIGN_IN', scope), { env }));
}

/**
 * Print the consolidated walkthrough, one block per failing
 * service: what's missing, why the service needs it, the exact fix, then
 * the rerun verb. Env VALUES never appear: names, labels, and mint URLs only.
 */
function printWalkthrough(findings, gates, tokenStore, strict, { folders, walked, env }) {
  console.log('');
  console.log(`  ${chalk.yellow('⚑ Preflight')}: ${findings.length} service${findings.length === 1 ? ' is' : 's are'} missing requirements${strict ? chalk.red(' (--strict: failing hard)') : ''}:`);

  for (const finding of findings) {
    const gate = gates[finding.service];
    const missingBits = [
      ...finding.missingEnv.map((entry) => entry.name),
      ...(finding.noConsent ? ['Google consent'] : []),
      ...finding.missingScopes.map((scope) => `scope:${shortScope(scope)}`),
    ];

    console.log('');
    console.log(`  ${chalk.yellow('✗')} ${chalk.bold(finding.service)}: missing ${chalk.bold(missingBits.join(', '))}`);
    if (finding.why) {
      console.log(`      ${chalk.dim('needed:')} ${finding.why}`);
    }
    for (const line of permissionLines(finding, { kept: gate.action !== 'run' && walked.includes(finding.service), env })) {
      console.log(`      ${line}`);
    }

    for (const entry of finding.missingEnv) {
      console.log(`      ${chalk.dim('fix:')}    add ${chalk.bold(`${entry.name}=<value>`)} to ${fixPlace(folders, entry.name)}${entry.label ? chalk.dim(` (${entry.label})`) : ''}`);
      if (entry.url) {
        console.log(`              ${chalk.dim(`→ mint it at ${entry.url}`)}`);
      }
      if (entry.hint) {
        console.log(`              ${chalk.dim(entry.hint)}`);
      }
    }

    if (finding.noConsent) {
      console.log(`      ${chalk.dim('fix:')}    run interactively once: the Google consent flow opens, and every later run works from the cached grant`);
    } else if (finding.missingScopes.length > 0) {
      console.log(`      ${chalk.dim('acting identity:')} ${tokenStore.accountEmail || 'unknown'} ${chalk.dim(`(token store: ${tokenStore.storePath})`)}`);
      console.log(`      ${chalk.dim('fix:')}    rerun interactively; one re-consent upgrades the cached token with the new scopes`);
      console.log(`              ${chalk.dim('→ or delete the token store to consent as a different account, for every brand that uses that file')}`);
    }

    if (gate.action === 'run') {
      console.log(`      ${chalk.dim('→ this run is interactive: it will ask, then continue')}`);
    } else {
      console.log(`      ${chalk.dim('then:')}   npm run manage -- --service=${finding.service}   ${chalk.dim('(from the brand root)')}`);
    }
  }
}

/**
 * Run the preflight over the services about to run. `gates` holds only the
 * services with findings; everything else runs untouched.
 * @param {object} params
 * @param {string[]} params.services - Services to look at, more than the run walks when a lane narrows it
 * @param {string[]} [params.walked] - Services this manage run will walk (default: all of `services`)
 * @param {object} params.brandConfig - Merged brand config
 * @param {string} params.brandRoot - Brand monorepo root
 * @param {object} [params.company] - The resolved company, whose `.env` the fix line of a key every brand of it shares names
 * @param {object} params.options - Run options ({ strict?, dryRun?, env?, … })
 * @returns {{ findings: object[], gates: Object<string, { action: 'run'|'skip'|'error', reason: string, missingEnv: string[], needsInteractive?: string }> }}
 */
function runPreflight({ services, walked = services, brandConfig, brandRoot, company = null, options = {} }) {
  const interactive = canPrompt(options);
  const strict = Boolean(options.strict);
  const folders = { brandRoot, companyRoot: company?.dir };
  const tokenStore = readTokenStore(folders);

  const findings = [];
  for (const serviceName of services) {
    const declaration = REQUIRES[serviceName];
    if (!declaration) {
      continue;
    }

    const finding = checkService(serviceName, declaration, brandConfig, tokenStore, { env: options.env });
    if (finding) {
      findings.push(finding);
    }
  }

  const gates = {};
  for (const finding of findings) {
    // Scope gaps always self-heal on a TTY (the consent flow); env gaps only
    // when every missing entry rides the setup-contract paste flow
    const selfHealing = finding.missingEnv.every((entry) => entry.prompted === true);
    const action = strict ? 'error' : (interactive && selfHealing ? 'run' : 'skip');

    const pending = buildPending(finding);

    gates[finding.service] = {
      action,
      reason: buildReason(finding, folders),
      missingEnv: finding.missingEnv.map((entry) => entry.name),
      ...(pending ? { needsInteractive: pending } : {}),
    };
  }

  if (findings.length > 0) {
    printWalkthrough(findings, gates, tokenStore, strict, { folders, walked, env: options.env });
  }

  return { findings, gates };
}

// ─── The lockstep boot check ────────────────────────────────────────────────

/**
 * The nearest installed copy of a package from a target dir (devkit's one
 * walk, `resolvePackageDir`). The LINK path, because `isLinkedInstall` asks
 * whether the entry is a symlink; a copy above the brand root is not the
 * brand's install (an in-repo brand sits under the monorepo's own links).
 *
 * @param {string} fromDir - Where to start looking (a target dir).
 * @param {string} brandRoot - Where to stop climbing.
 * @param {string} packageName - Full package name (`@omega.js/web`).
 * @returns {string|null} The installed package dir, or null when nothing is installed.
 */
function findInstalled(fromDir, brandRoot, packageName) {
  const root = path.resolve(brandRoot);
  const installed = resolvePackageDir(packageName, fromDir);
  return installed && installed !== root && isInside(root, installed) ? installed : null;
}

/**
 * Is this install a LINK out of node_modules — the local era's `file:` spec,
 * or an npm workspace link? Its version is the monorepo's by construction, so
 * comparing it to a published number says nothing.
 */
function isLinkedInstall(installedDir) {
  try {
    return fs.lstatSync(installedDir).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The installed version, or the PROBLEM that stopped us reading it. A manifest
 * that exists but cannot be parsed (or carries no version) is never a pass:
 * the whole point of the gate is knowing what is installed, and "unknown"
 * answers that question with silence.
 *
 * @param {string} installedDir - An installed package dir.
 * @returns {{ version: string|null, problem: string|null }}
 */
function readInstalledVersion(installedDir) {
  const manifest = path.join(installedDir, 'package.json');
  let raw;

  try {
    raw = fs.readFileSync(manifest, 'utf8');
  } catch {
    return { version: null, problem: 'cannot be read' };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: null, problem: 'is not valid JSON' };
  }

  if (typeof parsed.version !== 'string' || parsed.version === '') {
    return { version: null, problem: 'declares no version' };
  }

  return { version: parsed.version, problem: null };
}

/** An Error the CLI prints as its message alone: a refusal is not a bug. */
function refusal(message) {
  const error = new Error(message);
  error.refusal = true;
  return error;
}

/** The framework spec a target's own manifest declares, or null. */
function declaredSpec(targetPath, packageName) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(targetPath, 'package.json'), 'utf8'));
    return pkg.dependencies?.[packageName] || pkg.devDependencies?.[packageName] || null;
  } catch {
    return null;
  }
}

/**
 * The lockstep gate: every target's installed framework, and the client under it,
 * must be the manager's own version, since nothing downstream can tell a mixed
 * brand. A linked target is exempt (its version is the monorepo's), and one
 * with nothing installed skips with a line.
 * @param {object} params
 * @param {string} params.brandRoot - Brand monorepo root.
 * @param {Array<{ name, dir, path, target }>} params.targets - Discovered target entries.
 * @param {string} [params.version] - The family version (defaults to the manager's own).
 * @returns {{ checked: object[], mismatched: object[], exempt: object[], skipped: object[], unreadable: object[] }}
 * @throws {Error} ONE `error.refusal` naming every unreadable manifest, else every mismatched target.
 */
function assertFamilyVersions({ brandRoot, targets = [], version = FAMILY_VERSION }) {
  const checked = [];
  const mismatched = [];
  const exempt = [];
  const skipped = [];
  const unreadable = [];

  for (const entry of targets) {
    const framework = targetType(entry.target)?.framework;
    // A custom target maps to no framework, so there is nothing to compare
    if (!framework) continue;

    const spec = declaredSpec(entry.path, framework);
    if (spec && /^(file|link):/.test(spec)) {
      exempt.push({ dir: entry.name, framework, reason: spec });
      continue;
    }

    const installedDir = findInstalled(entry.path, brandRoot, framework);
    if (!installedDir) {
      skipped.push({ dir: entry.name, framework });
      continue;
    }
    if (isLinkedInstall(installedDir)) {
      exempt.push({ dir: entry.name, framework, reason: 'linked install' });
      continue;
    }

    // The client is checked wherever npm placed it: nested under the
    // framework when the ranges stopped overlapping (the second-copy case
    // this check exists for), otherwise the hoisted copy the climb finds.
    const nestedClient = path.join(installedDir, 'node_modules', CLIENT_PACKAGE);
    const clientDir = fs.existsSync(path.join(nestedClient, 'package.json'))
      ? nestedClient
      : findInstalled(entry.path, brandRoot, CLIENT_PACKAGE);

    const reads = [{ name: framework, dir: installedDir, ...readInstalledVersion(installedDir) }];
    if (clientDir && !isLinkedInstall(clientDir)) {
      reads.push({ name: CLIENT_PACKAGE, dir: clientDir, ...readInstalledVersion(clientDir) });
    }

    const broken = reads.filter((read) => read.problem);
    if (broken.length > 0) {
      unreadable.push(...broken.map((read) => ({ dir: entry.name, name: read.name, manifest: path.join(read.dir, 'package.json'), problem: read.problem })));
      continue;
    }

    const packages = reads.map((read) => ({ name: read.name, version: read.version }));
    checked.push({ dir: entry.name, packages });

    const drifted = packages.filter((pkg) => pkg.version !== version);
    if (drifted.length > 0) {
      mismatched.push({ dir: entry.name, packages: drifted });
    }
  }

  for (const entry of skipped) {
    console.log(`  ${chalk.dim(`⊘ ${entry.dir}: ${entry.framework} is not installed yet, skipped (npm install, or \`omega update\`, is the fix)`)}`);
  }

  // An install we cannot READ is checked first: it answers "which version is
  // this" with silence, and a gate that shrugs at silence is not a gate.
  if (unreadable.length > 0) {
    const lines = unreadable.map((entry) => `  ${entry.dir}: ${entry.manifest} ${entry.problem}`);
    throw refusal(
      `an installed @omega.js package cannot be read:\n${lines.join('\n')}\n`
      + '  fix: reinstall the brand (`npm install` at the brand root)',
    );
  }

  if (mismatched.length > 0) {
    const lines = mismatched.map((entry) => `  ${entry.dir}: ${entry.packages.map((pkg) => `${pkg.name} ${pkg.version}`).join(', ')}`);
    throw refusal(
      `the @omega.js family ships ONE version, and this brand is mixed:\n${lines.join('\n')}\n`
      + `  this manager is ${version}\n`
      + '  fix: run `omega update` at the brand root: it moves every target together',
    );
  }

  return { checked, mismatched, exempt, skipped, unreadable };
}

module.exports = { runPreflight, checkService, readTokenStore, assertFamilyVersions };
