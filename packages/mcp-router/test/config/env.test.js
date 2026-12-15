/**
 * Env tests — interpolation is a security surface (tokens live in the overlay
 * .env, never in a config) AND a correctness surface: `${NAME:-default}` is
 * what lets a bundled upstream carry an optional port without wrapping its
 * command in a shell.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, applyEnv, ownEnv, changedEnvNames } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { loadEnvFile, interpolate, resolveBin, resolveSpawn } = require('../../src/lib/env.js');
const { PACKAGE_ROOT } = require('../../src/lib/paths.js');

/**
 * Write a fixture .env in a fresh folder.
 *
 * @param {string} body - The file contents
 * @returns {string} The file path
 */
function envFixture(body) {
  const file = path.join(mkTmp('mcp-router-env-'), '.env');
  fs.writeFileSync(file, body);
  return file;
}

// The process names a .env of this file's own, so nothing here opens the machine's
// real one, and a read that misses the env it was handed shows.
applyEnv({ MCP_ROUTER_ENV_FILE: envFixture('TOKEN=from-the-process\n') });

describe('env', () => {
  test('.env parsing takes plain, quoted, and spaced forms and ignores the rest', () => {
    const file = envFixture('# a comment\nPLAIN=one\nQUOTED="two"\nSINGLE=\'three\'\n SPACED = four \n\nnot a line\n');
    assert.deepStrictEqual(loadEnvFile(file), { PLAIN: 'one', QUOTED: 'two', SINGLE: 'three', SPACED: 'four' });
  });

  test('a double-quoted value takes its escapes, and a trailing comment is not part of the value', () => {
    const file = envFixture('ESCAPED="line1\\nline2"\nCOMMENTED="token" # rotated 2026-08-21\nexport EXPORTED="from-a-sourced-file"\n');
    assert.deepStrictEqual(loadEnvFile(file), { ESCAPED: 'line1\nline2', COMMENTED: 'token', EXPORTED: 'from-a-sourced-file' });
  });

  test('a missing .env is not an error — process.env may still answer', () => {
    assert.deepStrictEqual(loadEnvFile(path.join(mkTmp('mcp-router-env-'), 'nope', '.env')), {});
  });

  test('${NAME} resolves from .env first, then the env', () => {
    const secrets = { SECRET_TOKEN: 'from-dotenv' };
    const env = ownEnv({ SECRET_TOKEN: 'from-shell', MCP_ROUTER_TEST_SHELL_ONLY: 'from-shell' });
    assert.strictEqual(interpolate('--token=${SECRET_TOKEN}', secrets, {}, { env }), '--token=from-dotenv');
    assert.strictEqual(interpolate('--x=${MCP_ROUTER_TEST_SHELL_ONLY}', secrets, {}, { env }), '--x=from-shell');
  });

  test('an unresolvable ${NAME} stays literal rather than becoming an empty string', () => {
    assert.strictEqual(interpolate('--token=${NOBODY_DEFINES_THIS}', {}), '--token=${NOBODY_DEFINES_THIS}');
  });

  test('${NAME:-default} takes a set value over its default, from .env or the env', () => {
    const env = ownEnv({ MCP_ROUTER_TEST_SHELL_ONLY: 'from-shell' });
    assert.strictEqual(interpolate('--url=http://127.0.0.1:${OMEGA_CDP_PORT:-9222}', { OMEGA_CDP_PORT: '4000' }, {}, { env }), '--url=http://127.0.0.1:4000');
    assert.strictEqual(interpolate('--x=${MCP_ROUTER_TEST_SHELL_ONLY:-fallback}', {}, {}, { env }), '--x=from-shell');
  });

  test('${NAME:-default} falls back to the literal default when nothing defines it', () => {
    assert.strictEqual(interpolate('--url=http://127.0.0.1:${OMEGA_CDP_PORT_NOBODY_SETS:-9222}', {}), '--url=http://127.0.0.1:9222');
    assert.strictEqual(interpolate('--x=${NOBODY_DEFINES_THIS:-}', {}), '--x=');
  });

  test('a reserved name still wins over a default', () => {
    assert.strictEqual(interpolate('${MCP_ROUTER_ROOT:-/nope}/src/launch-cft.js', {}), `${PACKAGE_ROOT}/src/launch-cft.js`);
  });

  test('other shell forms are not ours and pass through untouched', () => {
    assert.strictEqual(interpolate('${VAR:+--flag}', { VAR: 'x' }), '${VAR:+--flag}');
  });

  test('${MCP_ROUTER_ROOT} is reserved and wins over .env and the env', () => {
    const env = ownEnv({ MCP_ROUTER_ROOT: '/hijacked' });
    assert.strictEqual(interpolate('${MCP_ROUTER_ROOT}/src/launch-cft.js', { MCP_ROUTER_ROOT: '/also-hijacked' }, {}, { env }), `${PACKAGE_ROOT}/src/launch-cft.js`);
  });

  test('resolveSpawn interpolates command, args, and env from the overlay .env', () => {
    const spawn = resolveSpawn({
      command: 'node',
      args: ['${MCP_ROUTER_ROOT}/src/launch-cft.js', '--token=${TOKEN}'],
      env: { API_KEY: '${TOKEN}' },
    }, {}, { env: ownEnv({ MCP_ROUTER_ENV_FILE: envFixture('TOKEN=sekret\n') }) });
    assert.strictEqual(spawn.command, process.execPath);
    assert.deepStrictEqual(spawn.args, [path.join(PACKAGE_ROOT, 'src', 'launch-cft.js'), '--token=sekret']);
    assert.deepStrictEqual(spawn.env, { API_KEY: 'sekret' });
  });

  test('resolveSpawn opens the .env its env names and no other, and leaves the process env alone', (t) => {
    const file = envFixture('TOKEN=sekret\n');
    const before = { ...process.env };
    const read = t.mock.method(fs, 'readFileSync');

    const spawn = resolveSpawn({ command: 'node', args: ['--token=${TOKEN}'] }, {}, { env: ownEnv({ MCP_ROUTER_ENV_FILE: file }) });

    assert.deepStrictEqual(read.mock.calls.map((call) => call.arguments[0]), [file]);
    assert.deepStrictEqual(spawn.args, ['--token=sekret']);
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('resolveSpawn with no env reads the .env the process names', () => {
    assert.deepStrictEqual(resolveSpawn({ command: 'node', args: ['--token=${TOKEN}'] }).args, ['--token=from-the-process']);
  });

  // The .env carries the port too: the override has to beat the ambient
  // sources, the precedence a child shell gives it.
  test('a session env override reaches the placeholder that names it, and the default answers without one', () => {
    const env = ownEnv({ MCP_ROUTER_ENV_FILE: envFixture('OMEGA_CDP_PORT=9500\n') });
    const upstream = { command: 'node', args: ['--url=http://127.0.0.1:${OMEGA_CDP_PORT:-9222}'] };
    assert.deepStrictEqual(resolveSpawn(upstream, { OMEGA_CDP_PORT: '9333' }, { env }).args, ['--url=http://127.0.0.1:9333']);
    assert.deepStrictEqual(resolveSpawn(upstream, {}, { env }).args, ['--url=http://127.0.0.1:9500']);

    const bare = { command: 'node', args: ['--url=http://127.0.0.1:${OMEGA_CDP_PORT_NOBODY_SETS:-9222}'] };
    assert.deepStrictEqual(resolveSpawn(bare, {}, { env }).args, ['--url=http://127.0.0.1:9222']);
  });

  test('resolveSpawn tolerates an upstream with no args or env', () => {
    assert.deepStrictEqual(resolveSpawn({ command: 'node' }), { command: process.execPath, args: [], env: {} });
  });

  test('a bare npx upstream spawns the absolute npx beside this node, not a PATH lookup', () => {
    // The same probe the resolver runs: no sibling npx on this machine means the
    // bare name (the PATH fallback) IS the correct answer, not a failure.
    const sibling = ['npx.cmd', 'npx']
      .map((name) => path.join(path.dirname(process.execPath), name))
      .find((candidate) => fs.existsSync(candidate));

    const spawn = resolveSpawn({ command: 'npx', args: ['-y', 'chrome-devtools-mcp@1.4.0'] });
    if (sibling) {
      assert.ok(path.isAbsolute(spawn.command), `expected an absolute command, got ${spawn.command}`);
      assert.match(path.basename(spawn.command), /^npx(\.cmd)?$/);
      assert.strictEqual(path.dirname(spawn.command), path.dirname(process.execPath));
    } else {
      assert.strictEqual(spawn.command, 'npx');
    }
    assert.deepStrictEqual(spawn.args, ['-y', 'chrome-devtools-mcp@1.4.0']);
  });

  test('bare node resolves to this process own binary', () => {
    assert.strictEqual(resolveBin('node'), process.execPath);
  });

  test('a command that is already a path is never touched', () => {
    assert.strictEqual(resolveBin('/usr/local/bin/node'), '/usr/local/bin/node');
    assert.strictEqual(resolveBin('./scripts/npx'), './scripts/npx');
  });

  test('an unknown bare command keeps its PATH lookup', () => {
    assert.strictEqual(resolveBin('docker'), 'docker');
    assert.strictEqual(resolveBin('uvx'), 'uvx');
  });
});
