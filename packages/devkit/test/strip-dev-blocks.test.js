// Unit tests for src/strip-dev-blocks.js — the ONE home of the `@dev-only` marker
// contract (#18). Every framework's bundle lane cuts through this via the esbuild
// plugin src/strip-dev-blocks-plugin.js, so the marker TEXT is part of the
// contract: every source file in the ecosystem writes those exact comments.

const { describe, test, expect } = require('@omega.js/devkit/test');
const { stripDevBlocks, START_MARKER, END_MARKER } = require('../src/strip-dev-blocks');

describe('strip-dev-blocks', () => {
  test('the markers are the exact comment text every framework source writes', () => {
    expect(START_MARKER).toBe('/* @dev-only:start */');
    expect(END_MARKER).toBe('/* @dev-only:end */');
  });

  test('removes every marked block, leaves the rest', () => {
    const source = [
      'const keep = 1;',
      START_MARKER,
      'const devWarningOne = "DEV_ONLY_SENTINEL_A";',
      END_MARKER,
      'const alsoKeep = 2;',
      `${START_MARKER} const devTwo = "DEV_ONLY_SENTINEL_B"; ${END_MARKER}`,
    ].join('\n');

    const out = stripDevBlocks(source);
    expect(out).toMatch(/const keep = 1;/);
    expect(out).toMatch(/const alsoKeep = 2;/);
    expect(out).not.toMatch(/DEV_ONLY_SENTINEL_A/);
    expect(out).not.toMatch(/DEV_ONLY_SENTINEL_B/);
  });

  test('source without markers is returned unchanged', () => {
    const source = 'const untouched = true;\n';
    expect(stripDevBlocks(source)).toBe(source);
  });

  test('an unterminated block is left alone rather than swallowing the rest of the file', () => {
    const source = `${START_MARKER}\nconst dangling = 1;\nconst tail = 2;\n`;
    expect(stripDevBlocks(source)).toBe(source);
  });
});
