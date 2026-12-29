/**
 * Interactive terminal flows: browser-open and wait/poll loops, TTY-safe like
 * prompt.js. Without a TTY nothing prompts and nothing draws: openBrowserAndPoll
 * prints the URL and skips, pollWithSpinner says once what it waits for and polls
 * quietly (or skips when manualOnly), withSpinner prints one line.
 *
 * Streams ride prompt.js's setPromptStreams, and the browser opens through
 * prompt.js's openOrPrint. Each flow takes `env` (default `process.env`) in its options.
 */
const readline = require('node:readline');
const chalk = require('chalk').default;
const { input, isInteractive, getPromptStreams, enterToOpenMessage, openOrPrint } = require('./prompt.js');

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/**
 * Run an async function with a live spinner (one static line without a TTY).
 *
 * @param {string} message - Message to display while waiting
 * @param {Function} fn - Async function to execute
 * @param {Object} [options]
 * @param {string} [options.indent] - Indentation prefix
 * @param {Object} [options.env] - What isInteractive reads (default: process.env)
 * @returns {any} - Result of fn()
 */
async function withSpinner(message, fn, options = {}) {
  const { indent = '      ', env } = options;
  const { output } = getPromptStreams();

  if (!isInteractive({ env })) {
    output.write(`${indent}${message}...\n`);
    return fn();
  }

  let spinnerIndex = 0;
  const startTime = Date.now();

  const interval = setInterval(() => {
    const frame = SPINNER_FRAMES[spinnerIndex % SPINNER_FRAMES.length];
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    output.write(`\r${indent}${frame} ${message}... (${elapsed}s)`);
    spinnerIndex++;
  }, 100);

  try {
    return await fn();
  } finally {
    clearInterval(interval);
    output.write(`\r${' '.repeat(70)}\r`);
  }
}

/**
 * Poll until a condition is met, with a spinner and keyboard controls (ENTER = check
 * now, or "I'm done" when manualOnly; S = skip waiting). Without a TTY: see the header.
 * @param {Object} options
 * @param {Function} options.check - Async () => { done: boolean, result?: any, error?: string }
 * @param {number} [options.intervalMs] - Interval between checks (default: 10000)
 * @param {number} [options.limitMs] - How long to go on checking (default: until it is met, or skipped)
 * @param {string} [options.message] - Message to display while waiting, after `options.indent`
 * @param {boolean} [options.manualOnly] - No API check available; just wait for ENTER
 * @param {Object} [options.env] - What isInteractive reads (default: process.env)
 * @returns {Promise<{ success: boolean, result?: any, error?: string, skipped?: boolean }>}
 */
async function pollWithSpinner(options) {
  const {
    check,
    intervalMs = 10000,
    message = 'Waiting',
    indent = '        ',
    manualOnly = false,
    limitMs = Infinity,
    env,
  } = options;

  const { input, output } = getPromptStreams();

  const deadline = Date.now() + limitMs;
  const minutes = Math.round(limitMs / 60000);
  // The last look falls on the limit itself, however long the interval is
  const untilNextLook = () => Math.min(intervalMs, deadline - Date.now());
  const isOver = () => Date.now() >= deadline;
  const notReady = () => ({ success: false, error: `not ready after ${minutes} minutes` });

  // Non-interactive: no keys, no spinner
  if (!isInteractive({ env })) {
    if (manualOnly) {
      output.write(`${indent}${chalk.dim('⊘ Non-interactive — cannot wait for manual confirmation')}\n`);
      return { success: false, skipped: true };
    }

    const until = limitMs === Infinity ? '' : `, for up to ${minutes} minutes`;
    output.write(`${indent}${message}... ${chalk.dim(`(checking every ${Math.round(intervalMs / 1000)}s${until})`)}\n`);
    while (true) {
      try {
        const result = await check();
        if (result.done) {
          if (result.error) {
            return { success: false, error: result.error };
          }
          return { success: true, result: result.result };
        }
      } catch (error) {
        return { success: false, error: error.message };
      }
      if (isOver()) return notReady();
      await new Promise((resolve) => setTimeout(resolve, untilNextLook()));
    }
  }

  output.write(`\n${indent}${chalk.dim(`(enter)=${manualOnly ? 'done' : 'check now'}, (s)=skip`)}\n\n`);

  let spinnerIndex = 0;
  let lastCheck = Date.now();
  let checkNow = false;
  let skip = false;

  // Keyboard input on the effective stream (fake TTYs in tests lack
  // setRawMode — a stream-level capability, not something we own)
  readline.emitKeypressEvents(input);
  input.setRawMode?.(true);
  input.resume();

  const keypressHandler = (ch, key) => {
    if (key?.name === 'return') {
      checkNow = true;
    } else if (ch?.toLowerCase() === 's') {
      skip = true;
    } else if (key?.ctrl && key?.name === 'c') {
      process.exit();
    }
  };
  input.on('keypress', keypressHandler);

  const startTime = Date.now();
  const spinnerInterval = setInterval(() => {
    const frame = SPINNER_FRAMES[spinnerIndex % SPINNER_FRAMES.length];
    if (manualOnly) {
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      output.write(`\r${indent}${frame} ${message}... (${elapsed}s)`);
    } else {
      const elapsed = Math.floor((Date.now() - lastCheck) / 1000);
      const remaining = Math.max(0, intervalMs / 1000 - elapsed);
      output.write(`\r${indent}${frame} ${message}... (${remaining}s)`);
    }
    spinnerIndex++;
  }, 100);

  const cleanup = () => {
    clearInterval(spinnerInterval);
    output.write(`\r${' '.repeat(70)}\r`);
    // Only remove OUR keypress listener (inquirer manages its own)
    input.removeListener('keypress', keypressHandler);
    input.setRawMode?.(false);
    input.pause();
  };

  try {
    while (true) {
      if (skip) {
        cleanup();
        return { success: false, skipped: true };
      }

      // In manual mode, ENTER means "I'm done" — success immediately
      if (manualOnly && checkNow) {
        cleanup();
        return { success: true };
      }

      if (!manualOnly) {
        try {
          const result = await check();
          if (result.done) {
            cleanup();
            if (result.error) {
              return { success: false, error: result.error };
            }
            return { success: true, result: result.result };
          }
        } catch (error) {
          cleanup();
          return { success: false, error: error.message };
        }
      }

      if (isOver()) {
        cleanup();
        return notReady();
      }

      // Wait for the next interval, or until a key cuts it short
      lastCheck = Date.now();
      checkNow = false;

      await new Promise((resolve) => {
        let timer = null;
        const keyPoll = setInterval(() => {
          if (checkNow || skip) {
            clearInterval(keyPoll);
            clearTimeout(timer);
            resolve();
          }
        }, 100);
        // In manual mode there's no auto-check — only user input resolves
        if (!manualOnly) {
          timer = setTimeout(() => {
            clearInterval(keyPoll);
            resolve();
          }, untilNextLook());
        }
      });
    }
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * Print instructions + a URL, open the browser (Enter-gated), and poll until the
 * condition is met. A step is skipped at the poll via (s), never by declining the open.
 * @param {Object} options - `check`, `intervalMs`, `indent`, `manualOnly` and `env` as pollWithSpinner takes them
 * @param {string} options.url - URL to open
 * @param {string} options.promptMessage - What needs to be done there
 * @param {string} [options.label] - What the Enter gate calls the page
 * @param {string} options.waitMessage - Message shown while polling
 * @returns {Promise<{ success: boolean, result?: any, error?: string, skipped?: boolean }>}
 */
async function openBrowserAndPoll(options) {
  const {
    url,
    promptMessage,
    label = 'this page',
    waitMessage,
    check,
    intervalMs = 10000,
    indent = '        ',
    manualOnly = false,
    env,
  } = options;

  const { output } = getPromptStreams();

  output.write(`\n${indent}${promptMessage}\n${indent}URL: ${chalk.cyan(url)}\n\n`);

  if (!isInteractive({ env })) {
    output.write(`${indent}${chalk.dim('⊘ Non-interactive — skipping browser open + poll')}\n`);
    return { success: false, skipped: true };
  }

  await input({ message: enterToOpenMessage(label), env });

  await openOrPrint(url, { env, write: (line) => output.write(`${line}\n`), indent });

  return pollWithSpinner({
    check,
    intervalMs,
    message: waitMessage,
    indent,
    manualOnly,
    env,
  });
}

module.exports = {
  withSpinner,
  pollWithSpinner,
  openBrowserAndPoll,
};
