/**
 * change(): the one road of every change `omega manage` makes at an outside service.
 *
 * A step reads, compares, and calls it once per difference. It plans on a dry run, else
 * writes, and prints one line. Each change lands on `context.changes`, the list the service
 * runner gives the step and reads for its result, so no step says itself what it changed.
 */
const chalk = require('chalk').default;

const { dryRunPlan, NOT_READY } = require('./run-gates.js');
const { CONSENT_REQUIRED } = require('./google-auth.js');

// Every word a failure has: a connection that failed can carry its code alone
const wordsOf = (error) => String(error?.message || error?.code || (error ?? 'no reason given'));

/**
 * What a failure says itself: a client may add its remedies on the lines below the first.
 *
 * @param {Error} error
 * @returns {string}
 */
function firstLine(error) {
  return wordsOf(error).split('\n')[0];
}

/**
 * Print one failure: `change`, the runner and `runService` print every failure through it.
 *
 * @param {Error} error
 * @param {string} doing - What failed, as the words after "could not"
 * @returns {string} The first line of the message, for the summary
 */
function tellFailure(error, doing) {
  console.error(`      ${chalk.red('✗')} Could not ${doing}${chalk.dim(`: ${wordsOf(error)}`)}`);
  return firstLine(error);
}

/**
 * Make one change at an outside service, or plan it on a dry run.
 *
 * @param {object} context - Handler context: `options` and the runner's `changes`
 * @param {object} spec
 * @param {string} spec.what - The words after "would", never a secret: they are kept in the run file
 * @param {Function} spec.write - The call, or the few calls that only make sense together
 * @param {Function} [spec.known] - (error) => true: it is there already; a text: what must happen first, as NOT_READY says itself
 * @param {string} [spec.help] - What to do by hand, printed under a refusal and under a wait
 * @returns {Promise<{ answer: * }|null>} What `write` gave, or null: planned, waiting or failed
 * @throws {Error} A stop of the run, and Google's "sign in first"
 */
async function change(context, { what, write, known, help }) {
  const record = (status, reason) => {
    context.changes.push({ what, status, ...(reason ? { reason } : {}) });
  };

  if (context.options?.dryRun) {
    dryRunPlan(what);
    record('planned');
    return null;
  }

  let answer;
  let already = false;
  try {
    answer = await write();
  } catch (error) {
    if (error?.stopped || error?.code === CONSENT_REQUIRED) throw error;

    const word = error?.code === NOT_READY ? firstLine(error) : known?.(error);
    if (word !== true) {
      if (word) {
        console.log(`      ${chalk.yellow('⚠')} Waiting to ${what}${chalk.dim(`: ${word}`)}`);
        record('waiting', word);
      } else {
        record('failed', tellFailure(error, what));
      }
      if (help) console.log(`      ${chalk.dim('→')} ${help}`);
      return null;
    }
    already = true;
  }

  console.log(`      ${chalk.green('✓')} Done: ${what}${already ? chalk.dim(' (it was there already)') : ''}`);
  record('made');
  return { answer };
}

module.exports = { change, tellFailure, firstLine };
