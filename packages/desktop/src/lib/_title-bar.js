// Title bar modes: the one home of the words a window's `titleBar` takes, and of the
// switch that tells the window's page its mode. The window manager adds the switch to
// the page's argv; the preload reads it back to stamp `<html data-title-bar>`.

const SWITCH = '--omega-title-bar=';

const TITLE_BAR_MODES = Object.freeze(['inset', 'native']);

/**
 * The switch that hands a window's page its title bar mode.
 * @param {string} mode - one of TITLE_BAR_MODES.
 * @returns {string} `--omega-title-bar=<mode>`.
 */
function titleBarArg(mode) {
  return `${SWITCH}${mode}`;
}

/**
 * The mode the title bar switch in `argv` names.
 * @param {string[]} argv - a process's arguments.
 * @returns {string|null} the mode, or null when no switch is there.
 */
function titleBarFrom(argv) {
  const arg = argv.find((entry) => entry.startsWith(SWITCH));
  return arg ? arg.slice(SWITCH.length) : null;
}

module.exports = { TITLE_BAR_MODES, titleBarArg, titleBarFrom };
