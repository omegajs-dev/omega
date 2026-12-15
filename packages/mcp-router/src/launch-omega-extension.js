#!/usr/bin/env node
/**
 * The `omega-extension` upstream's launcher.
 *
 * The extension MCP server ships INSIDE this package, at
 * `servers/omega-extension/index.js`, and everything it imports (the MCP SDK,
 * `ws`) is a dependency of this package. So there is nothing to resolve: the
 * launcher runs it on this node with stdio forwarded to the router.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { log } = require('./lib/log.js');

const SERVER = path.join(__dirname, '..', 'servers', 'omega-extension', 'index.js');

/**
 * Run the server on this node and end as it ends.
 *
 * @returns {void}
 */
function main() {
  // The only way this misses is a broken install of this package, so it says so
  // rather than pointing at anything the user could install.
  if (!fs.existsSync(SERVER)) {
    log('fatal', `${SERVER} is missing: @omega.js/mcp-router ships the omega-extension server itself, so this install is incomplete.`);
    process.exit(1);
  }

  const child = spawn(process.execPath, [SERVER], { stdio: 'inherit' });
  child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0));
}

module.exports = { SERVER };

if (require.main === module) main();
