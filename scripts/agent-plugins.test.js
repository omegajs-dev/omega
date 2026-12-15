/**
 * agent-plugins tests: the one marketplace manifest at the repo root (`omega`),
 * the plugin manifest it points at, the shape of every skill the plugin ships,
 * its MCP declaration, and the plugin's one name across the tree.
 * Each hook has its own agent-plugins-<hook>.test.js beside this one.
 * Run: npm test -- scripts/agent-plugins.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, run, describeRun } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');

const { ROOT, readJson } = require('./agent-plugins-fixtures');

const MARKETPLACE = path.join(ROOT, '.claude-plugin', 'marketplace.json');
const SELF = path.relative(ROOT, __filename);

// The retired names no tracked file holds. The changelog and the register of
// retired shapes name the plugin's old second copy for good, and each suite
// proving an old record or key is left alone or taken out sets one on purpose.
const HISTORY = ['CHANGELOG.md', 'docs/shared/breaking-changes.md'];
const RETIRED_NAMES = {
  'omega-local': [...HISTORY, 'packages/manager/test/services/workspace/claude-settings.test.js'],
  'marketplace.local.json': HISTORY,
  'Omega-JS-Stack': ['packages/manager/test/services/workspace/claude-machine.test.js'],
};

// The skill's own frontmatter block, read without a YAML parser: the contract
// is two flat scalar keys, so a line scan is the whole job.
const frontmatter = (source) => {
  const match = source.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split('\n')) {
    const pair = line.match(/^([a-z-]+):\s*(.*)$/);
    if (pair) fields[pair[1]] = pair[2].trim();
  }
  return fields;
};

describe('agent-plugins', () => {
  test('marketplace: parses, names its owner, and lists at least one plugin', () => {
    const marketplace = readJson(MARKETPLACE);
    assert.strictEqual(marketplace.name, 'omega');
    assert.ok(marketplace.owner && marketplace.owner.name, 'owner.name is required');
    assert.ok(Array.isArray(marketplace.plugins) && marketplace.plugins.length > 0);
  });

  test('marketplace: every source resolves to a directory holding a manifest', () => {
    for (const entry of readJson(MARKETPLACE).plugins) {
      assert.ok(entry.name, 'a plugin entry needs a name');
      assert.ok(entry.source.startsWith('./'), `${entry.name}: source must be repo-relative`);

      const dir = path.join(ROOT, entry.source);
      assert.ok(fs.existsSync(dir), `${entry.name}: ${entry.source} does not exist`);

      const manifest = path.join(dir, '.claude-plugin', 'plugin.json');
      assert.ok(fs.existsSync(manifest), `${entry.name}: no .claude-plugin/plugin.json in ${entry.source}`);

      const plugin = readJson(manifest);
      assert.strictEqual(plugin.name, entry.name, `${entry.name}: manifest name disagrees with the marketplace`);
      assert.ok(plugin.description, `${entry.name}: manifest needs a description`);
      assert.match(plugin.version, /^\d+\.\d+\.\d+$/, `${entry.name}: version must be semver`);
    }
  });

  test('settings: the monorepo turns on omega@omega like a brand, and declares no omega marketplace', () => {
    const settings = readJson(path.join(ROOT, '.claude', 'settings.json'));

    assert.strictEqual(settings.enabledPlugins['omega@omega'], true);
    assert.strictEqual('omega' in (settings.extraKnownMarketplaces || {}), false, 'a declaration here would move the machine\'s own omega record');
  });

  test('settings: the brand writer speaks the name the manifest declares', () => {
    const names = require(path.join(ROOT, 'packages', 'manager', 'src', 'lib', 'claude-settings.js'));
    const published = readJson(MARKETPLACE);

    assert.strictEqual(names.MARKETPLACE_NAME, published.name);
    assert.strictEqual(names.PLUGIN_ID, `${published.plugins[0].name}@${published.name}`);
  });

  test('names: no tracked file holds the plugin\'s retired second copy or the repo\'s old GitHub name', () => {
    const hits = Object.entries(RETIRED_NAMES).flatMap(([name, standing]) => {
      const excluded = [SELF, ...standing].map((file) => `:(exclude)${file}`);
      const grep = run('git', ['grep', '-n', '-I', '-F', '-e', name, '--', '.', ...excluded], { cwd: ROOT });
      // git grep exits 1 when nothing matches, which is the passing case.
      assert.ok(grep.status === 0 || grep.status === 1, describeRun(grep));
      return grep.stdout.split('\n').filter(Boolean);
    });

    assert.deepStrictEqual(hits, [], 'one plugin name, omega, at the GitHub home omegajs-dev/omega');
  });

  test('skills: each one is bare-named, matches its directory, and describes itself', () => {
    for (const entry of readJson(MARKETPLACE).plugins) {
      const skillsDir = path.join(ROOT, entry.source, 'skills');
      if (!fs.existsSync(skillsDir)) continue;

      const dirs = fs.readdirSync(skillsDir, { withFileTypes: true })
        .filter((item) => item.isDirectory())
        .map((item) => item.name);

      for (const name of dirs) {
        const file = path.join(skillsDir, name, 'SKILL.md');
        assert.ok(fs.existsSync(file), `${name}: no SKILL.md`);

        const fields = frontmatter(fs.readFileSync(file, 'utf8'));
        assert.ok(fields, `${name}: SKILL.md has no frontmatter block`);
        assert.strictEqual(fields.name, name, `${name}: frontmatter name disagrees with the directory`);
        assert.ok(!fields.name.includes(':'), `${name}: skill names are bare — the plugin supplies the omega: namespace`);
        assert.ok(fields.description, `${name}: frontmatter needs a description`);
      }
    }
  });

  test('mcp: the plugin declares exactly one MCP server — the router', () => {
    const mcp = readJson(path.join(ROOT, 'agent-plugins', 'claude', '.mcp.json'));
    assert.deepStrictEqual(Object.keys(mcp.mcpServers), ['mcp-router']);
    assert.deepStrictEqual(mcp.mcpServers['mcp-router'], {
      type: 'stdio',
      command: 'node',
      args: ['${CLAUDE_PLUGIN_ROOT}/mcp-router-launch.js'],
    });
  });

  test('mcp: the router entry resolves to a real file from the plugin root', () => {
    const mcp = readJson(path.join(ROOT, 'agent-plugins', 'claude', '.mcp.json'));
    const pluginRoot = path.join(ROOT, 'agent-plugins', 'claude');
    const resolved = mcp.mcpServers['mcp-router'].args[0]
      .replace('${CLAUDE_PLUGIN_ROOT}', pluginRoot);
    assert.ok(fs.existsSync(path.resolve(resolved)), `no file at ${resolved}`);
  });
});
