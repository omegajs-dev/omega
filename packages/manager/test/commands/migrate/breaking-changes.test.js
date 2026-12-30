/**
 * The breaking-changes register reader: its dated sections, which of them are
 * due since a publish day, how an entry's title reads, the lines of the by-hand block,
 * and where a brand's installed register lives. Pure functions over fixture text.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { registerPath, registerNotes, dueEntries, formatDueSteps } = require('../../../src/lib/breaking-changes.js');

// ─── Fixtures ────────────────────────────────────────────────────────────────

const REGISTER = `# Breaking changes

Every shape OMEGA changed, newest first, with its by-hand step.

## 2026-10-01: the update quarantine exempts the family

Nothing to do.

## 2026-09-30: the backend and the router have exports maps ([#1009](https://github.com/omegajs-dev/omega/issues/1009))

Load \`emulator\` from \`@omega.js/backend/test\`.

## 2026-09-20: an older shape

An older step.

## ultimate-jekyll-manager → @omega.js/web

The legacy section.
`;

describe('breaking-changes', () => {
  // ─── registerNotes ───────────────────────────────────────────────────────────
  test('registerNotes: the dated sections in file order, each with its heading and its body', () => {
    const text = REGISTER.replace('An older step.', 'An older step.\n\n### For a theme\n\nAnother step.');

    assert.deepStrictEqual(registerNotes(text).map((note) => ({ ...note, body: note.body.trim() })), [
      {
        date: '2026-10-01',
        title: 'the update quarantine exempts the family',
        heading: '## 2026-10-01: the update quarantine exempts the family',
        body: 'Nothing to do.',
      },
      {
        date: '2026-09-30',
        title: 'the backend and the router have exports maps',
        heading: '## 2026-09-30: the backend and the router have exports maps ([#1009](https://github.com/omegajs-dev/omega/issues/1009))',
        body: 'Load `emulator` from `@omega.js/backend/test`.',
      },
      {
        date: '2026-09-20',
        title: 'an older shape',
        heading: '## 2026-09-20: an older shape',
        body: 'An older step.\n\n### For a theme\n\nAnother step.',
      },
    ]);
  });

  // ─── dueEntries ──────────────────────────────────────────────────────────────
  test('dueEntries: entries dated on or after the publish day, newest first', () => {
    assert.deepStrictEqual(dueEntries(REGISTER, '2026-09-30T18:00:00.000Z'), [
      { date: '2026-10-01', title: 'the update quarantine exempts the family' },
      { date: '2026-09-30', title: 'the backend and the router have exports maps' },
    ]);
  });

  test('dueEntries: a heading with no date is skipped', () => {
    const entries = dueEntries(REGISTER, '2020-01-01T00:00:00.000Z');
    assert.deepStrictEqual(entries.map((entry) => entry.date), ['2026-10-01', '2026-09-30', '2026-09-20']);
    assert.ok(!entries.some((entry) => entry.title.includes('ultimate-jekyll-manager')), 'the legacy section is never an entry');
  });

  test('dueEntries: the title drops the trailing issue link', () => {
    const text = '## 2026-09-30: the backend and the router have exports maps ([#1009](https://github.com/omegajs-dev/omega/issues/1009))\n';
    assert.deepStrictEqual(dueEntries(text, '2026-09-30T00:00:00.000Z'), [
      { date: '2026-09-30', title: 'the backend and the router have exports maps' },
    ]);
  });

  // ─── formatDueSteps ──────────────────────────────────────────────────────────
  test('formatDueSteps: a count header, one line per entry, then the register path', () => {
    const lines = formatDueSteps({
      from: '0.54.1',
      entries: [
        { date: '2026-10-01', title: 'the update quarantine exempts the family' },
        { date: '2026-09-30', title: 'the backend and the router have exports maps' },
      ],
      file: '/brand/node_modules/@omega.js/manager/docs/shared/breaking-changes.md',
    });

    assert.deepStrictEqual(lines, [
      'By-hand steps since 0.54.1 (2):',
      '  2026-10-01: the update quarantine exempts the family',
      '  2026-09-30: the backend and the router have exports maps',
      'Each entry\'s step is in: /brand/node_modules/@omega.js/manager/docs/shared/breaking-changes.md',
    ]);
  });

  // ─── registerPath ────────────────────────────────────────────────────────────
  test('registerPath: the register of the manager installed in the brand', () => {
    const brand = mkTmp('mgr-breaking-changes-');
    const manager = path.join(brand, 'node_modules', '@omega.js', 'manager');
    fs.mkdirSync(path.join(manager, 'docs', 'shared'), { recursive: true });
    fs.writeFileSync(path.join(manager, 'package.json'), JSON.stringify({ name: '@omega.js/manager', version: '0.55.0' }));
    fs.writeFileSync(path.join(manager, 'docs', 'shared', 'breaking-changes.md'), REGISTER);

    assert.strictEqual(registerPath(brand), path.join(manager, 'docs', 'shared', 'breaking-changes.md'));
  });
});
