/**
 * Readers of the runner's list of changes, for every service's suite: how each change
 * ended, what it was, which steps a summary names, and whether a dry run said it. Each
 * takes a service's result, or the context a step was handed on its own.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');

const WOULD = 'Dry run: would ';

/** The step of each entry, in order: the changes of a result, or its `failed` or `warned`. */
const operationsOf = (entries) => entries?.map(({ operation }) => operation);

/** How each change ended, in order: those of `step` alone when it is named. */
const ended = ({ changes = [] }, step) => changes.filter(({ operation }) => !step || operation === step).map(({ status }) => status);

/** The words of the changes that ended as `status`, in order. */
const wordsOf = ({ changes = [] }, status) => changes.filter((entry) => entry.status === status).map(({ what }) => what);

/** A run whose one failure is a refused change of `step`, for `reason`, so it goes on to the next service. */
function assertRefusedAlone(result, step, reason) {
  assert.strictEqual(result.status, 'error');
  assert.deepStrictEqual(operationsOf(result.failed), [step]);
  assert.match(result.failed[0].reason, reason);
  assert.strictEqual(result.goOn, true, 'nothing but refused changes failed');
}

/** What follows `mark` on each printed line that holds it, as plain text. */
const wordsAfter = (mark, lines) => lines.map(stripVTControlCharacters)
  .filter((line) => line.includes(mark))
  .map((line) => line.slice(line.indexOf(mark) + mark.length));

/** The changes of a dry run that have no "would" line each among printed `lines`: other lines, such as a config write's, are let be. */
function unsaid({ changes }, lines) {
  const said = wordsAfter(WOULD, lines);
  const listed = changes.map(({ what }) => stripVTControlCharacters(what));
  const times = (list, words) => list.filter((one) => one === words).length;

  return listed.filter((words) => times(said, words) !== times(listed, words));
}

module.exports = { operationsOf, ended, wordsOf, assertRefusedAlone, wordsAfter, unsaid };
