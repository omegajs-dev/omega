/**
 * describeRun(result): the one line a suite reports a child run by when it
 * ended badly, read off what the kit's `run` answers.
 */

/**
 * How a run ended and what it wrote to stderr.
 * @param {{ status: number|null, signal: string|null, timedOut: boolean, stderr: string }} result - A `run` result
 * @returns {string} `status <n>, signal <s>, timedOut <b>: <stderr>`
 */
function describeRun({ status, signal, timedOut, stderr }) {
  return `status ${status}, signal ${signal}, timedOut ${timedOut}: ${stderr}`;
}

module.exports = { describeRun };
