/**
 * savesTold(): wait until every watch of this process has told each save made before the call,
 * for a case whose answer is that nothing more came. It saves a file in a folder of its own and
 * waits to be told of it: a look comes every LOOK_MS and a batch goes out after its quiet time,
 * so a quiet time of two looks is told last, whichever watch looked first.
 */

const fs = require('node:fs');
const path = require('node:path');
const { mkTmp } = require('workkit-core/test');
const { watchFiles, LOOK_MS } = require('../watch.js');

/** @returns {Promise<void>} Once the saves made before the call are told */
async function savesTold() {
  const dir = mkTmp('omega-saves-told-');
  const { promise: told, resolve } = Promise.withResolvers();
  const watch = watchFiles({ paths: dir, quietMs: 2 * LOOK_MS, onChange: resolve });
  try {
    fs.writeFileSync(path.join(dir, 'save'), '');
    await told;
  } finally {
    await watch.close();
  }
}

module.exports = { savesTold };
