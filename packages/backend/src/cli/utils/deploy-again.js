/**
 * deploy-again: the one failure of `firebase deploy` that passes by itself. On a new
 * project the role of Google's Eventarc account spreads for some minutes, and until then
 * every function that reacts to an event is refused. The Firebase CLI leaves what is live
 * alone, so the same command is run again a minute later. Any other failure ends the
 * deploy at once, one beside this one too.
 */
const { stripVTControlCharacters } = require('node:util');
const { settlesWithin } = require('@omega.js/devkit/settles-within');

const TRIES = 10;
const WAIT_MS = 60 * 1000;

// Google's name in its refusal, `Permission denied while using the Eventarc Service Agent`
const EVENTS_REFUSED = 'Eventarc Service Agent';

// What the Firebase CLI heads its list of failures with, and a line of it: `<codebase>:<id>(<region>)`,
// with no codebase for the default one
const FAILED_LIST = 'Functions deploy had errors with the following functions:';
const FAILED_LINE = /^\s+(?:[\w-]+:)?([\w-]+)\([\w-]+\)\s*$/;

/**
 * The functions the Firebase CLI lists as failed.
 *
 * @param {string[]} lines - What it printed.
 * @returns {string[]} Their ids.
 */
function failedFunctions(lines) {
  const head = lines.findIndex((line) => line.includes(FAILED_LIST));
  if (head === -1) return [];

  const list = lines.slice(head + 1).map((line) => line.match(FAILED_LINE)?.[1]);
  const end = list.indexOf(undefined);
  return end === -1 ? list : list.slice(0, end);
}

// A name as Google spells it in a trigger's: `omega_authOnCreate` is in `triggers/omega-authoncreate-123456`
const spelled = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/**
 * Whether every function that failed did so on the refusal that passes by itself.
 *
 * @param {string} output - What `firebase deploy` printed.
 * @returns {boolean}
 */
function waitsForEvents(output) {
  const lines = stripVTControlCharacters(output).split('\n');
  const failed = failedFunctions(lines);

  // The function each refusal is of, by the longest name in it: `shop` is in a line of `shop-cart` too
  const refused = lines.filter((line) => line.includes(EVENTS_REFUSED)).map((line) => (
    failed.filter((id) => spelled(line).includes(spelled(id))).sort((a, b) => b.length - a.length)[0]
  ));
  // One that names none stands for one function, since Google cuts a long name short
  const unnamed = failed.filter((id) => !refused.includes(id));

  return failed.length > 0 && unnamed.length <= refused.filter((id) => id === undefined).length;
}

/**
 * Send a deploy, and again while all that failed waits for the project's events.
 *
 * @param {function(): Promise<{ end: object, output: string }>} send - One try: how it ended, as
 *   startProgram's `closed` answers it, and what it printed.
 * @param {object} options
 * @param {object} options.stop - The deploy's hearStop: a stop during a wait starts no further try.
 * @param {function(string): void} options.log - Prints one line.
 * @returns {Promise<object>} How the last try ended.
 * @throws {Error} stopError's, for a stop during a wait.
 */
async function sendUntilEvents(send, { stop, log }) {
  for (let next = 2; ; next++) {
    const { end, output } = await send();
    if (end.code === 0 || end.stopped !== null || !waitsForEvents(output)) return end;

    if (next > TRIES) {
      log(`Google still refuses this project's events after ${TRIES} tries. Run npx omega manage --service=cloud at the brand root, then deploy again.`);
      return end;
    }
    log(`Google is still setting up this project's events. Trying again in 1 minute (${next} of ${TRIES}). What is live stays live.`);
    await settlesWithin(stop.asked, WAIT_MS);
    await stop.throwIfAsked();
  }
}

module.exports = { waitsForEvents, sendUntilEvents };
