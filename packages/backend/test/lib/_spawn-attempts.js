/**
 * Every spawn a case's process asks of `powertools.execute`, the seam the CLI's
 * commands spawn through, refused and recorded until the case ends: a spawned
 * child escapes this process's connect trap, so a case proves what it would run.
 */
const powertools = require('node-powertools');

/**
 * Refuse and record every `powertools.execute` call from now to the case's end.
 * @param {object} t - The case
 * @returns {string[]} Each command asked for, in order
 */
function refuseSpawns(t) {
  const spawned = [];
  t.mock.method(powertools, 'execute', async (command) => {
    spawned.push(command);
    throw new Error(`spawn refused: ${command}`);
  });
  return spawned;
}

module.exports = { refuseSpawns };
