/**
 * Service Runner: every service runs its operations through it (ported from
 * omega-manager with the SAME strict contract). Operations are declared in
 * src/operations.js OPERATIONS[serviceName]; handlers live in the service's
 * ensure/, read/, transform/, write/ dirs and run in operation order.
 * @example
 * module.exports.run = createServiceRunner({
 *   serviceDir: __dirname,
 *   enabled: SERVICE_SWITCHES.myService,
 *   setup: (context) => ({ api: new MyAPI(context) }),
 * });
 */

const fs = require('node:fs');
const { join, basename } = require('node:path');
const chalk = require('chalk').default;

const { needsInteractiveSkip } = require('./run-gates.js');
const { CONSENT_REQUIRED } = require('./google-auth.js');

/**
 * Class a caught error (#228): a consent gate is a pending HUMAN step, not a
 * failure — it becomes the warned step-aside the run summary's ⚑ section
 * names, so the walk (and an `omega dev` boot on top of it) continues.
 * Everything else stays loud.
 *
 * @param {Error} error - The caught error.
 * @param {string} operationName - The operation's output key.
 * @returns {object|null} The needsInteractiveSkip return, or null when the
 *   error is a real failure.
 * @throws {Error} A stop, which ends the walk and the command.
 */
function pendingGate(error, operationName) {
  if (error?.stopped) throw error;

  if (error?.code !== CONSENT_REQUIRED) {
    return null;
  }

  console.log(`      ${chalk.yellow('⚑')} Needs an interactive run${chalk.dim(`: ${error.message}`)}`);
  return needsInteractiveSkip(operationName, error.message);
}

/**
 * The skipped service result, with its one dim log line.
 *
 * @param {object} result - `{ reason?, missingEnv? }`.
 * @returns {object} The skipped result.
 */
function skipped(result) {
  console.log(`    ${chalk.dim(`⊘ Skipped (${result.reason || 'setup returned skip'})`)}`);
  return {
    status: 'skipped',
    reason: result.reason,
    // Machine-readable missing-secret list (cp114): the run summary
    // aggregates these into the 🔑 section
    ...(result.missingEnv ? { missingEnv: result.missingEnv } : {}),
  };
}

/**
 * Load an operation handler from a service directory.
 *
 * Missing handler file → null (the runner logs and continues). A handler file
 * that EXISTS but fails to require throws loudly — omega-manager's message
 * sniffing silently swallowed broken handlers; existence-check-first doesn't.
 *
 * @param {string} serviceDir - Absolute path to service directory
 * @param {string} operationName - Name of the operation (e.g., 'targets')
 * @param {string} type - Handler type ('ensure', 'read', 'transform', 'write')
 * @returns {Function|null} - Handler function or null if not found
 */
function getOperationHandler(serviceDir, operationName, type) {
  const modulePath = join(serviceDir, type, `${operationName}.js`);

  if (!fs.existsSync(modulePath)) {
    return null;
  }

  const module = require(modulePath);
  return module.default || module || null;
}

/**
 * Split a handler return into the within-run carry vs transient output.
 *
 * STRICT contract — handler returns MUST be one of:
 *   - undefined / null                              → no-op
 *   - { state: {...} }                              → carry only (this run's serviceData, never a file)
 *   - { output: {...} }                             → transient only (lands in .omega/runs/{ts}.json)
 *   - { state, output }                             → both
 *   - { status, error?, reason?, state?, output? }  → status/error/reason are metadata, allowed alongside state/output
 *
 * Any other top-level key throws. This prevents accidental data leakage into
 * the carry via an "everything dumps to serviceData" pattern.
 *
 * `state` is the LATER-OPERATIONS channel and nothing more (#434 retired the
 * .omega/state.json cache): a value a following operation in the same service needs
 * (the zone id, the bundle id, the Sentry project map). A fact that must
 * OUTLIVE the run belongs in config/omega.json5 via lib/config-write.js — or
 * in the brand .env via lib/env-secret.js when it is secret-shaped. Anything
 * else (counts, success/fail flags, "what happened this run") goes to `output`.
 */
const ALLOWED_KEYS = new Set(['state', 'output', 'status', 'error', 'reason']);

function splitReturn(result, operationName = 'unknown') {
  if (result === undefined || result === null) {
    return { state: null, output: null };
  }
  if (typeof result !== 'object' || Array.isArray(result)) {
    throw new Error(
      `Handler "${operationName}" returned ${Array.isArray(result) ? 'an array' : typeof result}. `
      + `Returns must be undefined or an object with shape { state?, output?, status?, error?, reason? }.`,
    );
  }

  const keys = Object.keys(result);
  const invalidKeys = keys.filter((k) => !ALLOWED_KEYS.has(k));
  if (invalidKeys.length > 0) {
    throw new Error(
      `Handler "${operationName}" returned invalid top-level key(s): ${invalidKeys.join(', ')}. `
      + `Allowed keys: state, output, status, error, reason. `
      + `Wrap durable IDs in { state: {...} } and transient flags/counts in { output: {...} }.`,
    );
  }

  return {
    state: 'state' in result ? result.state : null,
    output: 'output' in result ? result.output : null,
  };
}

/**
 * Run ensure operation
 */
async function runEnsure(serviceDir, operation, context, accumulators) {
  const handler = getOperationHandler(serviceDir, operation.name, 'ensure');

  if (!handler) {
    console.log(`      ${chalk.yellow('⚠')} No ensure handler for ${chalk.bold(operation.name)}`);
    return { status: 'continue' };
  }

  try {
    // serviceData passed to handler = merged state + output (so handlers can read previous handler state)
    const result = await handler({ ...context, serviceData: { ...accumulators.state, ...accumulators.output } });

    const { state, output } = splitReturn(result, operation.name);
    if (state) Object.assign(accumulators.state, state);
    if (output) Object.assign(accumulators.output, output);

    // Status check on the raw handler return
    if (result?.status === 'error') return { status: 'error', error: result.error };
    if (result?.status === 'warned') return { status: 'warned', reason: result.reason };

    return { status: 'continue' };
  } catch (error) {
    const pending = pendingGate(error, operation.name);
    if (pending) {
      Object.assign(accumulators.output, pending.output);
      return { status: 'warned', reason: pending.reason };
    }

    console.error(`      ${chalk.red('❌')} Ensure failed${chalk.dim(`: ${error.message}`)}`);
    return { status: 'error', error: error.message };
  }
}

/**
 * Run read operation
 */
async function runRead(serviceDir, operation, context, serviceData) {
  const handler = getOperationHandler(serviceDir, operation.name, 'read');

  if (!handler) {
    return { data: null, status: 'continue' };
  }

  try {
    const result = await handler({ ...context, serviceData });

    if (result?.count !== undefined) {
      console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${result.count} items)`)}`);
    } else {
      console.log(`      ${chalk.green('✓')} Read`);
    }

    return { data: result, status: 'continue' };
  } catch (error) {
    const pending = pendingGate(error, operation.name);
    if (pending) {
      // No accumulators here — the caller merges the marker
      return { data: null, status: 'warned', output: pending.output, reason: pending.reason };
    }

    console.error(`      ${chalk.red('❌')} Read failed${chalk.dim(`: ${error.message}`)}`);
    return { data: null, status: 'error' };
  }
}

/**
 * Run transform operation
 */
async function runTransform(serviceDir, operation, context, serviceData, readData) {
  const handler = getOperationHandler(serviceDir, operation.name, 'transform');

  if (!handler) {
    return { data: readData, status: 'continue' };
  }

  try {
    const result = await handler({ ...context, serviceData, readData });

    if (!result) {
      console.log(`      ${chalk.dim('⊘ No changes needed')}`);
      return { data: null, status: 'skip' };
    }

    console.log(`      ${chalk.green('✓')} Transform`);
    return { data: result, status: 'continue' };
  } catch (error) {
    const pending = pendingGate(error, operation.name);
    if (pending) {
      return { data: null, status: 'warned', output: pending.output, reason: pending.reason };
    }

    console.error(`      ${chalk.red('❌')} Transform failed${chalk.dim(`: ${error.message}`)}`);
    return { data: null, status: 'error' };
  }
}

/**
 * Run write operation
 */
async function runWrite(serviceDir, operation, context, accumulators, data) {
  const handler = getOperationHandler(serviceDir, operation.name, 'write');

  if (!handler) {
    console.log(`      ${chalk.yellow('⚠')} No write handler for ${chalk.bold(operation.name)}`);
    return { status: 'continue' };
  }

  try {
    const result = await handler({
      ...context,
      serviceData: { ...accumulators.state, ...accumulators.output },
      data,
    });

    console.log(`      ${chalk.green('✓')} Write`);

    const { state, output } = splitReturn(result, operation.name);
    if (state) Object.assign(accumulators.state, state);
    if (output) Object.assign(accumulators.output, output);

    if (result?.status === 'error') return { status: 'error', error: result.error };
    if (result?.status === 'warned') return { status: 'warned', reason: result.reason };

    return { status: 'continue' };
  } catch (error) {
    const pending = pendingGate(error, operation.name);
    if (pending) {
      Object.assign(accumulators.output, pending.output);
      return { status: 'warned', reason: pending.reason };
    }

    console.error(`      ${chalk.red('❌')} Write failed${chalk.dim(`: ${error.message}`)}`);
    return { status: 'error', error: error.message };
  }
}

/**
 * Create a service runner function.
 * @param {Object} options - Configuration options
 * @param {string} options.serviceDir - The service's dir (handlers load from its ensure/read/transform/write
 *   subdirs); services pass __dirname, context.serviceDir is the fallback for tests/embedding.
 * @param {Function} [options.enabled] - The service's on/off switch, a config rule (its `SERVICE_SWITCHES` entry,
 *   carrying `.path`), read against context.brandConfig before setup: off skips. Omit it for no switch.
 * @param {Function} [options.setup] - (context) => { skip?, reason?, ...merged into context }, run before operations.
 * @param {boolean} [options.logOperations=true] - Whether to log each operation
 * @param {boolean} [options.stopOnError=true] - Whether to stop on the first error
 * @returns {Function} - Service runner function
 */
function createServiceRunner(options = {}) {
  const {
    serviceDir: ownServiceDir = null,
    enabled = null,
    setup = null,
    logOperations = true,
    stopOnError = true,
  } = options;

  // A present key with no rule is a mistyped switch, never "no switch".
  if (Object.hasOwn(options, 'enabled') && !enabled?.path) {
    const service = ownServiceDir ? basename(ownServiceDir) : 'a service with no serviceDir';
    throw new Error(`createServiceRunner (${service}): \`enabled\` must be a config rule carrying its path (its SERVICE_SWITCHES entry in @omega.js/config/env-when), got ${enabled}`);
  }

  return async function run(context) {
    if (enabled && !enabled(context.brandConfig)) {
      return skipped({ reason: `${enabled.path} = false` });
    }

    // Run setup if provided
    let setupResult = {};
    if (setup) {
      setupResult = await setup(context);

      if (setupResult?.skip) {
        return skipped(setupResult);
      }
    }

    // Use operations from setup result if provided, otherwise from context
    const operations = setupResult.operations || context.operations || [];

    // Merge setup result into context
    const enrichedContext = { ...context, ...setupResult };

    const serviceDir = ownServiceDir || enrichedContext.serviceDir;
    if (!serviceDir) {
      throw new Error('serviceDir must be provided via createServiceRunner options or context');
    }

    // Accumulators: the within-run carry (→ each later operation's
    // serviceData) vs transient output (→ .omega/runs/{ts}.json). Setup's
    // serviceData seeds the carry — that's how a service hands its
    // operations something it resolved once (the Stripe account id).
    const accumulators = {
      state: {
        ...context.serviceData,
        ...(setupResult.serviceData || {}),
      },
      output: {},
    };
    let overallStatus = 'success';
    let firstError = null;

    // What warned/failed, by NAME (#643): the run summary's breakdown reads
    // these instead of collapsing every operation into "some operations had
    // issues". `reason` is the operation's own one-liner (never secret
    // values); null when it gave none, and the summary prints the name alone.
    const warned = [];
    const failed = [];
    const recordWarned = (operation, reason) => warned.push({ operation, reason: reason || null });
    const recordFailed = (operation, reason) => failed.push({ operation, reason: reason || null });

    // Process operations in order
    for (const operation of operations) {
      if (logOperations) {
        console.log(`    ${chalk.dim('→')} ${operation.name}`);
      }

      // Handle ensure operations
      if (operation.ensure) {
        const result = await runEnsure(serviceDir, operation, enrichedContext, accumulators);

        if (result.status === 'error') {
          overallStatus = 'error';
          firstError = firstError || result.error || `${operation.name} failed`;
          recordFailed(operation.name, result.error);
          if (stopOnError) break;
        } else if (result.status === 'warned') {
          recordWarned(operation.name, result.reason);
          if (overallStatus !== 'error') overallStatus = 'warned';
        }

        continue;
      }

      // Handle read/write operations
      if (operation.read || operation.write) {
        let readData = null;
        const mergedView = { ...accumulators.state, ...accumulators.output };

        // Read phase
        if (operation.read) {
          const readResult = await runRead(serviceDir, operation, enrichedContext, mergedView);
          readData = readResult.data;

          if (readResult.status === 'error') {
            overallStatus = 'error';
            firstError = firstError || `${operation.name} read failed`;
            recordFailed(operation.name, 'read failed');
            if (stopOnError) break;
          }

          // A pending gate (#228): carry its marker and move on — there is
          // nothing to transform or write on top of an operation that never
          // read
          if (readResult.status === 'warned') {
            Object.assign(accumulators.output, readResult.output);
            recordWarned(operation.name, readResult.reason);
            if (overallStatus !== 'error') overallStatus = 'warned';
            continue;
          }

          // Call onRead hook if provided (e.g., to save read data to disk)
          if (readData && enrichedContext.onRead) {
            await enrichedContext.onRead(operation.name, readData);
          }
        }

        // Write phase (with optional transform)
        if (operation.write && readData) {
          // Transform phase
          const transformResult = await runTransform(
            serviceDir, operation, enrichedContext, mergedView, readData,
          );

          if (transformResult.status === 'error') {
            overallStatus = 'error';
            firstError = firstError || `${operation.name} transform failed`;
            recordFailed(operation.name, 'transform failed');
            if (stopOnError) break;
          }

          if (transformResult.status === 'warned') {
            Object.assign(accumulators.output, transformResult.output);
            recordWarned(operation.name, transformResult.reason);
            if (overallStatus !== 'error') overallStatus = 'warned';
            continue;
          }

          if (transformResult.status === 'skip') {
            continue;
          }

          const writeResult = await runWrite(
            serviceDir, operation, enrichedContext, accumulators, transformResult.data,
          );

          if (writeResult.status === 'error') {
            overallStatus = 'error';
            firstError = firstError || writeResult.error || `${operation.name} write failed`;
            recordFailed(operation.name, writeResult.error || 'write failed');
            if (stopOnError) break;
          } else if (writeResult.status === 'warned') {
            recordWarned(operation.name, writeResult.reason);
            if (overallStatus !== 'error') overallStatus = 'warned';
          }
        } else if (operation.write && !operation.read) {
          // Write-only operation (no read phase)
          const writeResult = await runWrite(
            serviceDir, operation, enrichedContext, accumulators, null,
          );

          if (writeResult.status === 'error') {
            overallStatus = 'error';
            firstError = firstError || writeResult.error || `${operation.name} write failed`;
            recordFailed(operation.name, writeResult.error || 'write failed');
            if (stopOnError) break;
          } else if (writeResult.status === 'warned') {
            recordWarned(operation.name, writeResult.reason);
            if (overallStatus !== 'error') overallStatus = 'warned';
          }
        }
      }
    }

    return {
      status: overallStatus,
      error: firstError,
      state: Object.keys(accumulators.state).length > 0 ? accumulators.state : null,
      output: Object.keys(accumulators.output).length > 0 ? accumulators.output : null,
      ...(warned.length > 0 ? { warned } : {}),
      ...(failed.length > 0 ? { failed } : {}),
    };
  };
}

module.exports = { createServiceRunner, getOperationHandler, splitReturn };
