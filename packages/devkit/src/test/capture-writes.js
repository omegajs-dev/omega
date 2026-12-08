/**
 * captureWrites(t): keep what a case's code writes to `process.stdout` and
 * `process.stderr` for the rest of the case, or until `stop()`. Both writers
 * are mocked on `t.mock`, so each is put back when the case ends.
 */

/**
 * Capture both process writers for the case <t> runs. A suite's stdout carries
 * the runner's result frames, which are Buffers: a non-string written to stdout
 * goes on to the real writer and is not kept. Every other write is kept and dropped.
 * @param {import('node:test').TestContext} t - The case's context
 * @returns {{stdout: string[], stderr: string[], writers: {stdout: Function, stderr: Function}, stop: function(): void}}
 *   One string per write and stream, in write order; the mocked writers as installed; `stop` puts both back early
 */
function captureWrites(t) {
  const captured = { stdout: [], stderr: [], writers: {} };
  for (const stream of ['stdout', 'stderr']) {
    const real = process[stream].write;
    captured.writers[stream] = t.mock.method(process[stream], 'write', (chunk, ...rest) => {
      if (stream === 'stdout' && typeof chunk !== 'string') return real.call(process.stdout, chunk, ...rest);
      captured[stream].push(String(chunk));
      return true;
    });
  }
  captured.stop = () => {
    captured.writers.stdout.mock.restore();
    captured.writers.stderr.mock.restore();
  };
  return captured;
}

module.exports = { captureWrites };
