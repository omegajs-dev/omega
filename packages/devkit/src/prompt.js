/**
 * TTY-safe interactive prompts: the one wrapper every OMEGA package uses instead of
 * importing @inquirer/prompts directly.
 *
 * With no TTY, input/select/checkbox THROW instead of hanging forever, and confirm
 * returns its default unless the call passes { required: true }: a destructive or
 * critical confirmation must never be auto-accepted. A caller with a non-prompting
 * fallback gates on isInteractive(). Each takes `env`, default `process.env`, in its options.
 *
 * Test seam: setPromptStreams({ input, output }) routes the REAL inquirer prompts
 * through the given streams; an input with isTTY = true counts as interactive.
 */
const { input: _input, select: _select, checkbox: _checkbox, confirm: _confirm, password: _password } = require('@inquirer/prompts');
const opener = require('./open.js');

let _streams = null;

/**
 * Route prompts through the given { input, output } streams (test seam).
 * Pass null to restore process stdio.
 */
function setPromptStreams(streams) {
  _streams = streams || null;
}

function effectiveInput() {
  return _streams?.input || process.stdin;
}

/**
 * Whether prompts can run: the effective input stream is a TTY, unless
 * OMEGA_NON_INTERACTIVE=1 forces headless (the pipeline command sets it so
 * a child run can never prompt, whatever terminal the parent holds).
 * @param {object} [options]
 * @param {object} [options.env] - The environment that names it (default: process.env).
 * @returns {boolean}
 */
function isInteractive({ env = process.env } = {}) {
  if (env.OMEGA_NON_INTERACTIVE === '1') {
    return false;
  }
  return Boolean(effectiveInput().isTTY);
}

/**
 * The effective { input, output } streams prompts run on (the test seam
 * when set, process stdio otherwise). Flow helpers (flows.js) read
 * keypresses and draw spinners on these so the same fake-stream harness
 * drives them.
 */
function getPromptStreams() {
  return {
    input: effectiveInput(),
    output: _streams?.output || process.stdout,
  };
}

function assertInteractive({ env }) {
  if (!isInteractive({ env })) {
    throw new Error(
      'Interactive prompt blocked: no TTY available. '
      + 'Run in an interactive terminal to fill in missing config.',
    );
  }
}

/**
 * Text input. Throws without a TTY.
 */
function input({ env, ...opts } = {}) {
  assertInteractive({ env });
  return _input(opts, _streams || undefined);
}

/**
 * Masked secret input (echoes nothing). Throws without a TTY.
 */
function password({ env, ...opts } = {}) {
  assertInteractive({ env });
  return _password(opts, _streams || undefined);
}

/**
 * Single-choice list. Throws without a TTY.
 */
function select({ env, ...opts } = {}) {
  assertInteractive({ env });
  return _select(opts, _streams || undefined);
}

/**
 * Multi-choice list. Throws without a TTY.
 */
function checkbox({ env, ...opts } = {}) {
  assertInteractive({ env });
  return _checkbox(opts, _streams || undefined);
}

/**
 * Yes/no confirmation. Without a TTY, non-required confirms auto-return
 * their default value; pass { required: true } for confirmations that must
 * never be auto-accepted (those throw instead).
 */
function confirm({ env, ...opts } = {}) {
  if (!isInteractive({ env }) && !opts.required) {
    return Promise.resolve(opts.default ?? true);
  }

  assertInteractive({ env });
  return _confirm(opts, _streams || undefined);
}

/**
 * The ONE wording for the Enter gate in front of every browser open:
 * pressEnterToOpen and flows.openBrowserAndPoll both speak it, so every
 * URL ask in the walkthrough is synonymous.
 */
function enterToOpenMessage(label = 'this page') {
  return `Press Enter to open ${label} in your browser...`;
}

/**
 * The ONE line printed when no opener could be started, by every step that opens a
 * page or a file: plain, after the step's own indent, naming no program, the target
 * on it so the user can open it.
 * @param {string} target - The address or file nothing could open.
 */
function noOpenerMessage(target) {
  return `(couldn't open it) open it yourself: ${target}`;
}

/**
 * Open a page or a file with the system's opener, or write the noOpenerMessage line
 * when none could start.
 * @param {string} target - The address or file to open.
 * @param {object} options
 * @param {object} [options.env] - The opener's environment (default: process.env).
 * @param {function(string): void} options.write - Writes one line.
 * @param {string} options.indent - Leads the line.
 * @returns {Promise<boolean>} Whether an opener started.
 */
async function openOrPrint(target, { env, write, indent }) {
  const opened = await opener.openExternal(target, { env });
  if (!opened) {
    write(`${indent}${noOpenerMessage(target)}`);
  }
  return opened;
}

/**
 * The onboarding walkthrough pattern (omega-manager convention): "Press
 * Enter to open <label> in your browser". Interactive: waits for Enter and
 * opens the URL, answering whether a browser started (when none could, it
 * says so and the command goes on). Non-interactive: prints the URL and
 * returns false. The URL is always printed: terminals with link support stay clickable.
 */
async function pressEnterToOpen(url, label = 'this page', { env } = {}) {
  const output = _streams?.output || process.stdout;
  output.write(`      → ${url}\n`);

  if (!isInteractive({ env })) {
    return false;
  }

  await _input({ message: enterToOpenMessage(label) }, _streams || undefined);
  return openOrPrint(url, { env, write: (line) => output.write(`${line}\n`), indent: '      ' });
}

module.exports = {
  isInteractive,
  getPromptStreams,
  input,
  password,
  select,
  checkbox,
  confirm,
  setPromptStreams,
  enterToOpenMessage,
  openOrPrint,
  pressEnterToOpen,
};
