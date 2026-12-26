/**
 * hangingNpu(t, answers): an npu that never answers, nor does the program it starts,
 * which holds its output open too. Both wait for a file the case's end writes, so
 * whatever goes on before that did not wait for them.
 */
const fs = require('node:fs');
const path = require('node:path');
const { alive, writeTree } = require('@omega.js/devkit/test');
const { recordTools, INSTALL_TOOLS } = require('@omega.js/devkit/test/recorded-tools');

// It ends with its folder too, which goes when the suite does
const NPU = (answers) => `#!/bin/sh
[ "$1" = "${answers}" ] && exit 0
here="\${0%/*}"
hang() { while [ -d "$here" ] && [ ! -e "$here/answer" ]; do sleep 0.05; done; }
hang &
echo "$$ $!" >> "$here/pids"
hang
`;

/**
 * @param {object} t - The case; its end lets every one of them go
 * @param {string} [answers] - The first word of the one question it answers (default: none)
 * @returns {{PATH: string, isAsked: function(): boolean, left: function(): number[]}} The PATH that finds it, beside
 *   stand-ins for sfw and npm; whether it was asked what it does not answer; and the pids of it and its program still running
 */
function hangingNpu(t, answers = '') {
  const dir = writeTree({ npu: NPU(answers) }, 'omega-hanging-npu-');
  fs.chmodSync(path.join(dir, 'npu'), 0o755);
  t.after(() => fs.writeFileSync(path.join(dir, 'answer'), ''));

  const { sfw, npm } = INSTALL_TOOLS;
  const { env: { PATH } } = recordTools({ sfw, npm });
  const pids = () => {
    const file = path.join(dir, 'pids');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\s/).filter(Boolean).map(Number) : [];
  };
  return { PATH: [dir, PATH].join(path.delimiter), isAsked: () => pids().length > 0, left: () => pids().filter(alive) };
}

module.exports = { hangingNpu };
