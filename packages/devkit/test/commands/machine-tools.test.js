// Unit tests for src/machine-tools.js: the one list of the tools a target type
// needs on the machine (npm installs none of them), and the one helper that
// names what an enabled set of targets is missing.
//
// The probes run through an injected execFn that throws for a missing tool, the
// way a failed child does, so no case here touches the real java or firebase.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { MACHINE_TOOLS, SNAPCRAFT, machineToolsFor, missingMachineTools, missingTool, machineToolLine } = require('../../src/machine-tools.js');

const PLATFORMS = ['darwin', 'win32', 'linux'];

/** The list entry for one tool of the backend type. */
const backendTool = (name) => MACHINE_TOOLS.backend.find((tool) => tool.name === name);

/**
 * An execFn stand-in: records every probe it is handed, and throws for the
 * tools named in `missing` ('*' fails every probe). The Firebase CLI answers
 * its version, `firebase`, as the real one does.
 */
function probeRunner(missing = [], { firebase = '15.40.0' } = {}) {
  const calls = [];
  const nameOf = Object.fromEntries(Object.values(MACHINE_TOOLS).flat().map((tool) => [tool.probe[0], tool.name]));
  const execFn = (file, args) => {
    calls.push([file, ...(args || [])]);
    if (missing.includes('*') || missing.includes(nameOf[file])) {
      throw Object.assign(new Error(`spawnSync ${file} ENOENT`), { code: 'ENOENT' });
    }
    return nameOf[file] === 'firebase' ? `${firebase}\n` : '';
  };
  return { execFn, calls };
}

describe('machine-tools', () => {
  test('exports the expected surface', () => {
    assert.strictEqual(typeof MACHINE_TOOLS, 'object');
    assert.strictEqual(typeof machineToolsFor, 'function');
    assert.strictEqual(typeof missingMachineTools, 'function');
    assert.strictEqual(typeof machineToolLine, 'function');
  });

  test('the list: a backend needs java and firebase, the other types need nothing npm does not bring', () => {
    assert.deepStrictEqual(Object.keys(MACHINE_TOOLS).sort(), ['backend', 'desktop', 'extension', 'web']);
    assert.deepStrictEqual(MACHINE_TOOLS.backend.map((tool) => tool.name), ['java', 'firebase']);
    for (const type of ['web', 'desktop', 'extension']) assert.deepStrictEqual(MACHINE_TOOLS[type], [], type);
  });

  test('every entry carries a probe, a reason and an install command per platform', () => {
    for (const tool of Object.values(MACHINE_TOOLS).flat()) {
      assert.ok(Array.isArray(tool.probe) && tool.probe.length > 0, `${tool.name}: probe is [file, ...args]`);
      assert.strictEqual(typeof tool.probe[0], 'string', `${tool.name}: the probe opens on the file to run`);
      assert.ok(typeof tool.why === 'string' && tool.why.length > 0, `${tool.name}: why`);
      assert.deepStrictEqual(Object.keys(tool.install).sort(), [...PLATFORMS].sort(), `${tool.name}: one command per platform`);
      for (const platform of PLATFORMS) {
        assert.ok(typeof tool.install[platform] === 'string' && tool.install[platform].length > 0, `${tool.name} on ${platform}`);
      }
    }
  });

  test('machineToolsFor: a Firebase backend gets the backend list, a custom backend and every other type get none', () => {
    assert.deepStrictEqual(machineToolsFor({ type: 'backend' }).map((tool) => tool.name), ['java', 'firebase'], 'firebase is the default project type');
    assert.deepStrictEqual(machineToolsFor({ type: 'backend', projectType: 'firebase' }).map((tool) => tool.name), ['java', 'firebase']);
    assert.deepStrictEqual(machineToolsFor({ type: 'backend', projectType: 'custom' }), []);
    for (const type of ['web', 'desktop', 'extension']) assert.deepStrictEqual(machineToolsFor({ type }), [], type);
  });

  test('missingTool: the snapcraft row probes snapcraft, and a failed probe is a row with the platform\'s install command', () => {
    const target = { name: 'desktop', type: 'desktop' };
    const absent = probeRunner(['*']);

    assert.deepStrictEqual(missingTool(SNAPCRAFT, target, { platform: 'darwin', execFn: absent.execFn }), {
      target: 'desktop',
      type: 'desktop',
      name: 'snapcraft',
      why: SNAPCRAFT.why,
      install: SNAPCRAFT.install.darwin,
    });
    assert.deepStrictEqual(absent.calls, [SNAPCRAFT.probe]);
    assert.strictEqual(SNAPCRAFT.probe[0], 'snapcraft');
    assert.deepStrictEqual(Object.keys(SNAPCRAFT.install).sort(), [...PLATFORMS].sort(), 'one command per platform');

    assert.strictEqual(missingTool(SNAPCRAFT, target, { platform: 'linux', execFn: probeRunner([]).execFn }), null, 'installed: no row');
  });

  test('a backend whose Java probe fails gets one java row, with the platform\'s install command', () => {
    for (const platform of PLATFORMS) {
      const { execFn } = probeRunner(['java']);

      const missing = missingMachineTools([{ name: 'backend', type: 'backend' }], { platform, execFn });

      assert.strictEqual(missing.length, 1, `${platform}: ${JSON.stringify(missing)}`);
      assert.deepStrictEqual(missing[0], {
        target: 'backend',
        type: 'backend',
        name: 'java',
        why: backendTool('java').why,
        install: backendTool('java').install[platform],
      });
    }
    assert.notStrictEqual(backendTool('java').install.darwin, backendTool('java').install.win32, 'the install command is picked per platform');
  });

  test('machineToolLine holds the name, the target and the install command', () => {
    const line = machineToolLine({
      target: 'api',
      type: 'backend',
      name: 'java',
      why: 'the Firebase emulators run on it',
      install: 'brew install openjdk',
    });

    assert.strictEqual(line, 'java is not installed (the api target needs it: the Firebase emulators run on it). Install with: brew install openjdk');
  });

  test('the row the helper returns reads as the one line', () => {
    const { execFn } = probeRunner(['java']);
    const [miss] = missingMachineTools([{ name: 'backend', type: 'backend' }], { platform: 'linux', execFn });

    const line = machineToolLine(miss);

    assert.ok(line.startsWith('java is not installed (the backend target needs it: '), line);
    assert.ok(line.endsWith(`). Install with: ${backendTool('java').install.linux}`), line);
  });

  test('a Firebase CLI that makes no account event counts as missing, and its line names both versions', () => {
    const { execFn } = probeRunner([], { firebase: '15.22.4' });
    const { why, install } = backendTool('firebase');

    const missing = missingMachineTools([{ name: 'api', type: 'backend' }], { platform: 'linux', execFn });

    assert.deepStrictEqual(missing.map(machineToolLine), [`firebase 15.22.4 is too old (the api target needs 15.34.1 or newer: ${why}). Install with: ${install.linux}`]);
  });

  test('a Firebase CLI that names no version counts as missing, and its line says so and names the one it needs', () => {
    const { execFn } = probeRunner([], { firebase: '' });
    const { why, install } = backendTool('firebase');

    const missing = missingMachineTools([{ name: 'api', type: 'backend' }], { platform: 'linux', execFn });

    assert.deepStrictEqual(missing.map(machineToolLine), [`firebase names no version omega can read (the api target needs 15.34.1 or newer: ${why}). Install with: ${install.linux}`]);
  });

  for (const firebase of ['15.34.1', '16.0.1']) {
    test(`a Firebase CLI of ${firebase} counts as there`, () => {
      const { execFn } = probeRunner([], { firebase });

      assert.deepStrictEqual(missingMachineTools([{ name: 'api', type: 'backend' }], { platform: 'linux', execFn }), []);
    });
  }

  test('the Java a Windows machine is told to install is the 25 the newest Firebase CLI runs on', () => {
    assert.match(backendTool('java').install.win32, /\b25\b/);
  });

  test('with both probes passing, nothing is missing', () => {
    const { execFn, calls } = probeRunner([]);

    assert.deepStrictEqual(missingMachineTools([{ name: 'backend', type: 'backend' }], { platform: 'darwin', execFn }), []);
    assert.deepStrictEqual(calls, MACHINE_TOOLS.backend.map((tool) => tool.probe), 'each tool was probed with its own probe');
  });

  test('a custom backend, or a web, desktop or extension target, is missing nothing even with every probe failing', () => {
    const targets = [
      { name: 'api', type: 'backend', projectType: 'custom' },
      { name: 'web', type: 'web' },
      { name: 'desktop', type: 'desktop' },
      { name: 'extension', type: 'extension' },
    ];
    const { execFn } = probeRunner(['*']);

    assert.deepStrictEqual(missingMachineTools(targets, { platform: 'darwin', execFn }), []);
  });

  test('a brand with no backend target runs no Java or Firebase probe at all', () => {
    const { execFn, calls } = probeRunner(['*']);

    missingMachineTools([{ name: 'web', type: 'web' }, { name: 'desktop', type: 'desktop' }], { platform: 'darwin', execFn });
    missingMachineTools([], { platform: 'darwin', execFn });

    assert.deepStrictEqual(calls, []);
  });

  test('one row per missing tool per target, each naming its own target', () => {
    const { execFn } = probeRunner(['java', 'firebase']);

    const missing = missingMachineTools([
      { name: 'api', type: 'backend' },
      { name: 'web', type: 'web' },
      { name: 'admin', type: 'backend' },
    ], { platform: 'darwin', execFn });

    assert.deepStrictEqual(missing.map((row) => `${row.target}:${row.name}`).sort(), ['admin:firebase', 'admin:java', 'api:firebase', 'api:java']);
  });

  test('the probe\'s shell flag follows the host, never the platform passed in for the install line', () => {
    const shells = [];
    const { execFn: answers } = probeRunner([]);
    const execFn = (file, args, options) => { shells.push(options.shell); return answers(file, args); };

    missingMachineTools([{ name: 'backend', type: 'backend' }], { platform: process.platform === 'win32' ? 'linux' : 'win32', execFn });

    assert.deepStrictEqual(shells, MACHINE_TOOLS.backend.map(() => process.platform === 'win32'));
  });
});
