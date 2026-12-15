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
 * Launch the OS browser for a URL. Dependency-free `open`: darwin `open`,
 * win32 `start`, else `xdg-open`. Fire-and-forget; failures are the
 * caller's printed-URL fallback. Exposed for tests (openCommand).
 */
function openCommand() {
  if (process.platform === 'darwin') {
    return 'open';
  }
  if (process.platform === 'win32') {
    return 'start';
  }
  return 'xdg-open';
}

function openInBrowser(url, { env = process.env } = {}) {
  const { spawn } = require('node:child_process');
  try {
    const child = spawn(openCommand(), [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32', env });
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * The ONE wording for the Enter gate in front of every browser open —
 * pressEnterToOpen and flows.openBrowserAndPoll both speak it, so every
 * URL ask in the walkthrough is synonymous.
 */
function enterToOpenMessage(label = 'this page') {
  return `Press Enter to open ${label} in your browser...`;
}

/**
 * The onboarding walkthrough pattern (omega-manager convention): "Press
 * Enter to open <label> in your browser". Interactive: waits for Enter,
 * opens the URL, returns true. Non-interactive: prints the URL and returns
 * false so callers know the human never saw a browser. The URL is always
 * printed either way — terminals with link support stay clickable.
 */
async function pressEnterToOpen(url, label = 'this page', { env } = {}) {
  const output = _streams?.output || process.stdout;
  output.write(`      → ${url}\n`);

  if (!isInteractive({ env })) {
    return false;
  }

  await _input({ message: enterToOpenMessage(label) }, _streams || undefined);
  // Via module.exports so tests can stub the actual browser launch
  module.exports.openInBrowser(url, { env });
  return true;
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
  pressEnterToOpen,
  openInBrowser,
  openCommand,
};
