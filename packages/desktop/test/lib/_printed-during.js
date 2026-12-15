/**
 * printedDuring(fn): what an app process wrote to stdout and stderr while `fn` ran,
 * for an in-app case, which has no `t.mock` for the kit's own capture. Every write
 * still reaches its stream, and both streams are put back when `fn` settles.
 */

/**
 * Run `fn` with this process's stdout and stderr writes noted.
 * @param {function(): (void|Promise<void>)} fn - The work whose output is read
 * @returns {Promise<string>} Everything written to either stream meanwhile, in order
 */
async function printedDuring(fn) {
  const streams = [process.stdout, process.stderr];
  const writes = streams.map((stream) => stream.write);
  const printed = [];
  streams.forEach((stream, at) => {
    stream.write = (chunk, ...rest) => {
      printed.push(String(chunk));
      return writes[at].call(stream, chunk, ...rest);
    };
  });
  try {
    await fn();
  } finally {
    streams.forEach((stream, at) => { stream.write = writes[at]; });
  }
  return printed.join('');
}

module.exports = { printedDuring };
