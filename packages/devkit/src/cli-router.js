// createCliRouter(config) — the shared OMEGA framework CLI dispatcher.
//
// Every framework bin parses argv (src/argv.js) and hands the result to a Main class
// whose process() resolves a command name and runs commands/<name>.js from the
// framework's dist; this is the single implementation. @omega.js/backend's CLI is a different
// design (colon-style utility commands dispatching stateful command classes)
// and does not use this.
//
// Resolution order:
//   1. Positional command (`mgr build`) — matched against command names and
//      their aliases; unknown names pass through as-is (missing file = error).
//   2. Flag-style alias (`mgr --build`, `mgr -b`) — first alias-table hit wins.
//   3. The default command (OMEGA convention: help — `setup` is retired,
//      #675, and every verb runs its own local scaffold).
//
// dotenv loading and any process-env fixups (e.g. desktop's ELECTRON_RUN_AS_NODE
// strip) stay in the framework's cli.js/bin — they're framework concerns, not
// dispatch.

const path = require('path');
const jetpack = require('fs-jetpack');

/**
 * Build a framework CLI Main class.
 *
 * @param {object} config
 * @param {string} config.commandsDir - Absolute directory of command modules — <name>.js exporting `async (options) => {}`
 * @param {Object<string, string[]>} [config.aliases] - Command name → positional/flag aliases (e.g. `{ install: ['-i', 'i', '--install'] }`)
 * @param {string} [config.defaultCommand='help'] - Command used when no positional or flag alias matches
 * @param {Function} [config.fallback] - `(command) => handler|null`: the handler for a command with no file, else null for the unknown answer
 * @returns {Function} Main class: bins do `new Main(argv)` then `await main.process(argv)`,
 *   which answers the exit code; the bin entry alone sets it on the process
 */
function createCliRouter(config) {
  config = config || {};

  const commandsDir = config.commandsDir;
  const aliases = config.aliases || {};
  const defaultCommand = config.defaultCommand || 'help';
  const fallback = config.fallback || null;

  if (!commandsDir) {
    throw new Error('[devkit cli-router] commandsDir is required');
  }

  // Resolve command name from positional args or flag-style aliases
  function resolveCommand(options) {
    // `--help`/`-h` route to the built-in help FIRST — before positionals, so
    // `omega deploy --help` prints help instead of RUNNING deploy, and never
    // the default command (the old fallthrough ran setup/manage on a help
    // request). No parse may claim `--help` for itself: the flag has to reach
    // the router.
    if (options.help || options.h) {
      return 'help';
    }

    // Check if a command was explicitly passed via positional argument
    if (options._.length > 0) {
      const command = options._[0];
      for (const [key, names] of Object.entries(aliases)) {
        if (command === key || names.includes(command)) {
          return key;
        }
      }
      return command; // If not found in aliases, return as-is
    }

    // Check if any alias was passed as a flag (e.g., -v)
    for (const [key, names] of Object.entries(aliases)) {
      for (const alias of names) {
        if (options[alias.replace(/^-+/, '')]) { // Remove leading `-`
          return key;
        }
      }
    }

    return defaultCommand; // Fallback to default if no match is found
  }

  // Command names = the dispatchable surface: commands/<name>.js files.
  function listCommands() {
    return (jetpack.list(commandsDir) || [])
      .filter((f) => f.endsWith('.js'))
      .map((f) => f.replace(/\.js$/, ''))
      .sort();
  }

  // Built-in help — generated from the alias table + the commands directory so
  // it can never drift from what actually dispatches. A framework can override
  // it by shipping its own commands/help.js.
  function printHelp() {
    const lines = listCommands().map((name) => {
      const parts = [`  ${name}`];
      const aliasNames = (aliases[name] || []).join(', ');
      if (aliasNames) parts.push(`(${aliasNames})`);
      if (name === defaultCommand) parts.push('[default]');
      return parts.join(' ');
    });
    console.log(`Usage: omega <command> [options]\n\nCommands:\n${lines.join('\n')}`);
  }

  // Main Function
  function Main() {}

  // Expose the resolved dispatch table for introspection — framework structure
  // tests verify every aliased command has a command file without scraping
  // the cli.js source.
  Main.config = { commandsDir, aliases, defaultCommand };

  // Answers the exit code: the command's returned number, else 0; 1 for an unknown command or a throw
  Main.prototype.process = async function (options) {
    // Fix options
    options = options || {};
    options._ = options._ || [];

    // Determine the command (use default if not provided)
    const command = resolveCommand(options);

    // Get the command file path
    const commandFile = path.join(commandsDir, `${command}.js`);
    const exists = jetpack.exists(commandFile);

    // Built-in help (a framework's own commands/help.js would have won above)
    if (!exists && command === 'help') {
      printHelp();
      return 0;
    }

    // A router can own verbs it keeps no file for; a null handler is the unknown answer
    const handler = !exists && fallback ? fallback(command) : null;

    if (!exists && !handler) {
      // Unknown command: name the valid surface and fail loud — the old path
      // threw a doubled "Error executing… Error: Command…" with no listing.
      // An empty listing means the dist itself is broken, not a typo — say so.
      const available = listCommands();
      if (available.length === 0) {
        console.error(`No commands found in ${commandsDir} — the framework dist is missing or broken (rebuild/reinstall it).`);
      } else {
        console.error(`Unknown command "${command}". Available: ${available.join(', ')}`);
      }
      return 1;
    }

    try {
      // Execute the command
      const Command = handler || require(commandFile);
      const code = await Command(options);
      return typeof code === 'number' ? code : 0;
    } catch (e) {
      // A stopped run ended what it started and cleaned up on the way here: its code is the whole answer
      if (e && e.stopped) return e.exitCode;
      // The command's own error is the only surface — no wrapper prefix, no
      // rethrow (which double-printed via the unhandled-rejection handler).
      // A crafted refusal (devkit scaffold-guard.js) prints its message alone:
      // the stack belongs to a bug, and a refusal is not one (#706).
      console.error(e && e.refusal ? e.message : (e.stack || String(e)));
      return 1;
    }
  };

  return Main;
}

module.exports = { createCliRouter };
