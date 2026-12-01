/**
 * CLI tests — every command runs against fixture layer dirs, and the standing
 * assertion under all of them is the same one: the bundled dir is never
 * written. `refresh` spawns the real fixture MCP server, so the cached
 * schema it writes came off a genuine stdio handshake.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { run } = require('../src/cli.js');

const ECHO_SERVER = path.join(__dirname, 'fixtures', 'echo-server.js');

const BUNDLED = {
  // Commands point at scripts that do not exist — a refresh must fail fast and
  // locally, never resolve a name through the public npm registry.
  alpha: { enabled: true, command: 'node', args: [path.join(__dirname, 'fixtures', 'no-such-server.js')], tools: [{ name: 'go' }] },
  beta: { enabled: false, command: 'node', args: [path.join(__dirname, 'fixtures', 'no-such-server-either.js')], tools: [] },
};

/**
 * Fixture layers plus captured output.
 *
 * @returns {object} `{ bundledDir, overlayDir, out, err, lines, errors }`
 */
function harness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-router-cli-'));
  const bundledDir = path.join(root, 'bundled');
  const overlayDir = path.join(root, 'overlay');
  for (const [name, config] of Object.entries(BUNDLED)) {
    fs.mkdirSync(path.join(bundledDir, name), { recursive: true });
    fs.writeFileSync(path.join(bundledDir, name, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  }
  fs.mkdirSync(overlayDir, { recursive: true });

  const lines = [];
  const errors = [];
  return { bundledDir, overlayDir, lines, errors, out: (line) => lines.push(line), err: (line) => errors.push(line) };
}

const overlayOf = (context, name) => JSON.parse(fs.readFileSync(path.join(context.overlayDir, name, 'config.json'), 'utf8'));
const writeOverlay = (context, name, config) => {
  fs.mkdirSync(path.join(context.overlayDir, name), { recursive: true });
  fs.writeFileSync(path.join(context.overlayDir, name, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
};
const bundledOf = (context, name) => JSON.parse(fs.readFileSync(path.join(context.bundledDir, name, 'config.json'), 'utf8'));

describe('cli', () => {
  test('disable writes {enabled: false} to the overlay and leaves the bundled default alone', async () => {
    const context = harness();
    expect(await run(['disable', 'alpha'], context)).toBe(0);
    expect(overlayOf(context, 'alpha')).toStrictEqual({ enabled: false });
    expect(bundledOf(context, 'alpha')).toStrictEqual(BUNDLED.alpha);
    expect(context.lines).toStrictEqual(['Disabled alpha']);
  });

  test('enable flips the overlay back on and reports the refresh it could not do', async () => {
    const context = harness();
    await run(['disable', 'alpha'], context);
    expect(await run(['on', 'alpha'], context)).toBe(0);
    expect(overlayOf(context, 'alpha').enabled).toBe(true);
    expect(context.errors.join('\n')).toMatch(/could not cache schema for "alpha"/);
  });

  test('enable on an unknown upstream fails', async () => {
    const context = harness();
    expect(await run(['enable', 'ghost'], context)).toBe(1);
    expect(context.errors).toStrictEqual(['Server "ghost" not found']);
    expect(fs.existsSync(path.join(context.overlayDir, 'ghost'))).toBe(false);
  });

  test('enable on a locked upstream refuses, names the field, and leaves the overlay alone', async () => {
    const context = harness();
    writeOverlay(context, 'alpha', { enabled: false, locked: true });
    expect(await run(['enable', 'alpha'], context)).toBe(1);
    expect(context.errors.join('\n')).toMatch(/"alpha" is locked \(locked: true/);
    expect(context.errors.join('\n')).toMatch(/omega-mcp enable alpha --force/);
    expect(overlayOf(context, 'alpha')).toStrictEqual({ enabled: false, locked: true });
  });

  test('enable --force overrides the lock and the lock survives the flip', async () => {
    const context = harness();
    writeOverlay(context, 'alpha', { enabled: false, locked: true });
    expect(await run(['enable', 'alpha', '--force'], context)).toBe(0);
    expect(overlayOf(context, 'alpha')).toStrictEqual({ enabled: true, locked: true });
    expect(context.lines[0]).toBe('Enabled alpha');
  });

  test('disable on a locked upstream is allowed', async () => {
    const context = harness();
    writeOverlay(context, 'alpha', { enabled: true, locked: true });
    expect(await run(['disable', 'alpha'], context)).toBe(0);
    expect(overlayOf(context, 'alpha')).toStrictEqual({ enabled: false, locked: true });
  });

  test('remove on a locked private upstream is allowed', async () => {
    const context = harness();
    writeOverlay(context, 'mine', { enabled: false, locked: true, command: 'node', args: ['m.js'] });
    expect(await run(['rm', 'mine'], context)).toBe(0);
    expect(fs.existsSync(path.join(context.overlayDir, 'mine'))).toBe(false);
  });

  test('add over an existing locked entry refuses, so nothing writes enabled: true', async () => {
    const context = harness();
    writeOverlay(context, 'mine', { enabled: false, locked: true, command: 'node', args: ['m.js'] });
    expect(await run(['add', 'mine', 'node', ECHO_SERVER], context)).toBe(1);
    expect(context.errors.join('\n')).toMatch(/already exists/);
    expect(overlayOf(context, 'mine')).toStrictEqual({ enabled: false, locked: true, command: 'node', args: ['m.js'] });
  });

  test('add writes a private upstream to the overlay and caches its real tool schema', async () => {
    const context = harness();
    expect(await run(['add', 'echo', 'node', ECHO_SERVER], context)).toBe(0);
    const entry = overlayOf(context, 'echo');
    expect(entry.enabled).toBe(true);
    expect(entry.command).toBe('node');
    expect(entry.args).toStrictEqual([ECHO_SERVER]);
    expect(entry.tools.map((tool) => tool.name)).toStrictEqual(['echo', 'ping']);
    expect(context.lines).toStrictEqual(['Added echo', 'Cached 2 tool(s) for "echo"']);
  });

  test('add refuses a name either layer already knows', async () => {
    const context = harness();
    expect(await run(['add', 'alpha', 'node', ECHO_SERVER], context)).toBe(1);
    expect(context.errors.join('\n')).toMatch(/already exists/);
    expect(fs.existsSync(path.join(context.overlayDir, 'alpha'))).toBe(false);
  });

  test('add without a command prints usage', async () => {
    const context = harness();
    expect(await run(['add', 'echo'], context)).toBe(1);
    expect(context.errors[0]).toMatch(/Usage: omega-mcp add/);
  });

  test('refresh caches the tool list into the overlay', async () => {
    const context = harness();
    await run(['add', 'echo', 'node', ECHO_SERVER], context);
    expect(await run(['refresh', 'echo'], context)).toBe(0);
    expect(overlayOf(context, 'echo').tools.length).toBe(2);
  });

  test('refresh on an upstream that cannot start fails with the reason', async () => {
    const context = harness();
    await run(['add', 'broken', 'node', path.join(__dirname, 'fixtures', 'nope.js')], context);
    context.errors.length = 0;
    expect(await run(['refresh', 'broken'], context)).toBe(1);
    expect(context.errors[0]).toMatch(/^Refresh failed for "broken":/);
  });

  test('remove deletes a private upstream', async () => {
    const context = harness();
    await run(['add', 'echo', 'node', ECHO_SERVER], context);
    expect(await run(['rm', 'echo'], context)).toBe(0);
    expect(fs.existsSync(path.join(context.overlayDir, 'echo'))).toBe(false);
    expect(context.lines.at(-1)).toBe('Removed echo');
  });

  test('remove on a bundled default refuses and points at disable', async () => {
    const context = harness();
    expect(await run(['remove', 'alpha'], context)).toBe(1);
    expect(context.errors[0]).toMatch(/bundled default and cannot be removed.*omega-mcp disable alpha/);
    expect(bundledOf(context, 'alpha')).toStrictEqual(BUNDLED.alpha);
  });

  test('remove on a bundled default that has overrides drops only the overrides', async () => {
    const context = harness();
    await run(['disable', 'alpha'], context);
    expect(await run(['remove', 'alpha'], context)).toBe(0);
    expect(context.lines.at(-1)).toMatch(/the bundled default is back in effect/);
    expect(fs.existsSync(path.join(context.overlayDir, 'alpha'))).toBe(false);
  });

  test('list shows every layer with its source and state', async () => {
    const context = harness();
    await run(['add', 'echo', 'node', ECHO_SERVER], context);
    await run(['disable', 'beta'], context);
    context.lines.length = 0;
    expect(await run(['ls'], context)).toBe(0);

    const listed = context.lines.join('\n');
    expect(listed).toMatch(/alpha \(bundled\) \(1 tools cached\)/);
    expect(listed).toMatch(/beta \(bundled, overridden\) \(no cache\)/);
    expect(listed).toMatch(/echo \(yours\) \(2 tools cached\)/);
  });

  test('list marks a locked upstream', async () => {
    const context = harness();
    writeOverlay(context, 'alpha', { enabled: false, locked: true });
    expect(await run(['ls'], context)).toBe(0);
    expect(context.lines.join('\n')).toMatch(/alpha \[locked\] \(bundled, overridden\)/);
  });

  test('help is the no-command default and names the CLI', async () => {
    const context = harness();
    expect(await run([], context)).toBe(0);
    expect(context.lines[0]).toMatch(/Usage: omega-mcp <command>/);
  });

  test('an unknown command exits 1', async () => {
    const context = harness();
    expect(await run(['sync'], context)).toBe(1);
    expect(context.errors[0]).toMatch(/Unknown command: sync/);
  });
});
