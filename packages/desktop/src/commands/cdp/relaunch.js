// `npx omega cdp relaunch`: quit, rebuild, boot in one command, since `npm start`
// has NO watch. macOS only (the quit step uses osascript).
//
// "Booted" = a page target matching the ready signal exists: the main window's
// document, or config `cdp.readySignal` (a URL substring) for an app whose boot
// completes after first paint. The spawned `npm start` is detached and keeps
// running after this exits.

const { spawn } = require('child_process');
const { shownPath } = require('@omega.js/devkit/typed-path');
const client = require('./client');
const { quitAndDrain } = require('./quit');

const build = require('../../build.js');

// Where the spawned `npm start` tees its run, from the target's root.
const DEV_LOG = 'logs/dev.log';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForBoot(matcher, { env }) {
  // Build + boot: electron's own startup takes the bulk of it. Generous ceiling.
  for (let i = 0; i < 120; i++) {
    await sleep(2000);
    if (!await client.portUp({ env })) {
      continue;
    }
    const pages = await client.targets({ env }).catch(() => []);
    if (client.pickTarget(pages, matcher)) {
      return;
    }
  }
  throw new Error(`boot timeout: check ${shownPath(DEV_LOG, { env })}`);
}

module.exports = async function ({ env = process.env } = {}) {
  const config = build.getConfig({ env });

  const wasRunning = await quitAndDrain(client.appNames(config), { env });
  console.log(wasRunning ? 'quit running app' : 'app was not running');

  const child = spawn('npm', ['start'], {
    cwd: process.cwd(),
    env: { ...env, OMEGA_CDP_PORT: String(client.port({ env })) },
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  const matcher = client.readyMatcher(config);
  console.log(`building + booting (${shownPath(DEV_LOG, { env })})…`);
  await waitForBoot(matcher, { env });
  console.log(`booted: CDP on ${client.port({ env })}, ready ("${matcher}" target up)`);
};
