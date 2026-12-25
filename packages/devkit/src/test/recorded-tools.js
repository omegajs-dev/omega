/**
 * recordTools(tools, options): the command-line tools that act on a real account
 * (`gh`, `firebase`, `gcloud`, a store's uploader) as stand-ins first on the PATH of
 * an env to hand the code under test. Each notes how it was run, then answers as the
 * case says, so a verb that reaches one really starts it and nothing leaves this machine.
 * NPM_STAND_IN: an `npm` whose install alone is a program of the case's own.
 */
const fs = require('node:fs');
const path = require('node:path');
const { mkTmp } = require('workkit-core/test');
const { ownEnv } = require('./with-env.js');

/** The `skip` value of a case that needs a stand-in: each is a shell script. */
const NO_RECORDED_TOOLS = process.platform === 'win32' && 'no shell-script stand-in on Windows';

/**
 * The script of an `npm` to write, executable, in a folder put first on a PATH: an install runs
 * the `install.js` beside it, and the npm behind it on that PATH answers every other call.
 */
const NPM_STAND_IN = '#!/bin/sh\n[ "$1" = install ] || { PATH="${PATH#*:}"; exec npm "$@"; }\nexec node "${0%/*}/install.js"\n';

// What a note is written with: ahead of each call, after each of its words and values, and after each of its parts.
const [CALL, WORD, PART] = ['\x1e', '\x1f', '\x1d'];
const wordOf = `'%s\\037'`;
const partEnd = `printf '\\035'`;

/** `text` as one word of a shell script. */
const quoted = (text) => `'${text.replaceAll('\'', '\'\\\'\'')}'`;

/** One note as the call it is of. */
function readCall(note, keeps) {
  const [words, values, stdin] = note.split(PART);
  const [tool, ...args] = words.split(WORD).slice(0, -1);
  const env = Object.fromEntries(keeps.map((name, at) => [name, values.split(WORD)[at]]));
  return { tool, args, env, stdin };
}

/**
 * An env whose PATH finds the stand-ins first.
 * @param {Object<string, Object<string, {status?: number, stdout?: string, stderr?: string, stdin?: boolean}>>} tools -
 *   Each tool's name to its answers by the words a command starts with, the first match winning; any other command
 *   prints nothing and exits 0. `stdin` keeps what the command was sent, for one whose caller ends it
 * @param {{keeps?: string[]}} [options] - The env vars to note the value of on each call ('' for an unset one)
 * @returns {{env: object, ran: function(): string[], calls: function(): Array<{tool: string, args: string[], env: object, stdin: string}>}}
 *   The env, and each command run so far, whole in `calls()`, as one line in `ran()`; a `--version` probe is none
 */
function recordTools(tools, { keeps = [] } = {}) {
  const bin = mkTmp('omega-recorded-tools-');
  const notes = path.join(bin, 'notes');
  for (const [name, answers] of Object.entries(tools)) {
    const arms = Object.entries(answers).map(([words, { status = 0, stdout = '', stderr = '', stdin = false }]) => (
      `  ${quoted(`${words} `)}*) out=${quoted(stdout)} err=${quoted(stderr)} code=${status} reads=${stdin ? 1 : ''};;`
    ));
    fs.writeFileSync(path.join(bin, name), [
      '#!/bin/sh',
      'out= err= code=0 reads=',
      'case "$* " in',
      ...arms,
      '  *) ;;',
      'esac',
      'if [ "$1" != "--version" ]; then',
      // Whole in a file of its own first, so two tools at once never mix their notes
      `  note=${quoted(notes)}.$$`,
      `  { printf '\\036'; printf ${wordOf} ${name} "$@"; ${partEnd}; printf ${wordOf} ${keeps.map((key) => `"\${${key}-}"`).join(' ')}; ${partEnd}; [ -z "$reads" ] || cat; } > "$note"`,
      `  cat "$note" >> ${quoted(notes)}`,
      'fi',
      'printf %s "$out"',
      'printf %s "$err" >&2',
      'exit "$code"',
      '',
    ].join('\n'), { mode: 0o755 });
  }

  const calls = () => (fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8').split(CALL).slice(1).map((note) => readCall(note, keeps)) : []);
  return {
    env: ownEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }),
    calls,
    ran: () => calls().map(({ tool, args }) => [tool, ...args].join(' ')),
  };
}

module.exports = { recordTools, NO_RECORDED_TOOLS, NPM_STAND_IN };
