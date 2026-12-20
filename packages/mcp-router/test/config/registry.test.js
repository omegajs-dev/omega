/**
 * Registry tests — the layering contract is the whole point of the package:
 * bundled defaults a consumer must never edit, an overlay that shadows them
 * field by field, and writes that land in the overlay only.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const registry = require('../../src/lib/registry.js');

/**
 * Build a pair of layer dirs from plain objects.
 *
 * @param {object} bundled - name → config (or a raw string to write verbatim)
 * @param {object} overlay - name → config (or a raw string to write verbatim)
 * @returns {{bundledDir: string, overlayDir: string}} The layer options
 */
function fixture(bundled = {}, overlay = {}) {
  const root = mkTmp('mcp-router-registry-');
  const dirs = {};
  for (const [layer, entries] of Object.entries({ bundled, overlay })) {
    const dir = path.join(root, layer);
    for (const [name, config] of Object.entries(entries)) {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
      const body = typeof config === 'string' ? config : `${JSON.stringify(config, null, 2)}\n`;
      fs.writeFileSync(path.join(dir, name, 'config.json'), body);
    }
    fs.mkdirSync(dir, { recursive: true });
    dirs[`${layer}Dir`] = dir;
  }
  return dirs;
}

const DEFAULT = { enabled: true, command: 'npx', args: ['-y', 'thing'], tools: [{ name: 'go' }] };

describe('registry', () => {
  test('a bundled-only upstream loads with its defaults', () => {
    const layers = fixture({ alpha: DEFAULT });
    const alpha = registry.loadUpstreams(layers).alpha;
    assert.strictEqual(alpha.enabled_on_disk, true);
    assert.strictEqual(alpha.default, 'auto');
    assert.deepStrictEqual(alpha.args, ['-y', 'thing']);
    assert.strictEqual(alpha.bundled, true);
    assert.strictEqual(alpha.overlaid, false);
  });

  test('an overlay-only upstream adds a private upstream', () => {
    const layers = fixture({ alpha: DEFAULT }, { beta: { enabled: true, command: 'node', args: ['b.js'] } });
    const upstreams = registry.loadUpstreams(layers);
    assert.deepStrictEqual(Object.keys(upstreams), ['alpha', 'beta']);
    assert.strictEqual(upstreams.beta.bundled, false);
    assert.strictEqual(upstreams.beta.overlaid, true);
    assert.deepStrictEqual(upstreams.beta.tools, []);
  });

  test('an object both layers carry merges key by key, the overlay winning', () => {
    const layers = fixture({ alpha: { ...DEFAULT, env: { A: '1', B: '2' } } }, { alpha: { env: { B: 'overlay', C: '3' } } });
    assert.deepStrictEqual(registry.loadUpstream('alpha', layers).env, { A: '1', B: 'overlay', C: '3' });
  });

  test('the merge is field-level: overlay keys win, the rest survive', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { args: ['-y', 'other'] } });
    const alpha = registry.loadUpstream('alpha', layers);
    assert.deepStrictEqual(alpha.args, ['-y', 'other']);
    assert.strictEqual(alpha.command, 'npx', 'the bundled command must survive an args-only overlay');
    assert.strictEqual(alpha.tools.length, 1, 'the bundled tools cache must survive an args-only overlay');
    assert.strictEqual(alpha.bundled, true);
    assert.strictEqual(alpha.overlaid, true);
  });

  test('{"enabled": false} alone turns a bundled default off', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { enabled: false } });
    const alpha = registry.loadUpstream('alpha', layers);
    assert.strictEqual(alpha.enabled_on_disk, false);
    assert.strictEqual(alpha.command, 'npx');
  });

  test('{"locked": true} surfaces on the entry and defaults to false', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { enabled: false, locked: true }, beta: DEFAULT });
    assert.strictEqual(registry.loadUpstream('alpha', layers).locked, true);
    assert.strictEqual(registry.loadUpstream('beta', layers).locked, false);
  });

  test('the locked refusal names the field and the escape hatch', () => {
    const message = registry.lockedRefusal('alpha');
    assert.match(message, /"alpha" is locked/);
    assert.match(message, /locked: true/);
    assert.match(message, /omega-mcp enable alpha --force/);
  });

  test('a malformed overlay config is skipped loudly and the rest of the registry survives', () => {
    const layers = fixture({ alpha: DEFAULT, gamma: DEFAULT }, { alpha: '{ not json' });
    const upstreams = registry.loadUpstreams(layers);
    assert.deepStrictEqual(Object.keys(upstreams), ['alpha', 'gamma']);
    assert.strictEqual(upstreams.alpha.command, 'npx', 'the bundled layer answers when the overlay is unreadable');
  });

  test('a malformed bundled config with no overlay drops that upstream, not the registry', () => {
    const layers = fixture({ alpha: '{ not json', gamma: DEFAULT });
    assert.deepStrictEqual(Object.keys(registry.loadUpstreams(layers)), ['gamma']);
  });

  test('an unknown name resolves to null', () => {
    assert.strictEqual(registry.loadUpstream('ghost', fixture({ alpha: DEFAULT })), null);
  });

  test('writes land in the overlay only, merged into what is already there', () => {
    const layers = fixture({ alpha: DEFAULT });
    registry.patchOverlayEntry('alpha', { enabled: false }, layers);
    registry.patchOverlayEntry('alpha', { tools: [{ name: 'fresh' }] }, layers);

    const bundled = JSON.parse(fs.readFileSync(path.join(layers.bundledDir, 'alpha', 'config.json'), 'utf8'));
    assert.deepStrictEqual(bundled, DEFAULT, 'the bundled config must be untouched');

    assert.deepStrictEqual(registry.readOverlayEntry('alpha', layers), { enabled: false, tools: [{ name: 'fresh' }] });
    const merged = registry.loadUpstream('alpha', layers);
    assert.strictEqual(merged.command, 'npx');
    assert.strictEqual(merged.enabled_on_disk, false);
    assert.deepStrictEqual(merged.tools, [{ name: 'fresh' }]);
  });

  test('removing an overlay entry restores the bundled default', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { enabled: false } });
    assert.strictEqual(registry.removeOverlayEntry('alpha', layers), true);
    assert.strictEqual(registry.loadUpstream('alpha', layers).enabled_on_disk, true);
    assert.strictEqual(registry.removeOverlayEntry('alpha', layers), false, 'removing twice is not an error');
  });

  test('isBundled distinguishes a shipped default from a private upstream', () => {
    const layers = fixture({ alpha: DEFAULT }, { beta: DEFAULT });
    assert.strictEqual(registry.isBundled('alpha', layers), true);
    assert.strictEqual(registry.isBundled('beta', layers), false);
  });

  test('a missing layer directory is normal, not an error', () => {
    const layers = fixture({ alpha: DEFAULT });
    fs.rmSync(layers.overlayDir, { recursive: true });
    assert.deepStrictEqual(Object.keys(registry.loadUpstreams(layers)), ['alpha']);
  });

  test('the default layers are the package servers dir and the overlay the user\'s setting names', () => {
    const layers = registry.layers({ env: ownEnv({ MCP_ROUTER_SERVERS_DIR: '/tmp/some-overlay' }) });
    assert.strictEqual(layers.bundledDir, path.join(__dirname, '..', '..', 'servers'));
    assert.strictEqual(layers.overlayDir, '/tmp/some-overlay');
  });

  // What the CLI and the router's refresh call: the env names the overlay they
  // read, and the one they write.
  test('a read and a write on an env land in the overlay that env names', () => {
    const { overlayDir, bundledDir } = fixture({ alpha: DEFAULT });
    const options = { bundledDir, env: ownEnv({ MCP_ROUTER_SERVERS_DIR: overlayDir }) };

    registry.patchOverlayEntry('alpha', { enabled: false }, options);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(overlayDir, 'alpha', 'config.json'), 'utf8')), { enabled: false });
    assert.strictEqual(registry.loadUpstream('alpha', options).enabled_on_disk, false);
  });
});
