// Tests for src/lib/gitignore.js and the workspace `gitignore` op: the brand
// root and company root .gitignore speak the one marker engine, a Default
// section the framework rewrites on every manage and a Custom section kept
// verbatim. Real files in a temp dir, no mocks.

const { describe, test, expect } = require('@omega.js/devkit/test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ensureGitignore, renderBrandGitignore, renderCompanyGitignore } = require('../src/lib/gitignore.js');
const gitignoreOp = require('../src/services/workspace/ensure/gitignore.js');

const DEFAULT = '# ========== Default Values ==========';
const CUSTOM = '# ========== Custom Values ==========';
const EM_DASH = String.fromCharCode(0x2014);
const PRIVATE_SETTINGS = '.claude/settings.local.json';

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'omega-gitignore-'));
}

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
    expect(contents.split('\n')[0]).toBe(DEFAULT);
    expect(contents.endsWith(`\n\n${CUSTOM}\n`), 'the Custom section is only its marker line').toBeTruthy();
    const { entries, custom } = halves(contents);
    expect(entries.filter((entry) => entry !== PRIVATE_SETTINGS)).toStrictEqual(['node_modules/', 'dist/', '.omega/', 'logs/', 'test/e2e/.logs/', '.env', '.env.*', '.DS_Store']);
    expect(custom).toBe('');
    expect(contents.includes(EM_DASH), 'no em dash').toBe(false);
  });

  test('case 7: a scaffolded brand\'s .gitignore lists .claude/settings.local.json, and git ignores the file', () => {
    const { entries } = halves(renderBrandGitignore());
    expect(entries.filter((entry) => entry === PRIVATE_SETTINGS).length, 'listed once, in the Default section').toBe(1);

    // The private file names a path on one machine: git must never pick it up
    const root = tmpdir();
    spawnSync('git', ['init', '-q', root]);
    fs.writeFileSync(path.join(root, '.gitignore'), renderBrandGitignore());
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(path.join(root, PRIVATE_SETTINGS), '{}\n');
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{}\n');

    expect(spawnSync('git', ['-C', root, 'check-ignore', '-q', PRIVATE_SETTINGS]).status, 'the private file is ignored').toBe(0);
    expect(spawnSync('git', ['-C', root, 'check-ignore', '-q', '.claude/settings.json']).status, 'the committed file is not').toBe(1);
  });

  test('case 7: a brand scaffolded before the private file heals the entry into its Default section', () => {
    const root = tmpdir();
    const before = `${DEFAULT}\nnode_modules/\ndist/\n.omega/\nlogs/\ntest/e2e/.logs/\n.env\n.env.*\n.DS_Store\n\n${CUSTOM}\nmine/\n`;
    fs.writeFileSync(path.join(root, '.gitignore'), before);

    expect(ensureGitignore(root, renderBrandGitignore())).toBe('healed');
    const { entries, custom } = halves(readGitignore(root));
    expect(entries.includes(PRIVATE_SETTINGS)).toBeTruthy();
    expect(custom).toBe('mine/\n');
  });

  test('gitignore: the company template is the marked file with the unshareable half', () => {
    const contents = renderCompanyGitignore();
    expect(contents.split('\n')[0]).toBe(DEFAULT);
    expect(halves(contents)).toStrictEqual({ entries: ['.env', '.env.*', '.omega/'], custom: '' });
  });

  // ─── ensureGitignore ─────────────────────────────────────────────────────────
  test('gitignore: a missing file is created from the template, then present', () => {
    const root = tmpdir();
    expect(ensureGitignore(root, renderBrandGitignore())).toBe('created');
    expect(readGitignore(root)).toBe(renderBrandGitignore());
    expect(ensureGitignore(root, renderBrandGitignore())).toBe('present');
  });

  test('gitignore: an unmarked brand file of framework lines only converges to the template', () => {
    const root = tmpdir();
    fs.writeFileSync(path.join(root, '.gitignore'), UNMARKED_BRAND);

    expect(ensureGitignore(root, renderBrandGitignore())).toBe('converged');
    expect(readGitignore(root), 'every old header and entry was the framework\'s').toBe(renderBrandGitignore());
    expect(ensureGitignore(root, renderBrandGitignore()), 'a second run writes nothing').toBe('present');
  });

  test('gitignore: an unmarked file keeps every consumer line under Custom, nothing duplicated', () => {
    const root = tmpdir();
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\ntest/e2e/.logs/\n\n# Omega manager state (durable IDs + per-run output)\n.omega/\n\n# my own\n*.log\n');

    expect(ensureGitignore(root, renderBrandGitignore())).toBe('converged');
    const contents = readGitignore(root);
    expect(contents).toBe(`${renderBrandGitignore()}# my own\n*.log\n`);
    for (const entry of ['node_modules/', 'test/e2e/.logs/']) {
      expect(contents.split('\n').filter((line) => line === entry).length, entry).toBe(1);
    }
    expect(ensureGitignore(root, renderBrandGitignore())).toBe('present');
  });

  test('gitignore: a marked file heals its Default section and keeps the Custom section verbatim', () => {
    const root = tmpdir();
    fs.writeFileSync(path.join(root, '.gitignore'), `${DEFAULT}\nnode_modules/\nretired-by-the-framework/\n\n${CUSTOM}\nmy-secret-dir/\n`);

    expect(ensureGitignore(root, renderBrandGitignore())).toBe('healed');
    expect(readGitignore(root)).toBe(`${renderBrandGitignore()}my-secret-dir/\n`);
    expect(ensureGitignore(root, renderBrandGitignore())).toBe('present');
  });

  test('gitignore: a dry run returns the verdict and writes nothing', () => {
    const root = tmpdir();
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    expect(ensureGitignore(root, renderBrandGitignore(), { dryRun: true })).toBe('converged');
    expect(readGitignore(root)).toBe('node_modules/\n');

    const empty = tmpdir();
    expect(ensureGitignore(empty, renderBrandGitignore(), { dryRun: true })).toBe('created');
    expect(fs.existsSync(path.join(empty, '.gitignore'))).toBe(false);
  });

  // ─── The workspace op: the brand root and the company root ───────────────────
  test('gitignore op: converges the brand root and the company root, each from its own template, then is a no-op', async () => {
    const brandRoot = tmpdir();
    const companyRoot = path.join(tmpdir(), 'company');
    fs.mkdirSync(companyRoot);
    fs.writeFileSync(path.join(brandRoot, '.gitignore'), UNMARKED_BRAND);
    fs.writeFileSync(path.join(companyRoot, '.gitignore'), '# Secrets: the shared .env and its per-environment overlays\n.env\n.env.*\n\n.omega/\nshared-scratch/\n');

    const logged = [];
    const log = console.log;
    console.log = (line) => logged.push(line);
    let result;
    try {
      result = await gitignoreOp({ brandRoot, companyRoot });
    } finally {
      console.log = log;
    }
    expect(result.output).toStrictEqual({ gitignore: { brand: 'converged', company: 'converged' } });
    expect(logged.every((line) => !/undefined|Custom section kept/.test(line)), logged.join('\n')).toBeTruthy();
    expect(readGitignore(brandRoot)).toBe(renderBrandGitignore());
    expect(readGitignore(companyRoot)).toBe(`${renderCompanyGitignore()}shared-scratch/\n`);

    expect(await gitignoreOp({ brandRoot, companyRoot }), 'a second run writes nothing').toBe(null);
  });

  test('gitignore op: a brand with no company heals the brand root alone', async () => {
    const brandRoot = tmpdir();
    const result = await gitignoreOp({ brandRoot, companyRoot: null });
    expect(result.output).toStrictEqual({ gitignore: { brand: 'created' } });
    expect(readGitignore(brandRoot)).toBe(renderBrandGitignore());
  });

  test('#971: the workspace op under --dry-run plans the heal and writes nothing', async () => {
    const root = tmpdir();
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');

    const result = await gitignoreOp({ brandRoot: root, options: { dryRun: true } });

    expect(readGitignore(root)).toBe('node_modules/\n');
    expect(result.output).toStrictEqual({ gitignore: { brand: 'planned' } });
  });
});
