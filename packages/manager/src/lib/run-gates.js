/**
 * Run-mode gates: the "may this step do X?" checks every ensure-handler shares,
 * and the step-asides when it can't. Use canPrompt instead of hand-composing
 * isInteractive() with options.dryRun.
 *
 * dryRunPlan passes its result through, so a gate is one statement, and a loop
 * body calls it bare and continues:
 *   `if (options.dryRun) return dryRunPlan('create it', { output: … });`
 */
const chalk = require('chalk').default;
const { isInteractive } = require('@omega.js/devkit/prompt');

/**
 * Whether a step may prompt: the input stream is a TTY and this is not a
 * dry run.
 *
 * @param {object} [options] - The run options (may carry `dryRun`, and `env`, the run's environment).
 * @returns {boolean} True when prompts are allowed.
 */
function canPrompt(options) {
  return isInteractive({ env: options?.env }) && !options?.dryRun;
}

/**
 * Print the canonical dry-run line and pass `result` back so the modal
 * gate reads `return dryRunPlan('create 3 records', { output: … })`.
 *
 * @param {string} message - What the real run would do ("create list …").
 * @param {*} [result] - Returned verbatim (a handler return, usually).
 * @param {object} [options]
 * @param {string} [options.indent] - Leading spaces, so a line nested under a
 *   step's own sub-line sits at its depth (default: an operation's six)
 * @returns {*} The `result` argument.
 */
function dryRunPlan(message, result, options = {}) {
  console.log(`${options.indent ?? '      '}${chalk.dim(`⊘ Dry run: would ${message}`)}`);
  return result;
}

/**
 * The standard warned return for a step that needs a TTY: `action`
 * states what an interactive run would do — the run summary collects it
 * into the ⚑ "needs an interactive run" section, and the `reason` names the
 * step-aside in the summary's warned breakdown.
 *
 * @param {string} key - The operation's output key (e.g. 'cloudMessaging').
 * @param {string} action - What an interactive run would do.
 * @param {string} [note] - Optional per-operation output note.
 * @returns {object} A `{ status: 'warned', reason, output }` handler return.
 */
function needsInteractiveSkip(key, action, note) {
  return {
    status: 'warned',
    reason: 'needs an interactive run',
    output: {
      [key]: {
        ...(note ? { note } : {}),
        needsInteractive: action,
      },
    },
  };
}

module.exports = { canPrompt, dryRunPlan, needsInteractiveSkip };
