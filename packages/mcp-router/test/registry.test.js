/**
 * Registry tests — the layering contract is the whole point of the package:
 * bundled defaults a consumer must never edit, an overlay that shadows them
 * field by field, and writes that land in the overlay only.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const registry = require('../src/lib/registry.js');

/**
 * Build a pair of layer dirs from plain objects.
 *
 * @param {object} bundled - name → config (or a raw string to write verbatim)
 * @param {object} overlay - name → config (or a raw string to write verbatim)
 * @returns {{bundledDir: string, overlayDir: string}} The layer options
 */
function fixture(bundled = {}, overlay = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-router-registry-'));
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
    expect(alpha.enabled_on_disk).toBe(true);
    expect(alpha.default).toBe('auto');
    expect(alpha.args).toStrictEqual(['-y', 'thing']);
    expect(alpha.bundled).toBe(true);
    expect(alpha.overlaid).toBe(false);
  });

  test('an overlay-only upstream adds a private upstream', () => {
    const layers = fixture({ alpha: DEFAULT }, { beta: { enabled: true, command: 'node', args: ['b.js'] } });
    const upstreams = registry.loadUpstreams(layers);
    expect(Object.keys(upstreams)).toStrictEqual(['alpha', 'beta']);
    expect(upstreams.beta.bundled).toBe(false);
    expect(upstreams.beta.overlaid).toBe(true);
    expect(upstreams.beta.tools).toStrictEqual([]);
  });

  test('the merge is shallow and field-level: overlay keys win, the rest survive', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { args: ['-y', 'other'] } });
    const alpha = registry.loadUpstream('alpha', layers);
    expect(alpha.args).toStrictEqual(['-y', 'other']);
    expect(alpha.command, 'the bundled command must survive an args-only overlay').toBe('npx');
    expect(alpha.tools.length, 'the bundled tools cache must survive an args-only overlay').toBe(1);
    expect(alpha.bundled).toBe(true);
    expect(alpha.overlaid).toBe(true);
  });

  test('{"enabled": false} alone turns a bundled default off', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { enabled: false } });
    const alpha = registry.loadUpstream('alpha', layers);
    expect(alpha.enabled_on_disk).toBe(false);
    expect(alpha.command).toBe('npx');
  });

  test('{"locked": true} surfaces on the entry and defaults to false', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { enabled: false, locked: true }, beta: DEFAULT });
    expect(registry.loadUpstream('alpha', layers).locked).toBe(true);
    expect(registry.loadUpstream('beta', layers).locked).toBe(false);
  });

  test('the locked refusal names the field and the escape hatch', () => {
    const message = registry.lockedRefusal('alpha');
    expect(message).toMatch(/"alpha" is locked/);
    expect(message).toMatch(/locked: true/);
    expect(message).toMatch(/omega-mcp enable alpha --force/);
  });

  test('a malformed overlay config is skipped loudly and the rest of the registry survives', () => {
    const layers = fixture({ alpha: DEFAULT, gamma: DEFAULT }, { alpha: '{ not json' });
    const upstreams = registry.loadUpstreams(layers);
    expect(Object.keys(upstreams)).toStrictEqual(['alpha', 'gamma']);
    expect(upstreams.alpha.command, 'the bundled layer answers when the overlay is unreadable').toBe('npx');
  });

  test('a malformed bundled config with no overlay drops that upstream, not the registry', () => {
    const layers = fixture({ alpha: '{ not json', gamma: DEFAULT });
    expect(Object.keys(registry.loadUpstreams(layers))).toStrictEqual(['gamma']);
  });

  test('an unknown name resolves to null', () => {
    expect(registry.loadUpstream('ghost', fixture({ alpha: DEFAULT }))).toBe(null);
  });

  test('writes land in the overlay only, merged into what is already there', () => {
    const layers = fixture({ alpha: DEFAULT });
    registry.patchOverlayEntry('alpha', { enabled: false }, layers);
    registry.patchOverlayEntry('alpha', { tools: [{ name: 'fresh' }] }, layers);

    const bundled = JSON.parse(fs.readFileSync(path.join(layers.bundledDir, 'alpha', 'config.json'), 'utf8'));
    expect(bundled, 'the bundled config must be untouched').toStrictEqual(DEFAULT);

    expect(registry.readOverlayEntry('alpha', layers)).toStrictEqual({ enabled: false, tools: [{ name: 'fresh' }] });
    const merged = registry.loadUpstream('alpha', layers);
    expect(merged.command).toBe('npx');
    expect(merged.enabled_on_disk).toBe(false);
    expect(merged.tools).toStrictEqual([{ name: 'fresh' }]);
  });

  test('removing an overlay entry restores the bundled default', () => {
    const layers = fixture({ alpha: DEFAULT }, { alpha: { enabled: false } });
    expect(registry.removeOverlayEntry('alpha', layers)).toBe(true);
    expect(registry.loadUpstream('alpha', layers).enabled_on_disk).toBe(true);
    expect(registry.removeOverlayEntry('alpha', layers), 'removing twice is not an error').toBe(false);
  });

  test('isBundled distinguishes a shipped default from a private upstream', () => {
    const layers = fixture({ alpha: DEFAULT }, { beta: DEFAULT });
    expect(registry.isBundled('alpha', layers)).toBe(true);
    expect(registry.isBundled('beta', layers)).toBe(false);
  });

  test('a missing layer directory is normal, not an error', () => {
    const layers = fixture({ alpha: DEFAULT });
    fs.rmSync(layers.overlayDir, { recursive: true });
    expect(Object.keys(registry.loadUpstreams(layers))).toStrictEqual(['alpha']);
  });

  test('the default layers are the package servers dir and the overlay env seam', (t) => {
    t.after(() => { delete process.env.MCP_ROUTER_SERVERS_DIR; });
    process.env.MCP_ROUTER_SERVERS_DIR = '/tmp/some-overlay';
    const layers = registry.layers();
    expect(layers.bundledDir).toBe(path.join(__dirname, '..', 'servers'));
    expect(layers.overlayDir).toBe('/tmp/some-overlay');
  });
});
