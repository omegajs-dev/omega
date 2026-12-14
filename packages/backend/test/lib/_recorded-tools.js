/**
 * The cloud tools a backend verb runs, `firebase` and `gcloud`, as stand-ins first
 * on PATH for one case: each notes how it was run, answers nothing and exits 0. So
 * a verb that reaches one really starts it, and nothing leaves this machine.
 */
const fs = require('node:fs');
const path = require('node:path');
const { mkTmp, applyEnv } = require('@omega.js/backend/test');

/**
 * Put the stand-ins on PATH until the case ends.
 * @param {object} t - The case
 * @returns {function(): string[]} Each command run so far, its tool named first; a `--version` probe is none
 */
function recordTools(t) {
  const bin = mkTmp('omega-recorded-tools-');
  const ran = path.join(bin, 'ran.txt');
  for (const name of ['firebase', 'gcloud']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n[ "$1" = "--version" ] || echo "${name} $*" >> '${ran}'\n`, { mode: 0o755 });
  }
  t.after(applyEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }));
  return () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean) : []);
}

module.exports = { recordTools };
