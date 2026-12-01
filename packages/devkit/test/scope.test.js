/**
 * parseTestScope — the C5 test-scoping grammar (one meaning everywhere).
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { parseTestScope, isPathTargeted, noMatchMessage, noMatchExitCode, NO_MATCH_EXIT_CODE, FANOUT_ENV } = require('../src/test/scope.js');

describe('scope', () => {
  test('no targets in consumer context → project only', () => {
    const scope = parseTestScope([]);
    expect(scope.sources).toStrictEqual(['project']);
    expect(scope.filters).toStrictEqual({ framework: [], project: [] });
    expect(scope.invalid).toStrictEqual([]);
  });

  test('no targets in framework self context → framework only', () => {
    const scope = parseTestScope([], { selfTest: true });
    expect(scope.sources).toStrictEqual(['framework']);
  });

  test('bare path binds to project source', () => {
    const scope = parseTestScope(['pages/pricing']);
    expect(scope.sources).toStrictEqual(['project']);
    expect(scope.filters.project).toStrictEqual(['pages/pricing']);
    expect(scope.filters.framework).toStrictEqual([]);
  });

  test('framework:/omega:/mgr: select the framework suite', () => {
    for (const prefix of ['framework', 'omega', 'mgr']) {
      const scope = parseTestScope([`${prefix}:`]);
      expect(scope.sources, prefix).toStrictEqual(['framework']);
    }
  });

  test('per-framework alias (backend:, em:) via frameworkAliases', () => {
    const scope = parseTestScope(['backend:routes/'], { frameworkAliases: ['backend'] });
    expect(scope.sources).toStrictEqual(['framework']);
    expect(scope.filters.framework).toStrictEqual(['routes/']);
  });

  test('project:/brand: are explicit project aliases', () => {
    for (const prefix of ['project', 'brand']) {
      const scope = parseTestScope([`${prefix}:auth/`]);
      expect(scope.sources, prefix).toStrictEqual(['project']);
      expect(scope.filters.project, prefix).toStrictEqual(['auth/']);
    }
  });

  test('full: selects both sources, path applies to both', () => {
    const bare = parseTestScope(['full:']);
    expect(bare.sources).toStrictEqual(['framework', 'project']);

    const scoped = parseTestScope(['full:auth']);
    expect(scoped.filters.framework).toStrictEqual(['auth']);
    expect(scoped.filters.project).toStrictEqual(['auth']);
  });

  test('mixed targets union sources with per-source filters', () => {
    const scope = parseTestScope(['framework:admin/', 'checkout'], { frameworkAliases: ['backend'] });
    expect(scope.sources).toStrictEqual(['framework', 'project']);
    expect(scope.filters.framework).toStrictEqual(['admin/']);
    expect(scope.filters.project).toStrictEqual(['checkout']);
  });

  test('unknown prefix is reported invalid, not silently dropped', () => {
    const scope = parseTestScope(['framwork:oops']);
    expect(scope.invalid).toStrictEqual(['framwork:oops']);
    // Falls back to the consumer default rather than matching nothing.
    expect(scope.sources).toStrictEqual(['project']);
  });

  test('windows-style path with drive colon is not treated as a prefix', () => {
    // `C:` would match `<word>:` — the prefix grammar is lowercase-only, so
    // an uppercase drive letter stays a bare path.
    const scope = parseTestScope(['C:/tests/x']);
    expect(scope.sources).toStrictEqual(['project']);
    expect(scope.filters.project).toStrictEqual(['C:/tests/x']);
  });

  test('frameworkIds: each target framework answers its row\'s id, a package no row names answers none', () => {
    const { frameworkIds } = require('../src/test/scope.js');
    const { TARGET_TYPE_ROWS } = require('@omega.js/config/target-types');

    for (const row of TARGET_TYPE_ROWS.filter((entry) => entry.framework)) {
      expect(frameworkIds(row.framework), row.framework).toStrictEqual([row.id]);
    }
    expect(frameworkIds('@omega.js/manager')).toStrictEqual([]);
    expect(frameworkIds('@omega.js/nope')).toStrictEqual([]);
  });

  test('a path filter means the run asked for files BY NAME (#814)', () => {
    // The no-match rule keys off this: a named path that selects nothing is a
    // typo, while a bare run (or a bare prefix) asked for a source, not a file.
    expect(isPathTargeted(parseTestScope(['build/config']))).toBe(true);
    expect(isPathTargeted(parseTestScope(['project:build/config']))).toBe(true);
    expect(isPathTargeted(parseTestScope(['desktop:build/config'], { frameworkAliases: ['desktop'] }))).toBe(true);
    expect(isPathTargeted(parseTestScope(['full:build/config']))).toBe(true);

    expect(isPathTargeted(parseTestScope([]))).toBe(false);
    expect(isPathTargeted(parseTestScope(['project:']))).toBe(false);
    expect(isPathTargeted(parseTestScope(['mgr:']))).toBe(false);
    expect(isPathTargeted(parseTestScope(['full:']))).toBe(false);
  });

  test('the no-match line is one sentence naming the target (#814)', () => {
    expect(noMatchMessage('renderer/does-not-exist')).toBe('No test file matches "renderer/does-not-exist".');
    expect(noMatchMessage('desktop:build/typo')).toBe('No test file matches "desktop:build/typo".');
  });

  test('a no-match exits 1 alone and with a distinct code inside a brand-root fan-out (#814)', () => {
    // The brand root forwards ONE target to every target, where a target that
    // does not carry it is a no-op rather than a typo. The code is how the
    // fan-out tells a miss from a failure.
    expect(NO_MATCH_EXIT_CODE).toBe(3);
    expect(FANOUT_ENV).toBe('OMEGA_TEST_FANOUT');

    expect(noMatchExitCode({})).toBe(1);
    expect(noMatchExitCode({ OMEGA_TEST_FANOUT: '' })).toBe(1);
    expect(noMatchExitCode({ OMEGA_TEST_FANOUT: '1' })).toBe(3);
  });
});
