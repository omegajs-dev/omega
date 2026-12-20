/**
 * agents-md: the one builder of every project-root AGENTS.md, brand root or a
 * framework used alone. The Default section imports the installed manager's
 * AGENTS.md, the Custom section holds the project's notes and survives every
 * path, an unmarked file converges with every line but the import kept, and a
 * brand target keeps none. Real directories in a temp-dir scratch, no mocks.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const agentsMd = require('../../src/agents-md.js');
const { DEFAULT_MARKER, CUSTOM_MARKER, sectionMarkers } = require('../../src/merge-line-files.js');

const { IMPORT_LINE, GUIDE_SUBPATH, ensureAgentsMd, resolveImportLine, retireAgentsMd, scaffoldAgentsMd } = agentsMd;
const MD = sectionMarkers('AGENTS.md');

// The one project-root shape: the import under Default, the notes under Custom.
function shaped(notes = '', importLine = IMPORT_LINE) {
  return `${MD.defaultMarker}\n${importLine}\n\n${MD.customMarker}\n${notes}`;
}

function read(dir, file) {
  return fs.readFileSync(path.join(dir, file), 'utf8');
}

// An old per-framework template's shape: it opens with the `#` Default marker,
// a framework section above the Custom marker, its boilerplate below it.
function oldTemplate(customBody) {
  return `${DEFAULT_MARKER}\n# OMEGA Backend consumer project\n\n## Framework\n\nframework guidance\n\n${CUSTOM_MARKER}\n\n## Project-specific notes\n\nAdd anything specific to THIS project here. Edits below this line are preserved across runs.\n${customBody}`;
}

// The defaults engine's result shape, the vocabulary scaffoldAgentsMd records into.
function engineResult() {
  return { written: [], merged: [], skipped: [], removed: [] };
}

function recordingLogger() {
  const lines = { log: [], warn: [] };
  return { lines, logger: { log: (m) => lines.log.push(m), warn: (m) => lines.warn.push(m), error() {} } };
}

describe('agents-md', () => {
  // ─── The import line and the scope walk ──────────────────────────────────────
  test('agents-md: the import line is the scope path to the manager\'s AGENTS.md', () => {
    assert.strictEqual(IMPORT_LINE, '@node_modules/@omega.js/manager/AGENTS.md');
  });

  test('agents-md: resolveImportLine walks up to a hoisted install and falls back to canonical', () => {
    const root = mkTmp('omega-agents-md-');
    const brand = path.join(root, 'targets', 'my-brand');
    fs.mkdirSync(brand, { recursive: true });
    assert.strictEqual(resolveImportLine(brand), IMPORT_LINE, 'nothing installed: the canonical project-local path');

    fs.mkdirSync(path.join(root, 'node_modules', '@omega.js', 'manager'), { recursive: true });
    assert.strictEqual(resolveImportLine(brand), `@../../${GUIDE_SUBPATH}`, 'hoisted two levels up');

    fs.mkdirSync(path.join(brand, 'node_modules', '@omega.js', 'manager'), { recursive: true });
    assert.strictEqual(resolveImportLine(brand), IMPORT_LINE, 'a project-local install wins');
  });

  test('agents-md: an @omega.js dir without the manager never wins the scope walk', () => {
    const root = mkTmp('omega-agents-md-');
    fs.mkdirSync(path.join(root, 'node_modules', '@omega.js', 'manager'), { recursive: true });
    const targetDir = path.join(root, 'targets', 'website');
    fs.mkdirSync(path.join(targetDir, 'node_modules', '@omega.js', 'web'), { recursive: true });

    assert.strictEqual(resolveImportLine(targetDir), `@../../${GUIDE_SUBPATH}`);
  });

  // ─── An old import line is a line like any other ────────────────────────────
  test('agents-md: an import of the old scope-level AGENTS.md lands under Custom with the notes', () => {
    const dir = mkTmp('omega-agents-md-');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '@node_modules/@omega.js/AGENTS.md\n\n# Notes survive\n');

    assert.strictEqual(ensureAgentsMd(dir), 'converged');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped('@node_modules/@omega.js/AGENTS.md\n\n# Notes survive\n'));
  });

  // ─── ensureAgentsMd ──────────────────────────────────────────────────────────
  test('agents-md: missing AGENTS.md is created: the import under Default, an empty Custom section, no heading', () => {
    const dir = mkTmp('omega-agents-md-');
    assert.strictEqual(ensureAgentsMd(dir), 'created');

    assert.strictEqual(read(dir, 'AGENTS.md'), shaped());

    assert.strictEqual(ensureAgentsMd(dir), 'present');
  });

  test('agents-md: a stale-depth import in the Default section is healed, the Custom section untouched', () => {
    const dir = mkTmp('omega-agents-md-');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), shaped('# Notes survive\n', `@../../${GUIDE_SUBPATH}`));

    assert.strictEqual(ensureAgentsMd(dir), 'healed');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped('# Notes survive\n'));
    assert.strictEqual(ensureAgentsMd(dir), 'present');
  });

  test('agents-md: an unmarked file with the import, an old notes heading and a note converges: the import goes, the heading and the note land under Custom', () => {
    const dir = mkTmp('omega-agents-md-');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), `@../../${GUIDE_SUBPATH}\n\n# Acme: brand notes\n\nOur deploy needs the VPN up.\n`);

    assert.strictEqual(ensureAgentsMd(dir), 'converged');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped('# Acme: brand notes\n\nOur deploy needs the VPN up.\n'));
    assert.strictEqual(ensureAgentsMd(dir), 'present', 'a second run writes nothing');
  });

  test('agents-md: a hand-written file without the import converges, every line kept under Custom', () => {
    const dir = mkTmp('omega-agents-md-');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# My brand\n\nHand-written notes that must survive.\n');

    assert.strictEqual(ensureAgentsMd(dir), 'converged');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped('# My brand\n\nHand-written notes that must survive.\n'));
    assert.strictEqual(ensureAgentsMd(dir), 'present');
  });

  test('agents-md: converging removes a stray mid-file copy of the import, no duplicates ever', () => {
    const dir = mkTmp('omega-agents-md-');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), `# Notes\n\n${IMPORT_LINE}\n\nMore notes.\n`);

    assert.strictEqual(ensureAgentsMd(dir), 'converged');
    const content = read(dir, 'AGENTS.md');
    assert.strictEqual(content.split('\n').filter((line) => line.trim() === IMPORT_LINE).length, 1);
    assert.strictEqual(content, shaped('# Notes\n\nMore notes.\n'));
  });

  // ─── A file opening with the # markers is notes like any other ──────────────
  test('agents-md: a file opening with the # Default marker converges whole under the markdown Custom marker', () => {
    const dir = mkTmp('omega-agents-md-');
    const old = oldTemplate('\nOur deploy needs the VPN up.\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), old);

    assert.strictEqual(ensureAgentsMd(dir), 'converged');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped(`${old.trim()}\n`));
    assert.strictEqual(ensureAgentsMd(dir), 'present', 'a second run writes nothing');
  });

  test('agents-md: notes quoting the markdown markers inline take the converge path and lose nothing', () => {
    const dir = mkTmp('omega-agents-md-');
    const notes = `# Acme\n\nWe split on \`${MD.defaultMarker}\` and \`${MD.customMarker}\`.\n`;
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), notes);

    assert.strictEqual(ensureAgentsMd(dir), 'converged');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped(notes));
    assert.strictEqual(ensureAgentsMd(dir), 'present');
  });

  test('agents-md: a title above the Default marker of a marked file moves to the top of Custom', () => {
    const dir = mkTmp('omega-agents-md-');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), `# Acme\n\n${shaped('Our deploy needs the VPN up.\n')}`);

    assert.strictEqual(ensureAgentsMd(dir), 'healed');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped('# Acme\n\nOur deploy needs the VPN up.\n'));
    assert.strictEqual(ensureAgentsMd(dir), 'present');
  });

  test('agents-md: a dry run reports the convergence and the heal, and writes nothing', () => {
    const dir = mkTmp('omega-agents-md-');
    const content = oldTemplate('\nkeep me\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), content);

    assert.strictEqual(ensureAgentsMd(dir, { dryRun: true }), 'converged');
    assert.strictEqual(read(dir, 'AGENTS.md'), content);

    const stale = shaped('', `@../${GUIDE_SUBPATH}`);
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), stale);
    assert.strictEqual(ensureAgentsMd(dir, { dryRun: true }), 'healed');
    assert.strictEqual(read(dir, 'AGENTS.md'), stale);
  });

  // ─── A brand target keeps none ───────────────────────────────────────────────
  test('agents-md: retireAgentsMd removes a copy holding nothing the consumer wrote', () => {
    for (const content of [shaped(), `${IMPORT_LINE}\n`]) {
      const dir = mkTmp('omega-agents-md-');
      fs.writeFileSync(path.join(dir, 'AGENTS.md'), content);
      assert.strictEqual(retireAgentsMd(dir), 'removed');
      assert.strictEqual(fs.existsSync(path.join(dir, 'AGENTS.md')), false);
    }

    assert.strictEqual(retireAgentsMd(mkTmp('omega-agents-md-')), 'absent');
  });

  test('agents-md: retireAgentsMd keeps a copy carrying consumer notes, any shape', () => {
    for (const content of [shaped('Our deploy needs the VPN up.\n'), oldTemplate(''), `${IMPORT_LINE}\n\n# web: project notes\n`, '# Hand-written\n']) {
      const dir = mkTmp('omega-agents-md-');
      fs.writeFileSync(path.join(dir, 'AGENTS.md'), content);

      assert.strictEqual(retireAgentsMd(dir), 'kept');
      assert.strictEqual(read(dir, 'AGENTS.md'), content);
    }
  });

  // ─── The framework scaffold step ─────────────────────────────────────────────
  test('agents-md: scaffoldAgentsMd writes a standalone project the builder\'s file and records it', () => {
    const dir = path.join(mkTmp('omega-agents-md-'), 'acme-site');
    fs.mkdirSync(dir);
    const result = engineResult();
    const { lines, logger } = recordingLogger();

    scaffoldAgentsMd({ outputDir: dir, standalone: true, result, logger });
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped());
    assert.deepStrictEqual(result.written, ['AGENTS.md']);
    assert.ok(lines.log.some((m) => m.includes('AGENTS.md')), 'the write is logged');

    const again = engineResult();
    scaffoldAgentsMd({ outputDir: dir, standalone: true, result: again, logger });
    assert.deepStrictEqual(again, { written: [], merged: [], skipped: ['AGENTS.md'], removed: [] }, 'a rerun writes nothing');
  });

  test('agents-md: scaffoldAgentsMd converges a standalone file opening with the # Default marker whole, loudly, then writes nothing', () => {
    const dir = path.join(mkTmp('omega-agents-md-'), 'acme-site');
    fs.mkdirSync(dir);
    const old = oldTemplate('\nOur deploy needs the VPN up.\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), old);
    const result = engineResult();
    const { lines, logger } = recordingLogger();

    scaffoldAgentsMd({ outputDir: dir, standalone: true, result, logger });
    assert.deepStrictEqual(result.merged, ['AGENTS.md']);
    assert.ok(lines.warn.some((m) => /Converged AGENTS\.md/.test(m)), 'the convergence warns');
    assert.strictEqual(read(dir, 'AGENTS.md'), shaped(`${old.trim()}\n`));

    const again = engineResult();
    scaffoldAgentsMd({ outputDir: dir, standalone: true, result: again, logger });
    assert.deepStrictEqual(again.skipped, ['AGENTS.md'], 'a second verb changes nothing');
  });

  test('agents-md: scaffoldAgentsMd keeps a brand target free of AGENTS.md, never destroying notes', () => {
    const dir = mkTmp('omega-agents-md-');
    const result = engineResult();
    const { lines, logger } = recordingLogger();

    scaffoldAgentsMd({ outputDir: dir, standalone: false, result, logger });
    assert.strictEqual(fs.existsSync(path.join(dir, 'AGENTS.md')), false, 'a brand target never gets one');

    fs.writeFileSync(path.join(dir, 'AGENTS.md'), shaped());
    scaffoldAgentsMd({ outputDir: dir, standalone: false, result, logger });
    assert.deepStrictEqual(result.removed, ['AGENTS.md']);
    assert.ok(lines.warn.some((m) => /Retired AGENTS\.md/.test(m)));

    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Acme: project notes\n');
    scaffoldAgentsMd({ outputDir: dir, standalone: false, result, logger });
    assert.strictEqual(read(dir, 'AGENTS.md'), '# Acme: project notes\n');
    assert.ok(lines.warn.some((m) => m.includes('consumer content')), 'a move-it-to-the-brand-root warning prints');
  });

  // ─── No CLAUDE.md: Claude Code reads AGENTS.md itself ────────────────────────
  test('agents-md: the lib carries no CLAUDE.md pointer helper', () => {
    assert.deepStrictEqual(Object.keys(agentsMd).filter((key) => /claude/i.test(key)), []);
  });
});
