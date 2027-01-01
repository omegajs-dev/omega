/**
 * `omega onboard`: the brand-creation wizard. Flags win, prompts fill the
 * gaps in a TTY, derivation covers the rest, and the scaffold proves the
 * config loads. Where it runs decides the mode:
 *   - inside a brand: resume. Answers come from its config, missing files
 *     fill in, and a target pick adds the targets the brand lacks.
 *   - in a brand-template folder: first run. The template's marked files give
 *     way, then install and the dev stack (`--no-dev` stops first).
 *   - anywhere else: the cwd becomes the brand root.
 * Scaffolding never overwrites a file a person wrote, so a rerun converges.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const chalk = require('chalk').default;

const { input, checkbox, confirm } = require('@omega.js/devkit/prompt');
const { readOrigin } = require('@omega.js/devkit/git-remote');
const { missingMachineTools, machineToolLine } = require('@omega.js/devkit/machine-tools');
const { TARGETS, TARGET_TYPE_ROWS, targetEntries, resolveCompany, deriveBundleIdPrefix, sourceRepo, repoDrift, getAtPath, deepMerge, defaultAddressReason, resolvedBrandHost } = require('@omega.js/config');

const { DEFAULTS } = require('./config.js');
const { resolveBrandRoot, loadBrand, toolTargets } = require('./lib/brand.js');
const { askCompanyId, validateCompanyId } = require('./lib/company-question.js');
const { buildScaffoldPlan, applyScaffoldPlan, printPlanResults, targetSeeds, BUNDLE_ID_PREFIX } = require('./lib/scaffold.js');
const { isTemplateCopy } = require('./lib/template-marker.js');
const { askOwner } = require('./lib/github-owners.js');
const { writeBrandConfig, configHome } = require('./lib/config-write.js');
const { isOpen } = require('./lib/config-flow.js');
const { startProgram } = require('@omega.js/devkit/start-program');
const { kebabTitle } = require('@omega.js/client/modules/text-case.js');
const { stopError } = require('@omega.js/devkit/stop-signals');
const { npmInstall } = require('./lib/npm-install.js');
const { ONBOARD_TARGETS, NO_TARGETS, NO_TARGETS_LINE } = require('./lib/default-targets.js');
const { canPrompt } = require('./lib/run-gates.js');
const { machinePluginState, ensureMachinePlugin } = require('./lib/claude-machine.js');
const { PLUGIN_ID } = require('./lib/claude-settings.js');

// New-brand ids are a conservative subset of the schema's brand.id pattern —
// always dir-, repo-, and URL-scheme-safe.
const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const ID_HINT = 'lowercase letters, numbers, dashes; starts with a letter';

// The one rule an account email meets, asked or passed as --admins
const isAdminEmail = (value) => value.trim().includes('@');

/**
 * The bundle-id prefix a brand derives: reverse-DNS of its COMPANY's domain when
 * it names one, else its own. The fresh wizard and a rerun both read it, and the
 * config gets it only for targets that sign apps, where nothing names one. An app
 * id is for good, so a company that is not on this machine derives none: its file,
 * unread here, may name another.
 *
 * @param {{ id: string|null, root: string|null, url: string|null }} company - The resolveCompany() answer
 * @param {string} url - The brand's own url
 * @returns {string|null} The prefix, or null for none
 */
function bundleIdPrefixFor(company, url) {
  if (!company.id) return deriveBundleIdPrefix(url);
  return company.root ? deriveBundleIdPrefix(company.url) : null;
}

/**
 * Save the bundle-id prefix a fresh brand's targets need and nobody names: for the whole
 * company it was made from, so its next brand reads it, else in the brand's new file.
 *
 * @param {string} brandRoot - The new brand's root
 * @param {object} answers - The collectAnswers() answer
 * @param {object} options - The run options
 */
function saveBundleIdPrefix(brandRoot, answers, options) {
  const context = { brandRoot, companyRoot: answers.companyRoot, options };
  const { [BUNDLE_ID_PREFIX]: prefix } = targetSeeds(answers, answers.inherited);
  // A dry run made no brand file to plan an edit of
  const unmade = options.dryRun && configHome(context, BUNDLE_ID_PREFIX, prefix).root === brandRoot;

  if (prefix && !unmade) writeBrandConfig(context, { [BUNDLE_ID_PREFIX]: prefix });
}

const removalLine = (name) => `Removing a target is by hand: delete targets/${name} and its entry in config/omega.json5.`;

const mismatchLine = (repo, expected) => `Your repo is named ${repo}. OMEGA expects ${expected}. Rename it: gh repo rename ${expected}`;

/**
 * The wizard picks TYPES; the scaffold writes NAMES. A fresh brand
 * names each target for its own type, so `web` runs the web framework in
 * targets/web, and a rename afterwards is a one-line config edit.
 * @param {string[]} types - Chosen target types.
 * @returns {Array<{ name: string, type: string }>} The target entries.
 */
function targetEntriesFromTypes(types) {
  return types.map((type) => ({ name: type, type }));
}

/**
 * Derive a valid brand id from a directory name ('My Brand 2' → 'my-brand-2');
 * null when nothing valid survives.
 */
function deriveId(dirName) {
  const id = String(dirName)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '');

  return ID_PATTERN.test(id) ? id : null;
}

/**
 * The brand id a repo name implies: the manage step expects the source repo
 * to be `<brand id>-omega`, so the suffix comes off ('acme-omega' → 'acme').
 *
 * @param {string} name - A repo or folder name
 * @returns {string|null} A valid brand id, or null when nothing valid survives
 */
function idFromRepoName(name) {
  return deriveId(String(name).replace(/-omega$/i, ''));
}

/** omega-manager's onboarding default: dashes drop out of the domain. */
function deriveUrl(id) {
  return `https://${id.replace(/-/g, '')}.com`;
}

/** The support address on the brand's own host; '' for a url that holds none, and on a default Pages host, which is no mail domain. */
function deriveEmail(url) {
  const host = resolvedBrandHost({ url });
  return host && !defaultAddressReason(url) ? `support@${host}` : '';
}

/**
 * Normalize a --targets flag value ('web,backend', `none`, or an array) and
 * validate every entry against the canonical target list.
 */
function parseTargetsFlag(value) {
  const targets = Array.isArray(value) ? value : String(value).split(',');
  const cleaned = targets.map((t) => t.trim()).filter(Boolean);

  if (cleaned.length === 1 && cleaned[0] === NO_TARGETS) {
    return [];
  }

  const unknown = cleaned.filter((t) => !TARGETS.includes(t));
  if (unknown.length > 0) {
    throw new Error(`Unknown target(s): ${unknown.join(', ')}. Valid targets: ${TARGETS.join(', ')}, or ${NO_TARGETS}`);
  }
  if (cleaned.length === 0) {
    throw new Error(`--targets needs a list of: ${TARGETS.join(', ')}, or ${NO_TARGETS}`);
  }

  return cleaned;
}

/**
 * The target checkbox: every target type, the given ones checked. An empty
 * pick is a brand with no targets.
 *
 * @param {string[]} checked - The types checked to start with
 * @param {object} options - `env`, the run's environment
 * @returns {Promise<string[]>} The picked types
 */
function pickTargets(checked, { env }) {
  return checkbox({
    env,
    message: 'Targets (key presence in omega.json5 = enabled):',
    choices: TARGET_TYPE_ROWS.map((row) => ({
      name: `${row.id}: targets/${row.id} (${row.reserved ? 'reserved: MAM overhaul pending' : row.framework})`,
      value: row.id,
      checked: checked.includes(row.id),
    })),
  });
}

/**
 * Name each machine tool the picked targets miss, one line each. The pick
 * stands: a target is added whatever this machine has.
 *
 * @param {Array<{ name: string, type: string, projectType?: string }>} targets - The picked targets
 * @param {object} options - The run options: `execFn`, the probe runner (execFileSync by default), and `env`
 */
function warnMissingTools(targets, { execFn, env }) {
  for (const miss of missingMachineTools(targets, { execFn, env })) {
    console.log(`${chalk.yellow('⚠')} ${machineToolLine(miss)}`);
  }
}

/**
 * The admin-account list a fresh brand inherits without writing anything, and
 * who names it: the company's file, else omega's default.
 *
 * @param {object} inherited - What the brand reads before it answers anything
 * @param {object|null} companyConfig - The company's file, null with none
 * @returns {{ list: Array, source: string }}
 */
function inheritedAdmins(inherited, companyConfig) {
  return {
    // `account: false` at the company leaves no list
    list: getAtPath(inherited, 'account.admins') || [],
    source: getAtPath(companyConfig, 'account.admins') === undefined ? 'built-in default' : 'company config',
  };
}

/**
 * The --admins flag ('a@example.com,b@example.com', or an array) as the brand's own
 * account list, each managed as the wizard's defaults manage one.
 *
 * @param {string|string[]} value - The flag value
 * @returns {Array<{ email: string, account: boolean, marketing: boolean }>} The entries
 */
function parseAdminsFlag(value) {
  const emails = (Array.isArray(value) ? value : String(value).split(',')).map((email) => String(email).trim()).filter(Boolean);
  const invalid = emails.filter((email) => !isAdminEmail(email));
  if (emails.length === 0 || invalid.length > 0) {
    throw new Error(`Invalid --admins${invalid.length > 0 ? ` (${invalid.join(', ')})` : ''}: pass account emails, comma-separated (--admins=a@example.com,b@example.com)`);
  }

  return emails.map((email) => ({ email, account: true, marketing: true }));
}

/**
 * The accounts step: the --admins flag, else show the list the brand
 * inherits and let the owner keep it (nothing written: the source layer
 * keeps owning it) or define the brand's own, which lands as account.admins
 * in its omega.json5. The first ask offers `support@{domain}` only when the
 * brand url derives a support email at all (never on a default Pages host).
 *
 * @returns {Array|null} Customized entries, or null to inherit
 */
async function collectAccountAdmins(inherited, interactive, url, { admins, env }) {
  if (admins != null) {
    return parseAdminsFlag(admins);
  }
  if (!interactive) {
    return null;
  }

  console.log('');
  console.log(`  Managed accounts the brand inherits ${chalk.dim(`(${inherited.source})`)}:`);
  for (const entry of inherited.list) {
    const flags = [entry.account && 'account', entry.marketing && 'marketing'].filter(Boolean).join(' + ');
    console.log(`    ${chalk.dim('•')} ${chalk.cyan(entry.email)} ${chalk.dim(`(${flags || 'nothing managed'})`)}`);
  }

  const keep = await confirm({
    message: 'Keep this account list? (customizing writes account.admins into the brand config)',
    default: true,
    env,
  });
  if (keep) {
    return null;
  }

  const entries = [];
  do {
    const email = (await input({
      message: `Account email (${'{domain}'} = brand domain):`,
      ...(entries.length === 0 && deriveEmail(url) ? { default: 'support@{domain}' } : {}),
      validate: (value) => (isAdminEmail(value) ? true : 'Must be an email address'),
      env,
    })).trim();
    const account = await confirm({ message: 'Manage the Firebase Auth account (create + admin role + top plan)?', default: true, env });
    const marketing = await confirm({ message: 'Sync the contact to marketing providers?', default: true, env });
    entries.push({ email, account, marketing });
  } while (await confirm({ message: 'Add another account?', default: false, env }));

  return entries;
}

/**
 * Collect the wizard answers for a FRESH brand: flags win, prompts fill the
 * gaps interactively, derivation covers the rest. `brandRoot` is where the
 * brand will live, which is what the company answer resolves against, and
 * `origin` is its readOrigin() answer: the id and owner defaults come from it.
 */
async function collectAnswers(options, interactive, brandRoot, origin) {
  const { env } = options;
  const defaultId = idFromRepoName(origin.repo || path.basename(brandRoot));

  // id — the only field with no universal derivation
  let id = options.id ?? null;
  if (id != null && !ID_PATTERN.test(String(id))) {
    throw new Error(`Invalid brand id ${JSON.stringify(String(id))}: ${ID_HINT}`);
  }
  if (!id) {
    if (interactive) {
      id = await input({
        message: 'Brand ID:',
        ...(defaultId ? { default: defaultId } : {}),
        validate: (value) => (ID_PATTERN.test(value.trim()) ? true : `Must be ${ID_HINT}`),
        env,
      });
      id = id.trim();
    } else if (defaultId) {
      id = defaultId;
    } else {
      throw new Error('Brand id required: pass --id=<id> (or run in an interactive terminal)');
    }
  }
  // The origin judged against the source repo this id derives under its owner
  const derived = origin.slug ? { brand: { id }, repo: { owner: origin.owner } } : null;
  if (derived && repoDrift(origin.slug, derived)) {
    console.log(`${chalk.yellow('⚠')} ${mismatchLine(origin.repo, sourceRepo(derived).name)}`);
  }

  // name / url — derivable from the id
  let name = options.name ?? null;
  if (!name) {
    name = interactive
      ? (await input({
        message: 'Brand name:',
        default: kebabTitle(id),
        validate: (value) => (value.trim().length > 0 ? true : 'Required'),
        env,
      })).trim()
      : kebabTitle(id);
  }

  let url = options.url ?? null;
  if (url != null && !/^https?:\/\//.test(String(url))) {
    throw new Error(`Invalid brand url ${JSON.stringify(String(url))}: must start with http(s)://`);
  }
  if (!url) {
    url = interactive
      ? (await input({
        message: 'Brand URL:',
        default: deriveUrl(id),
        validate: (value) => (/^https?:\/\//.test(value.trim()) ? true : 'Must start with http(s)://'),
        env,
      })).trim()
      : deriveUrl(id);
  }

  // company: the ONE key that joins this brand to its company: the
  // parent's own brand.id, `self` when this brand IS the company, blank for a
  // standalone brand. Everything the company owns (config layer, .env, hooks,
  // signing tree) follows from it; nothing else is asked or written.
  let companyId = null;
  if (options.company != null) {
    const verdict = validateCompanyId(options.company);
    if (verdict !== true) {
      throw new Error(`Invalid --company ${JSON.stringify(String(options.company))}: ${verdict}`);
    }
    companyId = String(options.company).trim();
  } else if (interactive) {
    companyId = await askCompanyId({ env });
  }

  // The resolved company: its own facts come from the PARENT's config through
  // the one resolver, so the wizard restates nothing the parent owns.
  const company = resolveCompany(brandRoot, {
    brand: { name, url },
    ...(companyId ? { company: { id: companyId } } : {}),
  }, { env });
  // What the brand reads before it answers anything, by the loader's own merge: a key
  // answered here is neither asked nor written
  const inherited = deepMerge(DEFAULTS, company.config);

  // description / tagline — optional; empty answers stay out of the config
  let description = options.description ?? null;
  if (description == null && interactive) {
    description = (await input({ message: 'Brand description (optional):', env })).trim();
  }

  let tagline = options.tagline ?? null;
  if (tagline == null && interactive) {
    tagline = (await input({ message: 'Brand tagline (optional, ~3 words):', env })).trim();
  }

  // targets: the flag, else the checkbox in a TTY, else the default
  let targetTypes = options.targets != null ? parseTargetsFlag(options.targets) : null;
  if (!targetTypes) {
    targetTypes = interactive ? await pickTargets(ONBOARD_TARGETS, { env }) : ONBOARD_TARGETS;
  }
  warnMissingTools(targetEntriesFromTypes(targetTypes), options);

  const owner = await resolveOwner(options, interactive, id, origin, getAtPath(inherited, 'repo.owner'));

  // accounts: inherit by default (null writes nothing); customizing lands
  // the brand's own account.admins
  const accountAdmins = await collectAccountAdmins(inheritedAdmins(inherited, company.config), interactive, url, options);

  return {
    id,
    name,
    url,
    company: companyId ? { id: companyId } : null,
    companyRoot: company.dir,
    description: description || null,
    tagline: tagline || null,
    email: isOpen(inherited, 'brand.contact.email') ? deriveEmail(url) : null,
    targets: targetEntriesFromTypes(targetTypes),
    repo: owner ? { owner } : null,
    accountAdmins,
    bundleIdPrefix: bundleIdPrefixFor(company, url),
    inherited,
  };
}

/**
 * The GitHub owner of the brand's repos: the --owner flag, else the company's (unless
 * the folder came from another owner's repo), else the question in a TTY (the origin's
 * owner as its default), else the origin's owner.
 *
 * @returns {Promise<string|null>} The owner, or null to write no `repo` block
 */
async function resolveOwner(options, interactive, brandId, origin, companyOwner) {
  if (options.owner != null) {
    if (typeof options.owner !== 'string' || !options.owner.trim()) {
      throw new Error('Invalid --owner: pass the GitHub owner (--owner=acme)');
    }
    return options.owner.trim();
  }
  // GitHub logins compare case-insensitively
  if (companyOwner && (!origin.owner || origin.owner.toLowerCase() === companyOwner.toLowerCase())) {
    console.log(`${chalk.dim('•')} GitHub owner: ${chalk.cyan(companyOwner)} ${chalk.dim('(the company\'s)')}`);
    return null;
  }
  if (!interactive) {
    return origin.owner || null;
  }
  return askOwner({ brandId, defaultOwner: origin.owner || null, execFn: options.execFn, env: options.env });
}

/**
 * Answers for an EXISTING brand (resume): no wizard — the brand's own config
 * is the source, and the scaffold only fills missing files around it.
 *
 * @param {object} brand - The loadBrand() answer
 * @returns {Object} The answers the scaffold plan takes
 */
function answersFromBrand(brand) {
  if (brand.configError) {
    throw new Error(`This brand's config/omega.json5 does not load: ${brand.configError}`);
  }

  const id = brand.id;
  const url = brand.config.brand?.url || deriveUrl(id);

  return {
    id,
    name: brand.config.brand?.name || kebabTitle(id),
    // The brand's own answer: the loader FILLS `company` on every config, so
    // only an authored id means anything here
    company: brand.config.company?.id ? { id: brand.config.company.id } : null,
    url,
    description: brand.config.brand?.description || null,
    tagline: brand.config.brand?.tagline || null,
    email: brand.config.brand?.contact?.email || deriveEmail(url),
    // The brand's own declarations, name AND type: a target named `admin`
    // scaffolds targets/admin around whichever framework it declares.
    // A brand with none keeps none: a rerun never writes default targets.
    targets: targetEntries(brand.config),
  };
}

/**
 * Ensure the born brand is a git repository: init, stage and first commit, or a
 * clean skip inside an existing work tree. Run it only once the scaffolded
 * .gitignore is on disk, so the first commit never captures .env or .omega.
 *
 * @param {string} brandRoot - The brand root directory
 * @param {string} brandName - Display name for the first-commit message
 * @param {object} options - `env`, the environment git runs in and is found on
 * @returns {{ initialized: boolean, committed?: boolean, reason?: string }}
 */
function ensureGitRepo(brandRoot, brandName, { env }) {
  const git = (args) => spawnSync('git', args, { cwd: brandRoot, stdio: 'ignore', env });

  if (git(['rev-parse', '--is-inside-work-tree']).status === 0) {
    return { initialized: false, reason: 'existing repository' };
  }
  if (git(['init']).status !== 0) {
    return { initialized: false, reason: 'git init failed (is git installed?)' };
  }
  git(['add', '-A']);

  // Commit with the owner's identity; machines without one get a neutral
  // fallback so the first commit never blocks onboarding
  const hasIdentity = git(['config', 'user.email']).status === 0;
  const identity = hasIdentity ? [] : ['-c', 'user.name=OMEGA Onboard', '-c', 'user.email=onboard@localhost'];
  const commit = git([...identity, 'commit', '-m', `Initial commit: ${brandName} born via omega onboard`]);

  return { initialized: true, committed: commit.status === 0 };
}

/**
 * Run one manager verb in the brand exactly as a user would: a real child
 * process, waited on.
 *
 * @param {string} brandRoot - Where the verb runs
 * @param {string} verb - The verb (`manage`, `dev`)
 * @param {object} options - `env`, the environment it runs in
 * @returns {Promise<number>} The child's exit code
 * @throws {Error} stopError's, for a verb a stop ended: the onboarding ends with it
 */
async function spawnVerb(brandRoot, verb, { env }) {
  // cli-run.js runs as main: starting it directly bypasses the bin's
  // dispatcher, so this child runs THIS manager and never re-dispatches on
  // the child's cwd. The verb is explicit: a bare run prints help.
  const entry = path.join(__dirname, 'cli-run.js');
  const { code, stopped } = await startProgram(process.execPath, [entry, verb], { cwd: brandRoot, stdio: 'inherit', env }).closed;
  if (stopped !== null) throw stopError(stopped);
  return code;
}

/** Run manage in the new brand. */
function spawnManage(brandRoot, { env }) {
  return spawnVerb(brandRoot, 'manage', { env });
}

/**
 * Boot the new brand's dev stack (`omega dev`) and wait on it: the first
 * run's handover, so the person ends on a running site.
 *
 * @param {string} brandRoot - The brand root
 * @param {object} [options] - `env`, the environment it runs in (default: process.env)
 * @returns {Promise<number>} The dev stack's exit code
 */
function spawnDev(brandRoot, { env } = {}) {
  return spawnVerb(brandRoot, 'dev', { env });
}

/**
 * Install the brand's dependencies at its root; every target's framework
 * arrives through the workspaces.
 *
 * @param {string} brandRoot - The brand root
 * @param {object} options - `env`, the environment npm runs in and is found on
 * @returns {Promise<boolean>} Whether the install succeeded
 */
async function installDeps(brandRoot, { env }) {
  console.log('');
  console.log(`${chalk.dim('→')} Installing dependencies`);
  const result = await npmInstall(brandRoot, undefined, { env });
  if (!result.success) {
    console.log(`${chalk.red('✗')} The install failed ${chalk.dim(`(${result.error}); fix it, then run npm install and npm start`)}`);
  }
  return result.success;
}

/**
 * A rerun's target pick: the --targets flag, else the checkbox in a TTY with
 * the brand's targets checked. A type the brand lacks gets its config entry
 * (nothing else in the file changes); a type left out removes nothing.
 *
 * @returns {Promise<Array<{ name: string, type: string }>>} The added entries
 */
async function addTargets(brandRoot, answers, options, interactive) {
  const current = answers.targets.map((entry) => entry.type);
  let picked = current;
  if (options.targets != null) {
    picked = parseTargetsFlag(options.targets);
  } else if (interactive) {
    picked = await pickTargets(current, { env: options.env });
  }

  // Only the types a pick can name: a custom target is never "unchecked"
  for (const entry of answers.targets.filter((item) => TARGETS.includes(item.type) && !picked.includes(item.type))) {
    console.log(`${chalk.yellow('⚠')} ${removalLine(entry.name)}`);
  }

  const added = targetEntriesFromTypes(picked.filter((type) => !current.includes(type)));
  const taken = added.find((entry) => answers.targets.some((item) => item.name === entry.name));
  if (taken) {
    throw new Error(`targets.${taken.name} is already another type's name: add the ${taken.type} target to config/omega.json5 by hand under a free name`);
  }
  if (added.length > 0) {
    // Each new target also gets the keys a fresh brand would get for it,
    // where the brand (company layer included) has none yet
    const { config } = loadBrand(brandRoot, { env: options.env, record: !options.dryRun });
    const company = resolveCompany(brandRoot, undefined, { env: options.env });
    writeBrandConfig({ brandRoot, companyRoot: company.dir, options }, {
      ...Object.fromEntries(added.map((entry) => [`targets.${entry.name}`, { type: entry.type }])),
      ...targetSeeds({ ...answers, targets: added, bundleIdPrefix: bundleIdPrefixFor(company, answers.url) }, config),
    });
  }
  warnMissingTools(toolTargets(brandRoot, [...answers.targets, ...added], { env: options.env }), options);

  return added;
}

/**
 * Offer the published omega Claude plugin for the whole machine when Claude
 * Code is here without it. Only in a terminal; declining changes nothing, and
 * a failing `claude` is the machine's problem, never the onboarding's.
 *
 * @param {boolean} interactive - A terminal can answer
 * @param {object} options - The run options: `execFn`, the runner (execFileSync by default), and `env`
 * @returns {Promise<'installed'|'declined'|null>} - null when nothing was asked
 */
async function offerClaudePlugin(interactive, { execFn, env }) {
  if (!interactive) {
    return null;
  }

  try {
    const state = machinePluginState({ execFn, env });
    if (!state.claude || state.version) {
      return null;
    }
    console.log('');
    if (!await confirm({ message: `Install the omega Claude plugin for this machine (${PLUGIN_ID})?`, default: true, env })) {
      return 'declined';
    }
    ensureMachinePlugin({ execFn, env, machine: state });
    console.log(`${chalk.green('✓')} Claude plugin installed ${chalk.dim(`(${PLUGIN_ID}, every Claude Code session on this machine)`)}`);
    return 'installed';
  } catch (error) {
    console.log(`${chalk.yellow('⚠')} Claude plugin not installed ${chalk.dim(`(${error.message.split('\n')[0]})`)}`);
    return null;
  }
}

function printNextSteps(answers) {
  console.log('');
  console.log(chalk.bold('Next steps'));

  const steps = [
    `${chalk.cyan('npm install')}: every target gets its framework`,
    answers.targets.length > 0 ? `${chalk.cyan('npm start')}: boot the local stack` : NO_TARGETS_LINE,
    'Fill in .env as the brand adopts external services (the stub lists every key)',
    `${chalk.cyan('npm run manage')}: reconcile everything; rerun any time`,
  ];
  steps.forEach((step, index) => console.log(`  ${index + 1}. ${step}`));
}

/**
 * Main onboard runner.
 *
 * @param {string} cwd - Where the command ran
 * @param {Object} options - { id, name, url, description, tagline, targets, owner, company, admins, dryRun, manage, dev, env (what every step reads and every program runs in; default process.env), execFn (the `gh`, `claude` and machine-tool runner, `(file, args, options) => stdout`; tests inject it) }
 * @returns {Object} - { brandRoot, mode, firstRun, created, kept, replaced, planned, valid, added, installed, manageExitCode, devExitCode }
 */
async function runOnboard(cwd, options = {}) {
  console.log(chalk.bold.cyan('OMEGA Manager: Onboarding'));
  console.log('');

  const { env } = options;
  const interactive = canPrompt(options);
  const existing = resolveBrandRoot(cwd);
  const firstRun = isTemplateCopy(cwd);

  // Resolve the brand root + answers per context
  let brandRoot;
  let answers;
  let mode;
  let added = [];

  if (existing) {
    brandRoot = existing;
    console.log(`${chalk.dim('→')} Existing brand: ${chalk.cyan(brandRoot)}, filling missing files only`);
    answers = answersFromBrand(loadBrand(brandRoot, { env, record: !options.dryRun }));
    added = await addTargets(brandRoot, answers, options, interactive);
    answers.targets.push(...added);
    mode = 'resume';
  } else {
    brandRoot = cwd;
    answers = await collectAnswers(options, interactive, brandRoot, readOrigin({ dir: brandRoot, env }));
    mode = 'fresh';
  }

  if (mode === 'fresh') {
    console.log(`${chalk.dim('→')} New brand: ${chalk.cyan(answers.name)} ${chalk.dim(`(${answers.id})`)} → ${chalk.cyan(brandRoot)}`);
  }
  console.log('');

  // Scaffold (fill-missing; dry-run plans only)
  const plan = buildScaffoldPlan(answers);
  const results = applyScaffoldPlan(brandRoot, plan, { dryRun: options.dryRun });
  printPlanResults(results);
  if (mode === 'fresh') saveBundleIdPrefix(brandRoot, answers, options);

  if (options.dryRun) {
    return { brandRoot, mode, firstRun, ...results, valid: true, added, devExitCode: null };
  }

  // Prove the brand actually loads before calling it done
  const brand = loadBrand(brandRoot, { env });
  const valid = !brand.configError && brand.configErrors.length === 0;
  console.log('');
  if (valid) {
    console.log(`${chalk.green('✓')} Config loads and validates ${chalk.dim(`(targets: ${brand.enabledTargets.join(', ') || NO_TARGETS})`)}`);
  } else {
    console.log(`${chalk.red('✗')} Config problem: ${brand.configError || brand.configErrors.join('; ')}`);
  }

  // Git — a born brand is committable from minute one
  const git = ensureGitRepo(brandRoot, answers.name, { env });
  if (git.initialized) {
    console.log(`${chalk.green('✓')} git repository initialized ${chalk.dim(git.committed ? '(first commit made)' : '(commit skipped: set your git identity and commit)')}`);
  } else {
    console.log(`${chalk.dim('•')} git ${chalk.dim(`(${git.reason})`)}`);
  }

  // A first run hands over to the dev stack; every other run prints the way on
  const handover = firstRun && valid && options.dev !== false;
  if (!handover) {
    printNextSteps(answers);
  }

  const claudePlugin = await offerClaudePlugin(interactive, options);

  let installed = null;
  if (handover || (added.length > 0 && options.dev !== false)) {
    installed = await installDeps(brandRoot, { env });
  }

  let devExitCode = null;
  if (handover && installed && answers.targets.length === 0) {
    console.log('');
    console.log(NO_TARGETS_LINE);
  } else if (handover && installed) {
    console.log('');
    console.log(`${chalk.dim('→')} Starting the dev stack ${chalk.dim('(npm start runs it from now on)')}`);
    console.log(chalk.dim('━'.repeat(70)));
    devExitCode = await spawnDev(brandRoot, { env });
  }

  // Manage handoff — never in a dry run, never implicitly without a TTY
  let manageExitCode = null;
  const runNow = options.manage
    ?? (!firstRun && interactive && valid
      ? await confirm({ message: 'Run manage now?', default: true, env })
      : false);

  if (runNow) {
    console.log('');
    console.log(`${chalk.dim('→')} Starting management…`);
    console.log(chalk.dim('━'.repeat(70)));
    manageExitCode = await spawnManage(brandRoot, { env });
  }

  return { brandRoot, mode, firstRun, ...results, valid, git, claudePlugin, added, installed, manageExitCode, devExitCode };
}

module.exports = {
  runOnboard,
  answersFromBrand,
  deriveId,
  deriveUrl,
  deriveEmail,
  idFromRepoName,
  spawnDev,
};
