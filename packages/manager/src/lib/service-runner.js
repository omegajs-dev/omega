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
const { isPlainObject } = require('@omega.js/config/merge');

const { needsInteractiveSkip, NOT_READY } = require('./run-gates.js');
const { CONSENT_REQUIRED } = require('./google-auth.js');
const { tellFailure, firstLine } = require('./change.js');

/**
 * Class a caught error: a consent gate is a pending HUMAN step, not a
 * failure: it becomes the warned step-aside the run summary's ⚑ section
 * names, so the walk (and an `omega dev` boot on top of it) continues. A service
 * that is not ready yet is none either. Everything else stays loud.
 *
 * @param {Error} error - The caught error.
 * @param {string} operationName - The operation's output key.
 * @returns {{ reason: string, output?: object }|null} What the warned step says, null for a real failure.
 * @throws {Error} A stop, which ends the walk and the command.
 */
function pendingGate(error, operationName) {
  if (error?.stopped) throw error;

  if (error?.code === NOT_READY) {
    const reason = firstLine(error);
    console.log(`      ${chalk.yellow('⚠')} ${reason}`);
    return { reason };
  }

  if (error?.code !== CONSENT_REQUIRED) {
    return null;
  }

  console.log(`      ${chalk.yellow('⚑')} Needs an interactive run${chalk.dim(`: ${error.message}`)}`);
  return needsInteractiveSkip(operationName, error.message);
}

/**
 * What a step that threw answers. `refused` says its service refused a read for a missing
 * permission, which holds nothing else back, so one run finds every permission that is missing.
 *
 * @param {Error} error - The caught error, no pending gate
 * @param {string} name - What ran, as the words after "run"
 * @returns {{ status: 'error', error: string, refused: boolean }}
 */
function failedAnswer(error, name) {
  return { status: 'error', error: tellFailure(error, `run ${name}`), refused: Boolean(error?.refused) };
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
    // Machine-readable missing-secret list: the run summary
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
 * A handler returns nothing, or an object with these keys and no other: any
 * other top-level key throws, so nothing leaks into the carry by accident.
 *
 * - `state`: a value a LATER operation of the same service needs this run (the
 *   zone id), never a file. A fact that must OUTLIVE the run goes to
 *   config/omega.json5 (lib/config-write.js), a secret one to `.env`
 *   (lib/env-secret.js).
 * - `output`: facts and flags, for .omega/runs/{ts}.json.
 * - `status`, `error`, `reason`: metadata about the run, no change (`context.changes`, lib/change.js).
 * - `refused`: true beside an `error` that is only reads refused for a missing permission.
 */
const ALLOWED_KEYS = new Set(['state', 'output', 'status', 'error', 'reason', 'refused']);

function splitReturn(result, operationName = 'unknown') {
  if (result === undefined || result === null) {
    return { state: null, output: null };
  }
  if (!isPlainObject(result)) {
    throw new Error(
      `Handler "${operationName}" returned ${Array.isArray(result) ? 'an array' : typeof result}. `
      + `Returns must be undefined or an object with shape { state?, output?, status?, error?, reason?, refused? }.`,
    );
  }

  const keys = Object.keys(result);
  const invalidKeys = keys.filter((k) => !ALLOWED_KEYS.has(k));
  if (invalidKeys.length > 0) {
    throw new Error(
      `Handler "${operationName}" returned invalid top-level key(s): ${invalidKeys.join(', ')}. `
      + `Allowed keys: state, output, status, error, reason, refused. `
      + `Wrap durable IDs in { state: {...} } and transient facts in { output: {...} }.`,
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
    if (result?.status === 'error') return { status: 'error', error: result.error, refused: Boolean(result.refused) };
    if (result?.status === 'warned') return { status: 'warned', reason: result.reason };

    return { status: 'continue' };
  } catch (error) {
    const pending = pendingGate(error, operation.name);
    if (pending) {
      Object.assign(accumulators.output, pending.output);
      return { status: 'warned', reason: pending.reason };
    }

    return failedAnswer(error, operation.name);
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

    return { data: null, ...failedAnswer(error, operation.name) };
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

    return { data: null, ...failedAnswer(error, operation.name) };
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

    // A refused change said so itself, and no green line stands over it
    if (!context.changes.some(({ status }) => status === 'failed' || status === 'waiting')) {
      console.log(`      ${chalk.green('✓')} Write`);
    }

    const { state, output } = splitReturn(result, operation.name);
    if (state) Object.assign(accumulators.state, state);
    if (output) Object.assign(accumulators.output, output);

    if (result?.status === 'error') return { status: 'error', error: result.error, refused: Boolean(result.refused) };
    if (result?.status === 'warned') return { status: 'warned', reason: result.reason };

    return { status: 'continue' };
  } catch (error) {
    const pending = pendingGate(error, operation.name);
    if (pending) {
      Object.assign(accumulators.output, pending.output);
      return { status: 'warned', reason: pending.reason };
    }

    return failedAnswer(error, operation.name);
  }
}

/**
 * Run one step: its ensure handler, or its read, transform and write ones in that order.
 *
 * @param {string} serviceDir - The service's directory
 * @param {object} operation - The step's row in OPERATIONS
 * @param {object} context - Handler context, the step's own `changes` list included
 * @param {{ state: object, output: object }} accumulators - What the service's steps carry
 * @returns {Promise<{ status: string, error?: string, reason?: string, refused?: boolean }>} What the step answered
 */
async function runOperation(serviceDir, operation, context, accumulators) {
  if (operation.ensure) {
    return runEnsure(serviceDir, operation, context, accumulators);
  }

  // Nothing follows a phase that failed, waits for a person, or found nothing to do
  const ended = (phase) => {
    Object.assign(accumulators.output, phase.output);
    return phase;
  };

  let data = null;
  if (operation.read) {
    const serviceData = { ...accumulators.state, ...accumulators.output };

    const read = await runRead(serviceDir, operation, context, serviceData);
    if (read.status !== 'continue' || !read.data) return ended(read);

    // The hook takes what was read, e.g. to save it to disk
    if (context.onRead) await context.onRead(operation.name, read.data);
    if (!operation.write) return read;

    const transformed = await runTransform(serviceDir, operation, context, serviceData, read.data);
    if (transformed.status !== 'continue') return ended(transformed);
    data = transformed.data;
  }

  return operation.write
    ? runWrite(serviceDir, operation, context, accumulators, data)
    : { status: 'continue' };
}

/**
 * A step's result: what it answered, and its list of changes, which outranks the answer.
 * A refused change fails the step, and one that waits for a person makes it a warning.
 * A step that warned itself and has a refused change is both.
 *
 * @param {{ status: string, error?: string, reason?: string }} answer - What the step answered
 * @param {Array<{ what: string, status: string, reason?: string }>} changes - The step's list
 * @returns {{ failure: { reason: string|null }|null, warning: { reason: string|null }|null }}
 */
function resultOf(answer, changes) {
  // Several changes can fail, or wait, for one reason: it is given once
  const byReason = (status) => Object.entries(Object.groupBy(changes.filter((entry) => entry.status === status), ({ reason }) => reason));
  const join = (reasons) => ({ reason: reasons.filter(Boolean).join('; ') || null });

  const refused = byReason('failed').map(([reason, entries]) => `could not ${entries.map(({ what }) => what).join(', ')}: ${reason}`);
  const failure = answer.status === 'error' || refused.length > 0 ? join([...refused, answer.error]) : null;

  // Beside a failure the summary reads what only waits off the list itself (lib/run-summary.js)
  const waiting = byReason('waiting').map(([reason]) => reason);
  const warning = answer.status === 'warned' || (!failure && waiting.length > 0) ? join([...waiting, answer.reason]) : null;

  return { failure, warning };
}

/**
 * Create a service runner function.
 * @param {string} options.serviceDir - The dir its handlers' subdirs sit in: a service passes __dirname, an embedder may set context.serviceDir.
 * @param {Function} [options.enabled] - The service's on/off switch, a config rule (its `SERVICE_SWITCHES` entry,
 *   carrying `.path`), read against context.brandConfig before setup: off skips. Omit it for no switch.
 * @param {Function} [options.setup] - (context) => { skip?, reason?, ...merged into context }, run before operations.
 *   Its changes land on the same list, as `setup`. After a refused one, or its own `{ status: 'error', error }`, no operation runs.
 * @param {boolean} [options.logOperations=true] - Whether to log each operation
 * @param {boolean} [options.stopOnError=true] - Whether to stop on the first error (a refused change is none, nor a read refused for a missing permission)
 * @returns {Function} - (context) => { status, error, state, output, warned?, failed?, goOn?, changes? }:
 *   `goOn` is true when every failure is such a refusal, and `changes` names each one's `operation`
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

    // What warned/failed, by NAME: the run summary's breakdown reads
    // these instead of collapsing every operation into "some operations had
    // issues". `reason` is the operation's own one-liner (never secret
    // values); null when it gave none, and the summary prints the name alone.
    const warned = [];
    const failed = [];
    const changes = [];
    let goOn = true;

    // One step's answer and its own list of changes, the setup's under the name `setup`
    const take = (operation, answer, list) => {
      changes.push(...list.map((entry) => ({ operation, ...entry })));

      const { failure, warning } = resultOf(answer, list);
      if (warning) warned.push({ operation, ...warning });
      if (failure) failed.push({ operation, ...failure });
      if (answer.status === 'error' && !answer.refused) goOn = false;
    };

    // The service's result, from what its steps came to
    const conclude = ({ state = {}, output = {} } = {}) => {
      const [first] = failed;
      const unfailed = warned.length > 0 ? 'warned' : 'success';

      return {
        status: first ? 'error' : unfailed,
        error: first ? first.reason || `${first.operation} failed` : null,
        state: Object.keys(state).length > 0 ? state : null,
        output: Object.keys(output).length > 0 ? output : null,
        ...(warned.length > 0 ? { warned } : {}),
        ...(first ? { failed } : {}),
        ...(first && goOn ? { goOn } : {}),
        ...(changes.length > 0 ? { changes } : {}),
      };
    };

    // Run setup if provided
    let setupResult = {};
    if (setup) {
      const setupChanges = [];
      let answer = { status: 'continue' };
      try {
        setupResult = await setup({ ...context, changes: setupChanges });
        if (setupResult?.status === 'error') answer = setupResult;
      } catch (error) {
        // What it made before it threw stays on the record; with nothing made the run judges the error
        if (setupChanges.length === 0 || error?.stopped || error?.code === CONSENT_REQUIRED) throw error;
        answer = failedAnswer(error, 'setup');
      }
      take('setup', answer, setupChanges);

      // The steps stand on what the setup makes, so none runs after a refused one
      if (failed.length > 0) return conclude();

      if (setupResult?.skip) {
        return warned.length > 0
          ? conclude()
          : { ...skipped(setupResult), ...(changes.length > 0 ? { changes } : {}) };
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

    // Process operations in order
    for (const operation of operations) {
      if (logOperations) {
        console.log(`    ${chalk.dim('→')} ${operation.name}`);
      }

      const stepChanges = [];
      const answer = await runOperation(serviceDir, operation, { ...enrichedContext, changes: stepChanges }, accumulators);
      take(operation.name, answer, stepChanges);

      // A refusal holds back neither the next step nor the next service; any other failure does
      if (answer.status === 'error' && !answer.refused && stopOnError) break;
    }

    return conclude(accumulators);
  };
}

module.exports = { createServiceRunner, getOperationHandler, splitReturn };
