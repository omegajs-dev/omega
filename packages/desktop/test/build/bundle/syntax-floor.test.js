// The syntax floor the three bundles compile to, read from the PINNED Electron binary.
// The interesting half is the FAILURE: a CI job with ELECTRON_SKIP_BINARY_DOWNLOAD has
// an electron package and no executable, and a build there must still build. So an
// unrunnable binary answers nulls and says why; it never invents a version or throws.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..');
const electronTargets = require(path.join(PACKAGE_ROOT, 'dist', 'utils', 'electron-targets.js'));

// A path that cannot be a binary, unique per case so the module-level memo of a
// previous case is never the thing under test.
function bogusBinary(name) {
  return path.join(PACKAGE_ROOT, '.temp', `no-such-electron-${name}-${process.pid}`);
}

// A logger that also records its own `this`: the devkit Logger reads its
// `[@omega.js/<package>:<module>]` tag off `this`, so a warn called as a
// detached function prints `[undefined:undefined]`.
function collectWarnings() {
  const lines = [];
  const receivers = [];
  const logger = {
    warn(line) {
      receivers.push(this);
      lines.push(line);
    },
  };
  return { logger, lines, receivers };
}

describe('electron-targets: the syntax floor comes from the pinned Electron, or from nothing', () => {
  const step = steps();

  test('the installed Electron answers a real node and chrome target', step(() => {
    const binary = require(require.resolve('electron', { paths: [PACKAGE_ROOT] }));
    const targets = electronTargets(binary);

    assert.strictEqual(/^node\d+\.\d+\.\d+$/.test(targets.node), true);
    assert.strictEqual(/^chrome\d+$/.test(targets.chrome), true);
    assert.strictEqual(/^\d+\./.test(targets.electron), true);
  }));

  test('a binary that cannot be run answers nulls and warns once: no floor for the node pair, the browser floor for the renderer', step(() => {
    const binary = bogusBinary('warns');
    const { logger, lines, receivers } = collectWarnings();

    assert.deepStrictEqual(electronTargets(binary, { logger }), { node: null, chrome: null, electron: null });
    assert.strictEqual(lines.length, 1);
    assert.ok(lines[0].includes(binary), `expected ${JSON.stringify(lines[0])} to include ${JSON.stringify(binary)}`);
    assert.ok(lines[0].includes('main and preload compile with no syntax floor, the renderer to the es2020 browser floor'), `expected ${JSON.stringify(lines[0])} to include ${JSON.stringify('main and preload compile with no syntax floor, the renderer to the es2020 browser floor')}`);
    // The warn is called ON the logger, so a real Logger keeps its tag.
    assert.strictEqual(receivers[0], logger);
  }));

  test('the answer is memoized per binary: one probe (and one warn) per build, not one per bundle', step(() => {
    const binary = bogusBinary('memo');
    const first = collectWarnings();
    const second = collectWarnings();

    const a = electronTargets(binary, { logger: first.logger });
    const b = electronTargets(binary, { logger: second.logger });

    assert.strictEqual(first.lines.length, 1);
    // The second call never reached the probe, so it never warned either.
    assert.strictEqual(second.lines.length, 0);
    assert.strictEqual(b, a);
  }));

  test('a failed probe with no logger is silent, not a crash', step(() => {
    assert.deepStrictEqual(electronTargets(bogusBinary('silent')), { node: null, chrome: null, electron: null });
  }));
});
