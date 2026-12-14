// `npx omega cdp quit`: quit the running dev app and WAIT until the app and the
// command that started it have both ended, so it's safe to run `npx omega test`
// the moment this returns. Port-down alone is NOT that signal: the chain takes
// a few more seconds to flush, and a test run started inside that window gets
// contaminated (slow polls, flaky boot suites).
//
// macOS only (osascript).

const { execFileSync } = require('child_process');
const { readProcessTable, readProcessGroups, readProcessStart, descendantsOf } = require('@omega.js/devkit/process-tree');
const { readPortHolders } = require('@omega.js/devkit/port-holders');
const client = require('./client');

const build = require('../../build.js');

// How long the app's processes get to end once its port is down.
const DRAIN_LIMIT_MS = 15000;
const POLL_INTERVAL_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function portUp() {
  const response = await fetch(`http://127.0.0.1:${client.port()}/json/version`).catch(() => null);
  return Boolean(response && response.ok);
}

// Every process above `pid` in one snapshot, the nearest first.
function ancestorsOf(rows, pid) {
  const parents = new Map(rows.map((row) => [row.pid, row.ppid]));
  const found = [];
  for (let parent = parents.get(pid); parents.has(parent) && !found.includes(parent); parent = parents.get(parent)) {
    found.push(parent);
  }
  return found;
}

/**
 * The running app's processes: the one holding the debug port, everything under
 * it, and the parents that started it, which share its process group. Whatever
 * also started this command is left out: a shell that ran both never ends.
 * @param {number} port - The app's debug port.
 * @returns {Array<{pid: number, command: string, start: string}>} `start` tells a process from a later one given its pid.
 */
function appProcesses(port) {
  const holders = readPortHolders(port);
  const rows = readProcessTable();
  const groups = readProcessGroups();
  const ours = new Set([process.pid, ...ancestorsOf(rows, process.pid)]);

  const pids = new Set(holders.flatMap((holder) => {
    // A holder that has ended has no group, and neither does any other ended process
    const group = groups.get(holder);
    const starters = ancestorsOf(rows, holder).filter((pid) => group !== undefined && groups.get(pid) === group);
    return [holder, ...starters, ...descendantsOf(rows, holder)];
  }));

  return rows
    .filter((row) => pids.has(row.pid) && !ours.has(row.pid))
    .map(({ pid, command }) => ({ pid, command, start: readProcessStart(pid) }))
    .filter(({ start }) => start !== null);
}

// True when an app was running and has been quit; false when nothing was up.
async function quitAndDrain(names, { limit = DRAIN_LIMIT_MS } = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('mgr cdp quit/relaunch is macOS-only (osascript)');
  }

  if (!await portUp()) {
    return false;
  }

  // Read while the app is up: once it ends, nothing leads from it to what started it.
  let running = appProcesses(client.port());
  if (running.length === 0) {
    throw new Error(`could not find the process on the CDP port ${client.port()}, so its end cannot be waited for`);
  }

  // Real app quit (before-quit handlers run).
  let lastError = null;
  for (const name of names) {
    try {
      execFileSync('osascript', ['-e', `tell application "${name}" to quit`]);
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) {
    throw new Error(`could not quit the app (tried: ${names.join(', ')}): ${lastError.message}`);
  }

  for (let i = 0; i < 30; i++) {
    if (!await portUp()) {
      break;
    }
    await sleep(POLL_INTERVAL_MS);
    if (i === 29) {
      throw new Error('app did not release the CDP port after quit');
    }
  }

  // Port-down is not the processes' end: wait for each of them before returning.
  const stillRunning = () => running.filter(({ pid, start }) => readProcessStart(pid) === start);
  const deadline = Date.now() + limit;
  running = stillRunning();
  while (running.length > 0 && Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    running = stillRunning();
  }
  if (running.length > 0) {
    console.warn(`warning: still running, wait for them to end before running tests:\n${running.map(({ pid, command }) => `  ${pid} ${command}`).join('\n')}`);
  }
  return true;
}

module.exports = async function (options) {
  const wasRunning = await quitAndDrain(client.appNames(build.getConfig()));
  console.log(wasRunning ? 'quit running app' : 'app was not running');
};

module.exports.quitAndDrain = quitAndDrain;
module.exports.appProcesses = appProcesses;
