/**
 * CLI + scaffolding invariants: the dispatch table maps every alias to a
 * real command file, scaffoldDefaults applies the REAL file map to a temp
 * consumer (rename rules, marker merges, templating, idempotency), the
 * omega.json5 seed passes the real config loader, and the CI template is
 * genuinely Ruby-free. The bin itself is exercised once end-to-end.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, verbEnv } = require('@omega.js/web/test');
const { loadInitHooks } = require('../../dist/vendor/devkit/test/init-hooks.js');

const Main = require('../../dist/cli.js');
const { scaffoldDefaults, FILE_MAP } = require('../../dist/scaffold.js');
const { ensureTarget } = require('../../dist/commands/lib/ensure-target.js');
const { loadConfig } = require('../../dist/vendor/config/index.js');
const { renderGitattributes } = require('../../dist/vendor/devkit/gitattributes.js');

const { WEB } = require('../lib/web-target.js');
const quiet = { log() {}, warn() {}, error() {} };

function tmpConsumer() {
  return mkTmp('omega-cli-');
}

/**
 * A brand whose one target, web, every verb's ensureTarget has run on.
 * @param {string} [node] - The brand config's `node` line, as written
 * @returns {{brandRoot: string, targetDir: string}}
 */
function ensuredBrand(node = '') {
  const brandRoot = tmpConsumer();
  const targetDir = path.join(brandRoot, 'targets', 'web');
  fs.mkdirSync(path.join(brandRoot, 'config'));
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, ${node} targets: { web: { type: 'web' } } }\n`);
  fs.mkdirSync(targetDir, { recursive: true });
  ensureTarget({ projectDir: targetDir });
  return { brandRoot, targetDir };
}

describe('cli', () => {
  test('a value-LESS flag is true and never eats the next token', () => {
    const { BOOLEAN_FLAGS } = require('../../dist/cli-run.js');
    const { parseArgv } = require('../../dist/vendor/devkit/argv.js');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    for (const flag of ['dry-run', 'major', 'force-fresh', 'https']) {
      const argv = parse(['update', `--${flag}`, 'extra']);
      assert.strictEqual(argv[flag], true, `--${flag}`);
      assert.deepStrictEqual(argv._, ['update', 'extra'], `--${flag}`);
    }

    // --https is the negation lane the dev server reads (`options.https !== false`).
    assert.strictEqual(parse(['dev', '--no-https']).https, false);

    // A value flag needs no declaration at all: the audit gates keep their numbers.
    assert.strictEqual(parse(['audit', '--max-lcp', '1300']).maxLcp, '1300');

    // A test run's switch comes off its verb row, so it keeps the path after it with no word here.
    assert.deepStrictEqual(parse(['test', '--extended', 'test/x.test.js'])._, ['test', 'test/x.test.js']);
  });

  test('update: --dry-run reaches devkit runUpdate as dryRun, and a bare run installs', async () => {
    const devkitUpdate = require('../../dist/vendor/devkit/update.js');
    const { BOOLEAN_FLAGS } = require('../../dist/cli-run.js');
    const { parseArgv } = require('../../dist/vendor/devkit/argv.js');
    const commandFile = require.resolve('../../dist/commands/update.js');

    // The command destructures runUpdate at load, so the stub lands before a fresh require
    async function run(args) {
      const original = devkitUpdate.runUpdate;
      const seen = [];
      devkitUpdate.runUpdate = async (options) => { seen.push(options); };
      delete require.cache[commandFile];
      try {
        await require(commandFile)(parseArgv(args, { booleans: BOOLEAN_FLAGS }));
      } finally {
        devkitUpdate.runUpdate = original;
        delete require.cache[commandFile];
      }
      assert.strictEqual(seen.length, 1, 'the command called runUpdate once');
      return seen[0];
    }

    assert.strictEqual((await run(['update', '--dry-run'])).dryRun, true);
    assert.ok(!(await run(['update'])).dryRun, 'a bare run is not a dry run');
  });

  test('dispatch table: every aliased command has a command file', () => {
    const { commandsDir, aliases, defaultCommand } = Main.config;
    assert.strictEqual(defaultCommand, 'help', 'OMEGA convention: bare `omega` prints help');

    for (const name of Object.keys(aliases)) {
      assert.ok(fs.existsSync(path.join(commandsDir, `${name}.js`)), `commands/${name}.js exists`);
    }

    // The full verb surface is present; the link flip (`omega i`) is the brand root's, never a target's
    for (const name of ['dev', 'build', 'deploy', 'update', 'translate', 'audit', 'test', 'clean', 'version']) {
      assert.ok(aliases[name], `${name} is routed`);
    }

    // -t = test on EVERY framework (mirrored-implementation rule):
    // translate deliberately carries no single-letter alias.
    assert.ok(aliases.test.includes('-t'), '-t routes to test');
    assert.ok(!aliases.translate.includes('-t'), 'translate has no -t');
  });

  test('scaffold: files land with rename rules applied, no pages, no Ruby', () => {
    const root = tmpConsumer();
    const result = scaffoldDefaults({ outputDir: root, logger: quiet });

    // `_.` renames + templating
    for (const file of ['.gitignore', 'AGENTS.md', '.github/workflows/build.yml', 'config/omega.json5']) {
      assert.ok(fs.existsSync(path.join(root, file)), `${file} scaffolded`);
    }

    // No `.env` scaffolds: humans and the manager edit the brand root's and its
    // company's, a target .env is an optional per-key override a HUMAN
    // writes, and no machine writes one.
    assert.ok(!fs.existsSync(path.join(root, '.env')), 'no target .env is scaffolded');

    // A standalone project root gets the same AGENTS.md a brand root does: the
    // manager import under Default, its own notes under Custom. Claude Code reads AGENTS.md
    // natively, so no CLAUDE.md scaffolds beside it.
    assert.strictEqual(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), '<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\n', 'no generated heading');
    assert.deepStrictEqual(result.written.filter((file) => file === 'AGENTS.md'), ['AGENTS.md'], 'the write is recorded');
    assert.ok(!fs.existsSync(path.join(root, 'CLAUDE.md')), 'a fresh scaffold writes no CLAUDE.md');

    // src/ seed dirs exist (via .gitkeep), but NO default pages are copied: the
    // ~60-page default set is virtual, served from the package. The one file
    // there is the example walkthrough, inert by its .txt suffix.
    assert.ok(fs.existsSync(path.join(root, 'src', 'pages')), 'src/pages seeded');
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'src', 'pages')), ['example.md.txt'], 'zero pages copied: only the example walkthrough');

    // Ruby is gone
    assert.ok(!fs.existsSync(path.join(root, 'Gemfile')), 'no Gemfile');
    assert.ok(!fs.existsSync(path.join(root, 'src', '_config.yml')), 'no _config.yml');
    const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'build.yml'), 'utf8');
    assert.ok(!/setup-ruby|bundle install|gem install|RUBY_VERSION|BUNDLER_VERSION/.test(workflow), 'CI workflow has no Ruby steps');
    assert.ok(workflow.includes("NODE_VERSION: '24'"), 'CI workflow node version templated');
    assert.ok(workflow.includes('${{ secrets.GH_TOKEN }}'), 'GitHub secret syntax survived templating');
    assert.ok(workflow.includes('@omega.js/web/bin/omega" deploy --direct'), 'CI builds AND publishes through the framework verb, run by its own bin file: one implementation for both lanes');
    assert.ok(!workflow.includes('--workspace'), 'a standalone target declares no workspaces, so its install names none');
    assert.ok(!workflow.includes('omega setup'), 'the retired setup command is gone from CI');

    assert.ok(result.written.length >= 6, `first run writes the tree (${result.written.length})`);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: omega.json5 seed passes the real config loader for target web', () => {
    const root = tmpConsumer();
    scaffoldDefaults({ outputDir: root, logger: quiet });

    const { config, errors, enabled } = loadConfig(root, 'web');
    assert.deepStrictEqual(errors, [], 'seed validates clean');
    assert.strictEqual(enabled, true, 'web target enabled by key presence');
    assert.strictEqual(config.theme.id, 'classy', 'theme seeded');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: marker merges preserve the Custom section; reruns are idempotent', () => {
    const root = tmpConsumer();
    scaffoldDefaults({ outputDir: root, logger: quiet });

    // Consumer customizes below the markers, and hand-writes a target .env: the
    // optional per-key override that is the only way a target .env exists.
    fs.writeFileSync(path.join(root, '.env'), 'MY_CUSTOM_KEY="hello"\n');
    fs.appendFileSync(path.join(root, '.gitignore'), '/my-custom-dir\n');
    fs.appendFileSync(path.join(root, '.gitattributes'), '*.psd binary\n');

    const second = scaffoldDefaults({ outputDir: root, logger: quiet });
    assert.ok(fs.readFileSync(path.join(root, '.env'), 'utf8').includes('MY_CUSTOM_KEY="hello"'), 'the hand-written .env is never touched');
    assert.ok(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').includes('/my-custom-dir'), '.gitignore custom preserved');
    assert.ok(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8').endsWith('# ========== Custom Values ==========\n*.psd binary\n'), '.gitattributes custom preserved');
    // The CI secrets block is the schema's set PLUS what only the composed .env
    // can name: a key the schema never declared is the consumer's own, read only
    // by their workflow step. So the rerun rewrites exactly the workflow, with
    // the key NAME.
    assert.deepStrictEqual(second.written, ['.github/workflows/build.yml'], 'a new .env key re-renders the block, and nothing else');
    assert.ok(fs.readFileSync(path.join(root, '.github', 'workflows', 'build.yml'), 'utf8').includes('MY_CUSTOM_KEY: ${{ secrets.MY_CUSTOM_KEY }}'), "a key the schema does not know is the consumer's own and reaches the workflow env block");
    assert.ok(!fs.readFileSync(path.join(root, '.github', 'workflows', 'build.yml'), 'utf8').includes('hello'), 'the block carries key NAMES, never a value');

    // omega.json5 stabilizes after one merge cycle: run three, expect the third clean
    scaffoldDefaults({ outputDir: root, logger: quiet });
    const third = scaffoldDefaults({ outputDir: root, logger: quiet });
    assert.strictEqual(third.written.length + third.merged.length, 0, 'fully idempotent');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: test/ gets the README and the _init.js hook; the README heals its framework section, the Custom section stays', () => {
    const root = tmpConsumer();
    scaffoldDefaults({ outputDir: root, logger: quiet });

    const readme = path.join(root, 'test', 'README.md');
    const init = path.join(root, 'test', '_init.js');
    const fresh = fs.readFileSync(readme, 'utf8');
    assert.ok(fresh.startsWith('<!-- ========== Default Values ========== -->\n# Project tests\n'), 'the README opens on the Default marker');
    assert.ok(fresh.endsWith('<!-- ========== Custom Values ========== -->\n'), 'and closes on the Custom one');
    assert.match(fresh, /\| `test\/build\/` \|/, 'it names the build layer');
    assert.match(fresh, /\| `test\/pages\/` \|/, 'and the pages layer');
    const hooks = loadInitHooks([{ dir: path.dirname(init), label: 'project' }], { projectRoot: root, factoryArgs: { config: {} } });
    assert.deepStrictEqual(hooks.map((hook) => hook.file), [init], 'the scaffolded _init.js loads through the one test/_init.js loader');

    // The framework owns the README's Default section; the project owns Custom
    // and the whole _init.js, so a rerun heals the one and keeps the others.
    const custom = "## This project's suites\n\n- `build/home.test.js`: our home page.\n";
    fs.writeFileSync(readme, `<!-- ========== Default Values ========== -->\n# Project tests\n\nAn older framework text.\n\n<!-- ========== Custom Values ========== -->\n${custom}`);
    fs.writeFileSync(init, 'export default () => ({ async setup() { /* ours */ } });\n');
    scaffoldDefaults({ outputDir: root, logger: quiet });

    assert.strictEqual(fs.readFileSync(readme, 'utf8'), `${fresh}${custom}`);
    assert.strictEqual(fs.readFileSync(init, 'utf8'), 'export default () => ({ async setup() { /* ours */ } });\n', 'the project\'s _init.js is never overwritten');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: a marked .gitignore Custom section stays verbatim', () => {
    const root = tmpConsumer();
    const template = fs.readFileSync(path.join(WEB, 'scaffold', '_.gitignore'), 'utf8');
    const withCustom = (custom) => template.replace(/# ========== Custom Values ==========\n$/, `# ========== Custom Values ==========\n${custom}`);
    const boilerplate = withCustom('# Add your custom ignore patterns below this line\n# ...\n');
    fs.writeFileSync(path.join(root, '.gitignore'), boilerplate);

    scaffoldDefaults({ outputDir: root, logger: quiet });

    assert.strictEqual(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), boilerplate, 'a Custom section of old boilerplate is the brand\'s, kept byte for byte');

    const mixed = withCustom('# Add your custom ignore patterns below this line\n# ...\n/my-custom-dir\n');
    fs.writeFileSync(path.join(root, '.gitignore'), mixed);
    scaffoldDefaults({ outputDir: root, logger: quiet });
    assert.strictEqual(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), mixed, 'a Custom section carrying a consumer line stays verbatim');

    const again = scaffoldDefaults({ outputDir: root, logger: quiet });
    assert.deepStrictEqual(again.merged.filter((file) => file === '.gitignore'), [], 'a second run does not write it');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: a website used alone gets the content list at its root, an unmarked old file converges onto it, and a second run writes nothing', () => {
    const list = renderGitattributes();
    const attributes = (root) => path.join(root, '.gitattributes');
    const fresh = tmpConsumer();
    scaffoldDefaults({ outputDir: fresh, logger: quiet });
    assert.strictEqual(fs.readFileSync(attributes(fresh), 'utf8'), list);

    const old = tmpConsumer();
    fs.writeFileSync(attributes(old), '# Machine-written translation string caches\ntranslations/** linguist-generated=true\n*.psd binary\n');
    scaffoldDefaults({ outputDir: old, logger: quiet });
    const converged = fs.readFileSync(attributes(old), 'utf8');
    assert.ok(converged.startsWith(list), converged);
    assert.ok(converged.slice(list.length).split('\n').includes('*.psd binary'), `the site's own line is kept under Custom\n${converged}`);

    const { mtimeMs } = fs.statSync(attributes(old));
    scaffoldDefaults({ outputDir: old, logger: quiet });
    assert.strictEqual(fs.statSync(attributes(old)).mtimeMs, mtimeMs);
  });

  // The list stands once, at the brand root; a line a brand added to an old copy still counts for git.
  test('scaffold: a target in a brand gets no .gitattributes, and an old copy stays byte for byte', () => {
    const { targetDir } = ensuredBrand();
    const copy = path.join(targetDir, '.gitattributes');
    assert.strictEqual(fs.existsSync(copy), false);

    const old = '# ========== Default Values ==========\ntranslations/** linguist-generated=true\n\n# ========== Custom Values ==========\n*.psd binary\n';
    fs.writeFileSync(copy, old);
    ensureTarget({ projectDir: targetDir });

    assert.strictEqual(fs.readFileSync(copy, 'utf8'), old);
  });

  test('scaffold: consumer omega.json5 values win the JSON5 merge', () => {
    const root = tmpConsumer();
    scaffoldDefaults({ outputDir: root, logger: quiet });

    const configPath = path.join(root, 'config', 'omega.json5');
    fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace("id: 'my-brand'", "id: 'real-brand'"));
    scaffoldDefaults({ outputDir: root, logger: quiet });

    const { config } = loadConfig(root, 'web');
    assert.strictEqual(config.brand.id, 'real-brand', 'consumer value survived the defaults merge');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('FILE_MAP: src/ is consumer-owned after seeding', () => {
    assert.strictEqual(FILE_MAP['**/*'].overwrite, false, 'nothing clobbers consumer files by default');
    assert.strictEqual(FILE_MAP['.github/workflows/build.yml'].overwrite, true, 'CI workflow re-syncs every setup');
  });

  test('scaffold: a brand target gets NO local-level config, a standalone project keeps its seed', () => {
    const root = tmpConsumer();
    const targetDir = path.join(root, 'brand', 'targets', 'web');
    const targetConfig = path.join(targetDir, 'config', 'omega.json5');
    fs.mkdirSync(path.join(root, 'brand', 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, targets: { web: { type: 'web' } } }\n");
    fs.mkdirSync(targetDir, { recursive: true });

    // Fresh scaffold AND every rerun: the local config never appears, so a file
    // the target omits stays omitted.
    scaffoldDefaults({ outputDir: targetDir, logger: quiet });
    assert.ok(!fs.existsSync(targetConfig), 'the brand root config is the config');

    scaffoldDefaults({ outputDir: targetDir, logger: quiet });
    assert.ok(!fs.existsSync(targetConfig), 'a rerun does not re-seed it');

    const { config } = loadConfig(targetDir, 'web');
    assert.strictEqual(config.brand.id, 'acme', 'brand root identity resolves for the target');
    assert.strictEqual(config.brand.name, 'Acme', 'no My Brand shadowing');

    // The local file is the standalone ESCAPE HATCH: authored, it survives setup.
    fs.mkdirSync(path.dirname(targetConfig), { recursive: true });
    fs.writeFileSync(targetConfig, '{ targets: { web: { language: "es" } } }\n');
    scaffoldDefaults({ outputDir: targetDir, logger: quiet });
    assert.strictEqual(fs.readFileSync(targetConfig, 'utf8'), '{ targets: { web: { language: "es" } } }\n', 'an authored local config is never touched');

    // No brand config above → the standalone lane still seeds the full template.
    const standalone = path.join(root, 'standalone');
    fs.mkdirSync(standalone, { recursive: true });
    scaffoldDefaults({ outputDir: standalone, logger: quiet });
    assert.ok(fs.existsSync(path.join(standalone, 'config', 'omega.json5')), 'a standalone project keeps the seed');

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: setup names the seed mode it detected', () => {
    const root = tmpConsumer();

    // Standalone: the full template lane
    const standaloneLines = [];
    scaffoldDefaults({ outputDir: root, logger: { ...quiet, log: (m) => standaloneLines.push(m) } });
    const standaloneMode = standaloneLines.filter((m) => /standalone project/.test(m));
    assert.strictEqual(standaloneMode.length, 1, 'exactly one mode line');
    assert.match(standaloneMode[0], /standalone project/, 'names the mode');
    assert.match(standaloneMode[0], /full config template/, 'names the consequence');

    // Brand monorepo: the no-target-config lane
    const targetDir = path.join(root, 'brand', 'targets', 'web');
    fs.mkdirSync(path.join(root, 'brand', 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, targets: { web: { type: 'web' } } }\n");
    fs.mkdirSync(targetDir, { recursive: true });

    const brandLines = [];
    scaffoldDefaults({ outputDir: targetDir, logger: { ...quiet, log: (m) => brandLines.push(m) } });
    const brandMode = brandLines.filter((m) => /brand monorepo detected/.test(m));
    assert.strictEqual(brandMode.length, 1, 'exactly one mode line');
    assert.match(brandMode[0], /brand monorepo detected/, 'names the mode');
    assert.match(brandMode[0], /no target-level config seed/, 'names the consequence');
    assert.match(brandMode[0], /brand root/, 'says where the docs went');

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: a hand-written unmarked AGENTS.md converges, keeping the consumer notes under the Custom marker', () => {
    const root = tmpConsumer();
    fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Acme notes\n\nOur deploy needs the VPN up.\n');
    const warnings = [];
    const result = scaffoldDefaults({ outputDir: root, logger: { ...quiet, warn: (m) => warnings.push(m) } });

    assert.strictEqual(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), '<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\n# Acme notes\n\nOur deploy needs the VPN up.\n');
    assert.ok(result.merged.includes('AGENTS.md'), 'the convergence is recorded');
    assert.ok(warnings.some((m) => m.includes('Converged AGENTS.md')), 'the convergence is loud');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: inside a brand monorepo the per-target agent docs never scaffold and framework-owned copies sweep (brand doc unification)', () => {
    const root = tmpConsumer();
    const targetDir = path.join(root, 'brand', 'targets', 'web');
    fs.mkdirSync(targetDir, { recursive: true });

    // Standalone scaffold first (no brand config yet): the per-target agent docs land.
    scaffoldDefaults({ outputDir: targetDir, logger: quiet });
    assert.ok(fs.existsSync(path.join(targetDir, 'AGENTS.md')), 'a standalone project root gets its AGENTS.md');
    assert.ok(!fs.existsSync(path.join(targetDir, 'CLAUDE.md')), 'no scaffold writes a CLAUDE.md');

    // Wrap it in a brand monorepo: the next setup sweeps the untouched copy.
    fs.mkdirSync(path.join(root, 'brand', 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, targets: { web: { type: 'web' } } }\n");
    const swept = scaffoldDefaults({ outputDir: targetDir, logger: quiet });
    assert.deepStrictEqual(swept.removed, ['AGENTS.md'], 'the framework-owned per-target AGENTS.md is swept');
    assert.ok(!fs.existsSync(path.join(targetDir, 'AGENTS.md')), 'the brand root is the doc home');

    // Rerun never resurrects them.
    scaffoldDefaults({ outputDir: targetDir, logger: quiet });
    assert.ok(!fs.existsSync(path.join(targetDir, 'AGENTS.md')), 'reruns do not resurrect the per-target doc');
    assert.ok(!fs.existsSync(path.join(targetDir, 'CLAUDE.md')), 'reruns write no CLAUDE.md');

    // Consumer content is never destroyed: real notes below the Custom marker keep the file.
    const warnings = [];
    fs.writeFileSync(path.join(targetDir, 'AGENTS.md'),
      '# ========== Default Values ==========\nframework guidance\n\n# ========== Custom Values ==========\nOur deploy needs the VPN up.\n');
    const kept = scaffoldDefaults({ outputDir: targetDir, logger: { ...quiet, warn: (m) => warnings.push(m) } });
    assert.deepStrictEqual(kept.removed, []);
    assert.match(fs.readFileSync(path.join(targetDir, 'AGENTS.md'), 'utf8'), /VPN/, 'consumer content survives');
    assert.ok(warnings.some((m) => m.includes('consumer content')), 'a move-it-to-the-brand-root warning prints');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('scaffold: a brand target scaffolds NO per-target .github/: its CI composes into the brand root', () => {
    const root = tmpConsumer();
    const brandRoot = path.join(root, 'brand');
    const targetDir = path.join(brandRoot, 'targets', 'web');
    fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, targets: { web: { type: 'web' } } }\n");
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, '.env'), 'CLOUDFLARE_TOKEN=cf\n');

    scaffoldDefaults({ outputDir: targetDir, logger: quiet });

    // GitHub runs workflows from the repo root ONLY: a per-target copy is dead.
    assert.ok(!fs.existsSync(path.join(targetDir, '.github')), 'no per-target .github/ in a brand monorepo');

    const composedPath = path.join(brandRoot, '.github', 'workflows', 'web-build.yml');
    assert.ok(fs.existsSync(composedPath), 'the target workflow composed into the brand root');

    const composed = fs.readFileSync(composedPath, 'utf8');
    // The scoping MECHANISM is devkit's (`working-directory`, block or per step);
    // what web owes the brand is that CI runs the target, not the repo root.
    assert.match(composed, /working-directory: targets\/web/, 'run steps execute in the target dir');
    assert.match(composed, /^name: .+ \(targets\/web\)$/m, 'the Actions list tells the targets apart');
    assert.match(composed, /^ {2}group: web-\$\{\{ github\.ref \}\}$/m, 'per-target concurrency: one target never cancels another');

    // The scaffold's own token pass still ran: node version + the .env secrets block.
    assert.ok(composed.includes("NODE_VERSION: '24'"), 'the node version templated');
    assert.ok(composed.includes('OMEGA_LICENSE_KEY: ${{ secrets.OMEGA_LICENSE_KEY }}'), "the schema's web delivery set reached the composed env block");
    assert.ok(!composed.includes('{{ githubSecrets }}'), 'no unrendered token survives');

    // Idempotent: a setup rerun rewrites that one file and never adds another.
    scaffoldDefaults({ outputDir: targetDir, logger: quiet });
    assert.deepStrictEqual(fs.readdirSync(path.join(brandRoot, '.github', 'workflows')), ['web-build.yml'], 'one file per app, rerun-stable');
    assert.strictEqual(fs.readFileSync(composedPath, 'utf8'), composed, 'the rerun composed the same bytes');

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('node version: a project used alone gets the root .nvmrc and devEngines, and no engines', () => {
    const root = tmpConsumer();
    ensureTarget({ projectDir: root });

    assert.strictEqual(fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim(), 'v24');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.deepStrictEqual(manifest.devEngines, { runtime: { name: 'node', version: '^24' } });
    assert.strictEqual('engines' in manifest, false);
  });

  // The brand root's two files cover every target: one inside it could name another Node.
  test('node version: a brand target gets no .nvmrc, no engines and no devEngines', () => {
    const { targetDir } = ensuredBrand();

    assert.strictEqual(fs.existsSync(path.join(targetDir, '.nvmrc')), false);
    const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
    assert.deepStrictEqual(Object.keys(manifest).filter((key) => /engines/i.test(key)), []);
  });

  test("node version: the workflow runs on the brand's own node.toolchain", () => {
    const { brandRoot } = ensuredBrand('node: { toolchain: 26 },');

    const workflow = fs.readFileSync(path.join(brandRoot, '.github', 'workflows', 'web-build.yml'), 'utf8');
    assert.strictEqual(/^ {2}NODE_VERSION: '(.*)'$/m.exec(workflow)[1], '26');
  });

  test('bin: a bare `omega` prints help and scaffolds nothing (real process, real bin)', () => {
    const root = tmpConsumer();
    const out = execFileSync(process.execPath, [path.join(WEB, 'bin', 'omega')], { cwd: root, encoding: 'utf8' });

    assert.match(out, /Usage: omega <command>/, 'a bare invocation prints help');
    assert.ok(!/^ {2}setup\b/m.test(out), 'setup is not in the command list');
    assert.ok(!fs.existsSync(path.join(root, 'config', 'omega.json5')), 'help is inert: nothing is scaffolded');
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("the .env overlay the CLI loads is its verb's, whichever terminal it is typed in", () => {
    const root = tmpConsumer();
    for (const overlay of ['', '.development', '.testing', '.production']) fs.writeFileSync(path.join(root, `.env${overlay}`), `BRAND_PROBE="${overlay}"\n`);
    const boot = `require(${JSON.stringify(path.join(WEB, 'dist', 'cli.js'))}); process.stdout.write(process.env.BRAND_PROBE);`;
    const probe = (verb, env) => execFileSync(process.execPath, ['-e', boot, 'omega', verb], { cwd: root, env: verbEnv(env), encoding: 'utf8' });

    assert.strictEqual(probe('build', { TERM_PROGRAM: 'vscode' }), '.production');
    assert.strictEqual(probe('dev', { TERM_PROGRAM: 'iTerm.app' }), '.development');
    assert.strictEqual(probe('build', { TERM_PROGRAM: 'vscode', OMEGA_ENVIRONMENT: 'testing' }), '.testing', 'a lane that named an environment keeps it');
  });
});
