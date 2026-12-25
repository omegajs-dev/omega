// Tests for src/lib/gitignore.js and the workspace `gitignore` op: the brand
// root and company root .gitignore speak the one marker engine, a Default
// section the framework rewrites on every manage and a Custom section kept
// verbatim. Real files in a temp dir, no mocks.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { ensureMarkedFile } = require('@omega.js/devkit/marked-file');
const { renderBrandGitignore, renderCompanyGitignore } = require('../../../src/lib/gitignore.js');
const gitignoreOp = require('../../../src/services/workspace/ensure/gitignore.js');

const DEFAULT = '# ========== Default Values ==========';
const CUSTOM = '# ========== Custom Values ==========';
const EM_DASH = String.fromCharCode(0x2014);
const PRIVATE_SETTINGS = '.claude/settings.local.json';

function readGitignore(root) {
  return fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
}

// The Default half's entries (comments and blanks dropped) and the Custom half.
function halves(contents) {
  const [head, custom] = contents.split(`${CUSTOM}\n`);
  const entries = head.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  return { entries, custom };
}

// A brand born before the markers: the scaffold's old file plus the appender's
// blocks, em-dash headers and all.
const UNMARKED_BRAND = [
  '# Dependencies',
  'node_modules/',
  '',
  `# OMEGA manager state (derived data ${EM_DASH} never committed)`,
  '.omega/',
  '',
  '# Secrets',
  '.env',
  '',
  `# Run logs (truncated on every launch ${EM_DASH} never committed)`,
  'logs/',
  '',
  `# Secrets ${EM_DASH} the environment overlays beside .env`,
  '.env.*',
  '',
].join('\n');

describe('gitignore', () => {
  // ─── The templates ───────────────────────────────────────────────────────────
  test('gitignore: the brand template is the marked file: every framework entry under Default, Custom empty', () => {
    const contents = renderBrandGitignore();
    assert.strictEqual(contents.split('\n')[0], DEFAULT);
    assert.ok(contents.endsWith(`\n\n${CUSTOM}\n`), 'the Custom section is only its marker line');
    const { entries, custom } = halves(contents);
    assert.deepStrictEqual(entries.filter((entry) => entry !== PRIVATE_SETTINGS), ['node_modules/', 'dist/', '.omega/', 'logs/', 'test/e2e/.logs/', '.env', '.env.*', '.DS_Store']);
    assert.strictEqual(custom, '');
  });

  test('a scaffolded brand\'s .gitignore lists .claude/settings.local.json, and git ignores the file', () => {
    const { entries } = halves(renderBrandGitignore());
    assert.strictEqual(entries.filter((entry) => entry === PRIVATE_SETTINGS).length, 1, 'listed once, in the Default section');

    // The private file names a path on one machine: git must never pick it up
    const root = mkTmp('omega-gitignore-');
    run('git', ['init', '-q', root]);
    fs.writeFileSync(path.join(root, '.gitignore'), renderBrandGitignore());
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(path.join(root, PRIVATE_SETTINGS), '{}\n');
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{}\n');

    assert.strictEqual(run('git', ['-C', root, 'check-ignore', '-q', PRIVATE_SETTINGS]).status, 0, 'the private file is ignored');
    assert.strictEqual(run('git', ['-C', root, 'check-ignore', '-q', '.claude/settings.json']).status, 1, 'the committed file is not');
  });

  test('a brand whose .gitignore lacks .claude/settings.local.json heals the entry into its Default section', () => {
    const root = mkTmp('omega-gitignore-');
    const before = `${DEFAULT}\nnode_modules/\ndist/\n.omega/\nlogs/\ntest/e2e/.logs/\n.env\n.env.*\n.DS_Store\n\n${CUSTOM}\nmine/\n`;
    fs.writeFileSync(path.join(root, '.gitignore'), before);

    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'healed');
    const { entries, custom } = halves(readGitignore(root));
    assert.ok(entries.includes(PRIVATE_SETTINGS));
    assert.strictEqual(custom, 'mine/\n');
  });

  test('gitignore: the company template is the marked file with the unshareable half', () => {
    const contents = renderCompanyGitignore();
    assert.strictEqual(contents.split('\n')[0], DEFAULT);
    assert.deepStrictEqual(halves(contents), { entries: ['.env', '.env.*', '.omega/'], custom: '' });
  });

  // ─── The marked-file writer, on each template ────────────────────────────────
  test('gitignore: a missing file is created from the template, then present', () => {
    const root = mkTmp('omega-gitignore-');
    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'created');
    assert.strictEqual(readGitignore(root), renderBrandGitignore());
    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'present');
  });

  test('gitignore: an unmarked brand file of framework lines only converges to the template', () => {
    const root = mkTmp('omega-gitignore-');
    fs.writeFileSync(path.join(root, '.gitignore'), UNMARKED_BRAND);

    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'converged');
    assert.strictEqual(readGitignore(root), renderBrandGitignore(), 'every old header and entry was the framework\'s');
    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'present', 'a second run writes nothing');
  });

  test('gitignore: an unmarked file keeps every consumer line under Custom, nothing duplicated', () => {
    const root = mkTmp('omega-gitignore-');
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\ntest/e2e/.logs/\n\n# Omega manager state (durable IDs + per-run output)\n.omega/\n\n# my own\n*.log\n');

    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'converged');
    const contents = readGitignore(root);
    assert.strictEqual(contents, `${renderBrandGitignore()}# my own\n*.log\n`);
    for (const entry of ['node_modules/', 'test/e2e/.logs/']) {
      assert.strictEqual(contents.split('\n').filter((line) => line === entry).length, 1, entry);
    }
    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'present');
  });

  test('gitignore: a marked file heals its Default section and keeps the Custom section verbatim', () => {
    const root = mkTmp('omega-gitignore-');
    fs.writeFileSync(path.join(root, '.gitignore'), `${DEFAULT}\nnode_modules/\nretired-by-the-framework/\n\n${CUSTOM}\nmy-secret-dir/\n`);

    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'healed');
    assert.strictEqual(readGitignore(root), `${renderBrandGitignore()}my-secret-dir/\n`);
    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore()), 'present');
  });

  test('gitignore: a dry run returns the verdict and writes nothing', () => {
    const root = mkTmp('omega-gitignore-');
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    assert.strictEqual(ensureMarkedFile(root, '.gitignore', renderBrandGitignore(), { dryRun: true }), 'converged');
    assert.strictEqual(readGitignore(root), 'node_modules/\n');

    const empty = mkTmp('omega-gitignore-');
    assert.strictEqual(ensureMarkedFile(empty, '.gitignore', renderBrandGitignore(), { dryRun: true }), 'created');
    assert.strictEqual(fs.existsSync(path.join(empty, '.gitignore')), false);
  });

  // ─── The workspace op: the brand root and the company root ───────────────────
  test('gitignore op: converges the brand root and the company root, each from its own template, then is a no-op', async (t) => {
    const brandRoot = mkTmp('omega-gitignore-');
    const companyRoot = path.join(mkTmp('omega-gitignore-'), 'company');
    fs.mkdirSync(companyRoot);
    fs.writeFileSync(path.join(brandRoot, '.gitignore'), UNMARKED_BRAND);
    fs.writeFileSync(path.join(companyRoot, '.gitignore'), '# Secrets: the shared .env and its per-environment overlays\n.env\n.env.*\n\n.omega/\nshared-scratch/\n');

    const logged = captureConsole(t);
    const result = await gitignoreOp({ brandRoot, companyRoot });
    assert.deepStrictEqual(result.output, { gitignore: { brand: 'converged', company: 'converged' } });
    assert.ok(logged.every((line) => !/undefined|Custom section kept/.test(line)), logged.join('\n'));
    assert.strictEqual(readGitignore(brandRoot), renderBrandGitignore());
    assert.strictEqual(readGitignore(companyRoot), `${renderCompanyGitignore()}shared-scratch/\n`);

    assert.strictEqual(await gitignoreOp({ brandRoot, companyRoot }), null, 'a second run writes nothing');
  });

  test('gitignore op: a brand with no company heals the brand root alone', async () => {
    const brandRoot = mkTmp('omega-gitignore-');
    const result = await gitignoreOp({ brandRoot, companyRoot: null });
    assert.deepStrictEqual(result.output, { gitignore: { brand: 'created' } });
    assert.strictEqual(readGitignore(brandRoot), renderBrandGitignore());
  });

  test('the workspace op under --dry-run plans the heal and writes nothing', async () => {
    const root = mkTmp('omega-gitignore-');
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');

    const result = await gitignoreOp({ brandRoot: root, options: { dryRun: true } });

    assert.strictEqual(readGitignore(root), 'node_modules/\n');
    assert.deepStrictEqual(result.output, { gitignore: { brand: 'planned' } });
  });
});
