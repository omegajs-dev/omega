/**
 * The manage orchestrator: load the brand, then walk SERVICE_ORDER running each
 * service's operations idempotently. A provisioned fact lands in
 * config/omega.json5 (a secret in .env) as it is resolved, and transient output
 * in .omega/runs/{timestamp}.json.
 *
 * One walk, one brand: a company is a LAYER a brand inherits, never a second
 * kind of root.
 */

const chalk = require('chalk').default;
const { loadEnvRoots, resolveCompany, targetEntries } = require('@omega.js/config');
const { missingMachineTools, machineToolLine } = require('@omega.js/devkit/machine-tools');
const { unknownLane } = require('@omega.js/devkit/test/unknown-lane');

const { SERVICE_ORDER, BOOT_SERVICES, OPERATIONS } = require('./config.js');
const { resolveBrandRoot, loadBrand } = require('./lib/brand.js');
const { writeRunOutput } = require('./lib/run-output.js');
const { formatDuration } = require('./lib/duration.js');
const { runPreflight, assertFamilyVersions } = require('./lib/preflight.js');
const ensureTargetsRename = require('./services/migrations/ensure/targets-rename.js');
const { CONSENT_REQUIRED } = require('./lib/google-auth.js');
const { RunSummary } = require('./lib/run-summary.js');

// Timestamp for this process run — used in .omega/runs/{RUN_TIMESTAMP}.json
const RUN_TIMESTAMP = new Date().toISOString().replace(/[:.]/g, '-');

/**
 * Run a single service for the brand.
 *
 * @param {string} serviceName - Service to run
 * @param {Object} brand - Loaded brand (from loadBrand)
 * @param {Object} options - Run options
 * @returns {Object} - { status, error?, state?, output? }
 */
async function runService(serviceName, brand, options = {}) {
  const operations = OPERATIONS[serviceName] || [];

  // A service REGISTERED with nothing to do says so
  // ([#891](https://github.com/Omega-JS-Stack/omega/issues/891)): disperse is
  // held open for the next thing that cannot ride the config hierarchy, and a
  // silent pass reads like a service that ran and found nothing.
  if (operations.length === 0) {
    console.log(`  ${chalk.dim('⊘ no operations')}`);
    return { status: 'skipped', reason: 'no operations' };
  }

  try {
    const serviceModule = require(`./services/${serviceName}/index.js`);

    if (!serviceModule.run) {
      console.log(`  Service ${serviceName} has no run() export`);
      return { status: 'skipped', reason: 'no run export' };
    }

    // No cross-run seed: a service reads what it needs from brandConfig (the
    // one home for provisioned facts) or re-derives it from the platform, and
    // a setup() may still seed serviceData for its own operations (#434)
    return await serviceModule.run({
      brandId: brand.id,
      brandRoot: brand.root,
      // Company workspace root when the brand carries a valid company marker
      // — company-shared resources (Apple signing material) live there
      companyRoot: brand.companyRoot || null,
      // The company config layer (already merged into brandConfig) for
      // provenance checks — null for standalone brands
      companyConfig: brand.companyConfig || null,
      brandConfig: brand.config,
      brand,
      targets: brand.targets,
      operations,
      options,
    });
  } catch (error) {
    // A stop is the walk's end, never this service's failure
    if (error?.stopped) throw error;

    // A consent gate thrown at setup time is a pending HUMAN step, not a
    // failure (#228) — warned keeps the walk going and lands the item in the
    // summary's ⚑ list instead of stopping the cycle (and any dev boot on it)
    if (error?.code === CONSENT_REQUIRED) {
      console.log(`  ${chalk.yellow('⚑')} ${serviceName}: ${error.message}`);
      return {
        status: 'warned',
        warned: [{ operation: 'auth', reason: 'needs an interactive run' }],
        output: { auth: { needsInteractive: error.message } },
      };
    }

    console.error(`  Error in ${serviceName}: ${error.message}`);
    return { status: 'error', error: error.message };
  }
}

/**
 * Run all services (in order) against the brand monorepo containing startDir.
 * @param {string} startDir - Any directory inside the brand monorepo
 * @param {Object} options - { service?, lane? ('boot' = the local slice a dev boot needs),
 *   continueOnError?, dryRun?, verbose?, strict? (a preflight failure fails hard),
 *   migration? (true = all, string = one), execute? (without it the migrations only audit),
 *   limit?, ids? (migrations), resetAssets? (true = both kinds, or 'logos'/'templates'),
 *   force? (rebuild every target, ignoring the update cache), execFn? (the machine-tool
 *   probe; tests inject it), env? (what the run reads its secrets from and lands a minted
 *   one in, each service at `context.options.env`; default process.env) }
 * @returns {{ hasErrors: boolean, results: Object, brand: Object }}
 */
async function runManage(startDir, options = {}) {
  const { env = process.env } = options;
  const brandRoot = resolveBrandRoot(startDir);

  if (!brandRoot) {
    throw new Error(
      `No brand monorepo found at or above ${startDir} — `
      + `expected a config/omega.json5 at the brand root (see docs/shared/config.md).`,
    );
  }

  // The apps/ → targets/ rename runs ALONE, ahead of the brand load: discovery
  // fails loud on the old shape, so a walk could never reach the migration that
  // fixes it. It is registered like every other one too, so a bare `--migration`
  // re-checks it on a converged brand.
  if (options.migration === ensureTargetsRename.MIGRATION_NAME) {
    console.log('');
    console.log(chalk.bold.cyan(`🚀 Omega Manager ${chalk.dim(`— migration: ${ensureTargetsRename.MIGRATION_NAME}`)}`));
    console.log(`  ${chalk.dim('Root:')}     ${brandRoot}`);

    const result = await ensureTargetsRename({ brandRoot, options });

    return { hasErrors: false, results: { migrations: result }, brand: null };
  }

  // A brand naming `company: { id }` inherits that company's `company/` tree: its
  // config sits between the manager DEFAULTS and the brand file, and its .env
  // under the brand .env
  const company = resolveCompany(brandRoot, undefined, { env });

  // Secrets chain: shell env > brand .env > company .env, strongest first.
  // `production` is PINNED, never the shell's answer: manage reconciles REAL
  // infrastructure, and a key that lives only in an overlay must be visible here
  // or the mint lane would re-mint it.
  loadEnvRoots([
    brandRoot,
    company.dir,
  ], { environment: 'production', env });

  // The company layer itself is folded by @omega.js/config off the same
  // `company: { id }` (#83/#677): loadBrand takes no company argument, and what
  // we resolved here is provenance and the .env chain.
  const brand = loadBrand(brandRoot, { env });

  // Company-shared resources (Apple signing material, the shared PSD
  // templates) live in the company TREE, which services resolve via
  // context.companyRoot
  brand.companyRoot = company.dir;

  // The inheritable company layer itself rides along for provenance: its
  // values are already merged into brand.config, but flows that want to say
  // "this came from the company" (e.g. the GA account default) compare
  // against it via context.companyConfig
  brand.companyConfig = company.config;

  console.log('');
  console.log(chalk.bold.cyan('🚀 Omega Manager'));
  console.log('');

  // Skip disabled brands
  if (brand.config.enabled === false) {
    console.log(chalk.dim('━'.repeat(70)));
    console.log(`  ${chalk.bold(brand.config.brand?.name || brand.id)} ${chalk.yellow('DISABLED')}`);
    console.log(chalk.dim('━'.repeat(70)));
    return { hasErrors: false, results: {}, brand, skipped: true };
  }

  // Determine which services to run. --service is the most specific ask and
  // wins outright; a lane narrows the walk to its slice (#228) — 'boot' is the
  // local one `omega dev` runs before its legs, in SERVICE_ORDER order.
  if (options.lane && options.lane !== 'boot') {
    throw new Error(unknownLane(options.lane, ['boot']));
  }

  const servicesToRun = options.service
    ? [options.service]
    : (options.lane === 'boot'
      ? SERVICE_ORDER.filter((serviceName) => BOOT_SERVICES.includes(serviceName))
      : SERVICE_ORDER);

  if (options.service && !SERVICE_ORDER.includes(options.service)) {
    throw new Error(`Unknown service: ${options.service}. Available: ${SERVICE_ORDER.join(', ')}`);
  }

  console.log(chalk.cyan('━'.repeat(70)));
  console.log(`  ${chalk.bold.white(brand.config.brand?.name || brand.id)} ${chalk.cyan(brand.config.brand?.url || '')} ${chalk.dim(`@ ${new Date().toLocaleTimeString()}`)}`);
  console.log(chalk.cyan('━'.repeat(70)));
  console.log(`  ${chalk.dim('Root:')}     ${brand.root}`);
  // ALWAYS one line: membership is a fact of the brand, and "none" is an
  // answer. A named company whose repo is not on this machine says so:
  // inheritance is off for this run, and nothing else changes.
  console.log(`  ${chalk.dim('Company:')}  ${company.id ? `${company.id} (${company.root || 'not on this machine'})` : 'none'}`);
  console.log(`  ${chalk.dim('Enabled:')}  ${brand.enabledTargets.join(', ') || chalk.yellow('none enabled')}`);
  console.log(`  ${chalk.dim('Targets:')}  ${brand.targets.map((entry) => `${entry.name}${entry.target ? chalk.dim(`→${entry.target}`) : chalk.yellow('→?')}`).join(', ') || chalk.yellow('none')}`);
  // A missing machine tool is named here, and the walk goes on. The boot lane
  // leaves it to the dev leg skip, so `omega dev` prints it once. An invalid
  // config is the workspace service's report, so it names no tools.
  if (options.lane !== 'boot' && brand.configErrors.length === 0) {
    for (const miss of missingMachineTools(targetEntries(brand.config), { execFn: options.execFn, env })) {
      console.log(`  ${chalk.yellow('⚠')} ${machineToolLine(miss)}`);
    }
  }
  console.log(`  ${chalk.dim('Services:')} ${options.service || servicesToRun.join(chalk.dim(' → '))}`);

  // Lockstep: a brand mixing @omega.js versions is refused HERE, before any
  // service reconciles on top of two runtimes and two config validators
  assertFamilyVersions({ brandRoot, targets: brand.targets });

  // ONE consolidated fix walkthrough instead of N mid-run skips. A lane narrows
  // the WALK, never the preflight: it is local (zero network), and it is how a
  // boot names what the full setup still owes. Only a walked service's gate is
  // consulted, so an unwalked finding fails nothing.
  const preflight = runPreflight({
    services: options.service ? [options.service] : SERVICE_ORDER,
    brandConfig: brand.config,
    brandRoot,
    company,
    options,
  });

  const summary = new RunSummary();
  const results = {};

  // Run each service in order
  for (const serviceName of servicesToRun) {
    console.log('');
    console.log(`  ${chalk.bold.magenta(`[${serviceName.toUpperCase()}]`)}`);

    // Preflight verdicts: 'skip' steps the service aside with the printed
    // walkthrough (missingEnv rides along for the 🔑 aggregate); 'error' is
    // the --strict hard failure; 'run' (or no gate) proceeds normally
    const gate = preflight.gates[serviceName];
    let result;
    if (gate?.action === 'error') {
      console.log(`  ${chalk.red(`✗ Preflight failed (${gate.reason})`)}`);
      result = {
        status: 'error',
        error: gate.reason,
        ...(gate.missingEnv.length > 0 ? { missingEnv: gate.missingEnv } : {}),
      };
    } else if (gate?.action === 'skip') {
      console.log(`    ${chalk.dim(`⊘ Skipped (${gate.reason})`)}`);
      result = {
        status: 'skipped',
        reason: gate.reason,
        ...(gate.missingEnv.length > 0 ? { missingEnv: gate.missingEnv } : {}),
        // A consent/scope gap is a pending HUMAN step: it rides the ⚑
        // aggregate with its rerun hint (#228), not just the walkthrough
        // scroll-back a dev boot's leg output buries
        ...(gate.needsInteractive ? { output: { preflight: { needsInteractive: gate.needsInteractive } } } : {}),
      };
    } else {
      const startedAt = Date.now();
      result = await runService(serviceName, brand, options);
      // Wall time for the services that actually ran — the gated branches
      // above step aside instantly, so timing them is noise
      result.durationMs = Date.now() - startedAt;
      // Printed only for the services that did work — a service that stepped
      // aside already said so on its own line, and 20 `⏱ 0ms` lines under a
      // mostly-skipping walk is noise (the run record keeps every number)
      if (result.status !== 'skipped') {
        console.log(`    ${chalk.dim(`⏱ ${formatDuration(result.durationMs)}`)}`);
      }
    }
    results[serviceName] = result;

    summary.add(brand.id, brand.config.brand?.name || brand.id, serviceName, result);

    if (result.status === 'error' && !options.continueOnError) {
      console.log(`  ${chalk.red(`Stopping due to error in ${serviceName}`)} ${chalk.dim('(--continue-on-error to keep going)')}`);
      break;
    }
  }

  // Persist run output — this run's transients, for post-mortem debugging
  writeRunOutput(brandRoot, RUN_TIMESTAMP, brand.id, Object.entries(results).map(([service, result]) => ({
    service,
    status: result.status,
    // Absent for services the preflight gated aside — they never ran
    ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
    output: result.output ?? null,
    error: result.error ?? null,
    // Machine-readable WHY for skips — the pipeline command asserts on it
    ...(result.reason ? { reason: result.reason } : {}),
    ...(result.missingEnv ? { missingEnv: result.missingEnv } : {}),
  })));

  summary.printSummary();

  return { hasErrors: summary.hasErrors(), results, brand };
}

module.exports = { runManage, runService, RUN_TIMESTAMP };
