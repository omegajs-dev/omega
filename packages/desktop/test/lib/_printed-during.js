/**
 * What an app process writes to stdout and stderr, for an in-app case, which has no `t.mock`
 * for the kit's own capture: `printedDuring(fn)` while `fn` runs, `notePrinted()` until it is
 * stopped. Every write still reaches its stream.
 */

/**
 * Note this process's stdout and stderr writes from now on.
 * @returns {{text: function(): string, stop: function(): void}} `text()` is everything written to either
 *   stream so far, in order; `stop()` puts both streams back.
 */
function notePrinted() {
  const streams = [process.stdout, process.stderr];
  const writes = streams.map((stream) => stream.write);
  const printed = [];
  streams.forEach((stream, at) => {
    stream.write = (chunk, ...rest) => {
      printed.push(String(chunk));
      return writes[at].call(stream, chunk, ...rest);
    };
  });

  return {
    text: () => printed.join(''),
    stop: () => streams.forEach((stream, at) => { stream.write = writes[at]; }),
  };
}

/**
 * Run `fn` with this process's stdout and stderr writes noted.
 * @param {function(): (void|Promise<void>)} fn - The work whose output is read
 * @returns {Promise<string>} Everything written to either stream meanwhile, in order
 */
async function printedDuring(fn) {
  const { text, stop } = notePrinted();
  try {
    await fn();
  } finally {
    stop();
  }
  return text();
}

module.exports = { printedDuring, notePrinted };
