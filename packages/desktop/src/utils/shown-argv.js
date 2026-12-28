// shown-argv: the ONE home of how a log names the arguments of a launch. An app names the
// flags whose value is private under `startup.privateFlags` (docs/desktop/logging.md). Only
// the line changes: the arguments themselves stay whole.

const { shownLink } = require('@omega.js/client/modules/shown-link.js');

const HIDDEN = '***';

/**
 * The arguments of a launch as one JSON text, ready for a log line: `***` for the value of
 * a private flag, wherever it stands, and a link up to its `?` or `#`.
 * @param {string[]} argv - the arguments the line holds.
 * @param {object} config - the app's resolved config.
 * @param {string[]} [from] - the start line as it was typed, when `argv` holds it in another
 *   order: only there does a value stand behind its flag.
 * @returns {string}
 */
function shownArgv(argv, config, from = argv) {
  // A boot writes its first line ahead of the config check, so a value that is no list,
  // which that check names, must not throw here
  const flags = [].concat(config.startup?.privateFlags ?? []);
  const nameOf = (arg) => arg.split('=', 1)[0];

  const values = new Set();
  from.forEach((arg, index) => {
    const name = nameOf(arg);
    if (!isPrivate(name, flags)) return;
    const next = from[index + 1];
    if (name !== arg) {
      values.add(arg.slice(name.length + 1));
    } else if (next !== undefined && !next.startsWith('--')) {
      values.add(next);
    }
  });

  return JSON.stringify(argv.map((arg) => {
    if (values.has(arg)) return HIDDEN;
    const name = nameOf(arg);
    return name !== arg && isPrivate(name, flags) ? `${name}=${HIDDEN}` : shownLink(arg);
  }));
}

// Whatever its case: on Windows Chromium writes the flags of a second launch again in small letters
function isPrivate(name, flags) {
  return flags.some((flag) => String(flag).toLowerCase() === name.toLowerCase());
}

module.exports = { shownArgv };
