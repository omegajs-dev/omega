// Main-layer tests for runtime.log per lock mode: the clear-or-keep decision
// (the one lock reader, `singleInstanceOff(config)`, and whether this launch
// holds the lock) and the file transport's line format. The harness booted
// main.js on the default config, which keeps the single-instance lock on.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const LoggerLite = require('../../../dist/lib/logger-lite.js');

const DIST_DIR = path.join(__dirname, '..', '..', '..', 'dist');
const LIB_DIR = path.join(DIST_DIR, 'lib');

// The dist folders the lock-read scan leaves out, relative to dist
const SKIPPED_DIRS = ['vendor', path.join('test', 'fixtures')];

// An inline read of the lock: only the helper's own body may hold one
const INLINE_LOCK_READ = /singleInstance\s*[!=]==?\s*false/g;

// The file line with the lock on: `[<time>] [<level>] <scope> <text>`, no pid
const LOCK_ON_LINE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\] \[info\] /;

// The file line with the lock off: `[<time>] [<level>] [pid <n>] <scope> <text>`;
// electron-log pads after the level to align levels, so the gaps are ` +`
function lockOffLine(pid) {
  return new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}\\.\\d{3}\\] \\[info\\] +\\[pid ${pid}\\] `);
}

// The configs that keep the lock on: only an explicit `false` turns it off
const LOCK_ON_CONFIGS = [
  { protocol: {} },
  { protocol: { singleInstance: true } },
];

// The one `singleInstanceOff` the desktop lib exports, whichever lib file is its
// home; a second distinct function by that name, or an inline lock read anywhere
// else in dist, is a second reader and fails.
function findSingleInstanceOff() {
  const found = new Set();
  for (const name of fs.readdirSync(LIB_DIR)) {
    const file = path.join(LIB_DIR, name);
    if (!name.endsWith('.js') || !fs.readFileSync(file, 'utf8').includes('singleInstanceOff')) continue;
    const mod = require(file);
    if (typeof mod.singleInstanceOff === 'function') found.add(mod.singleInstanceOff);
    if (typeof mod === 'function' && mod.name === 'singleInstanceOff') found.add(mod);
  }
  if (found.size !== 1) {
    throw new Error(`expected ONE singleInstanceOff exported from ${LIB_DIR}, found ${found.size}`);
  }
  const reads = inlineLockReads();
  if (reads.length !== 1) {
    throw new Error(`expected ONE inline lock read (the helper's), found ${reads.length}: ${reads.join(', ')}`);
  }
  return [...found][0];
}

// Every `<file>:<n>` in dist holding an inline lock read: the vendored packages and
// the bundled fixture app (a boot run stages its build and links inside it) are
// skipped, and a link is never followed, since a recursive readdir loops through one.
function inlineLockReads(rel = '') {
  const reads = [];
  for (const entry of fs.readdirSync(path.join(DIST_DIR, rel), { withFileTypes: true })) {
    const child = path.join(rel, entry.name);
    if (entry.isDirectory() && !SKIPPED_DIRS.includes(child)) reads.push(...inlineLockReads(child));
    if (!entry.isFile() || !child.endsWith('.js')) continue;
    const count = (fs.readFileSync(path.join(DIST_DIR, child), 'utf8').match(INLINE_LOCK_READ) || []).length;
    if (count) reads.push(`${child}:${count}`);
  }
  return reads;
}

// Every runtime.log line holding `marker`, read after writing it through LoggerLite
function writeAndRead(marker) {
  new LoggerLite('runtime-log-test').log(marker);
  return fs.readFileSync(LoggerLite.getLogFilePath(), 'utf8')
    .split('\n')
    .filter((line) => line.includes(marker));
}

// Stands in for an earlier launch: a line already in runtime.log, then this
// process's boot point recorded after it, as a fresh launch's transport records it
function earlierLaunch() {
  const marker = `earlier-launch-marker-${Date.now()}`;
  fs.appendFileSync(LoggerLite.getLogFilePath(), `${marker}\n`);
  LoggerLite._internals.recordBootSize();
  return marker;
}

describe('runtime.log per lock mode (main)', () => {
  inApp('main', ({ test, omega }) => {
    test('lock on: the boot cleared runtime.log, so its first line is this process\'s init line', () => {
      const singleInstanceOff = findSingleInstanceOff();
      const harness = singleInstanceOff(omega.config);
      const lockOn = LOCK_ON_CONFIGS.map((config) => singleInstanceOff(config));

      const firstLine = fs.readFileSync(LoggerLite.getLogFilePath(), 'utf8').split('\n')[0];
      return { harness, lockOn, firstLine, pid: process.pid };
    }, ({ harness, lockOn, firstLine, pid }) => {
      assert.strictEqual(harness, false, 'the harness config');
      LOCK_ON_CONFIGS.forEach((config, index) => {
        assert.strictEqual(lockOn[index], false, JSON.stringify(config));
      });
      assert.ok(firstLine.includes('Initializing @omega.js/desktop (main)...'), `expected ${JSON.stringify(firstLine)} to include ${JSON.stringify('Initializing @omega.js/desktop (main)...')}`);
      assert.ok(firstLine.includes(`pid=${pid} `), `expected ${JSON.stringify(firstLine)} to include "pid=${pid} "`);
    });

    test('lock off: the clear keeps another launch\'s lines', () => {
      const singleInstanceOff = findSingleInstanceOff();
      const lockOff = singleInstanceOff({ protocol: { singleInstance: false } });

      const earlier = earlierLaunch();
      LoggerLite.setSingleInstanceOff(true);
      try {
        LoggerLite.clearEarlierLaunches(true);
        return { lockOff, kept: fs.readFileSync(LoggerLite.getLogFilePath(), 'utf8').includes(earlier) };
      } finally {
        LoggerLite.setSingleInstanceOff(false);
      }
    }, ({ lockOff, kept }) => {
      assert.strictEqual(lockOff, true);
      assert.ok(kept);
    });

    test('lock on, not held (a duplicate launch): the clear leaves the running copy\'s lines', () => {
      const earlier = earlierLaunch();
      LoggerLite.clearEarlierLaunches(false);
      return { earlier, log: fs.readFileSync(LoggerLite.getLogFilePath(), 'utf8') };
    }, ({ earlier, log }) => assert.ok(log.includes(earlier), `expected ${JSON.stringify(log)} to include ${JSON.stringify(earlier)}`));

    test('lock on and held: the clear drops earlier launches\' lines and keeps this launch\'s own', () => {
      const earlier = earlierLaunch();
      const own = `own-launch-marker-${Date.now()}`;
      new LoggerLite('runtime-log-test').log(own);
      LoggerLite.clearEarlierLaunches(true);

      const lines = fs.readFileSync(LoggerLite.getLogFilePath(), 'utf8').split('\n');
      return { earlier, own, lines };
    }, ({ earlier, own, lines }) => {
      assert.ok(!lines.join('\n').includes(earlier), `expected ${JSON.stringify(lines)} not to include ${JSON.stringify(earlier)}`);
      assert.ok(lines[0].includes(own), `expected ${JSON.stringify(lines[0])} to include ${JSON.stringify(own)}`);
    });

    test('lock off: every file line carries [pid <process.pid>] after the level', () => {
      LoggerLite.setSingleInstanceOff(true);
      try {
        const lines = writeAndRead(`lock-off-marker-${Date.now()}`);
        return { lines, pid: process.pid };
      } finally {
        LoggerLite.setSingleInstanceOff(false);
      }
    }, ({ lines, pid }) => {
      assert.strictEqual(lines.length, 1);
      assert.match(lines[0], lockOffLine(pid));
    });

    test('lock on: a file line carries no pid', () => {
      const lines = writeAndRead(`lock-on-marker-${Date.now()}`);
      return { lines };
    }, ({ lines }) => {
      assert.strictEqual(lines.length, 1);
      assert.match(lines[0], LOCK_ON_LINE);
      assert.ok(!lines[0].includes('[pid '), `expected ${JSON.stringify(lines[0])} not to include ${JSON.stringify('[pid ')}`);
    });
  });
});
