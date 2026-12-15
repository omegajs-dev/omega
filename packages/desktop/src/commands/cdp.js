// `npx omega cdp <subcommand>`: drive the RUNNING dev app over the Chrome DevTools Protocol.
// A pinned port in an npm script goes in `--port`, which wins over OMEGA_CDP_PORT: a
// `cross-env` prefix strips the inner quotes of an eval expression.
// The reference: docs/desktop/cdp-debugging.md.

const path = require('path');

const SUBCOMMANDS = ['status', 'eval', 'shot', 'capture', 'theme', 'relaunch', 'quit'];

const USAGE = [
  'Usage: npx omega cdp <subcommand> [--port <n>]   (port default: OMEGA_CDP_PORT or 9222)',
  '  status                       app up? targets, window rect, theme',
  "  eval <match> '<expr>'        evaluate JS in the matched webContents",
  '  shot <match> <out.png>       per-renderer screenshot',
  '  capture <out.png>            composited window capture (macOS)',
  '  theme <dark|light|system>    flip the live theme',
  '  relaunch                     quit → npm start → wait for boot',
  '  quit                         quit + wait for the app and what started it to end',
].join('\n');

module.exports = async function (options) {
  options = { ...options, _: options?._ || [], env: options?.env || process.env };

  const sub = options._[1];
  if (!sub || !SUBCOMMANDS.includes(sub)) {
    console.error(USAGE);
    throw new Error(sub ? `Unknown cdp subcommand "${sub}"` : 'Missing cdp subcommand');
  }

  // --port overrides OMEGA_CDP_PORT for this invocation (client.js reads the env).
  if (options.port) {
    options.env.OMEGA_CDP_PORT = String(options.port);
  }

  const handler = require(path.join(__dirname, 'cdp', `${sub}.js`));
  return handler(options);
};
