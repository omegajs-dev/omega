/**
 * stripStrings: a source with each string literal's text blanked, so a scan
 * reads code alone. A template's `${}` stays code, every line break stays, and
 * a quote inside a comment opens no string. stripComments walks the same code,
 * so a `//` inside a template's `${}` is no comment.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { bareSpecifiers, stripComments, stripStrings } = require('../../src/load-forms.js');

describe('load-forms', () => {
  test('single-quoted, double-quoted and template strings lose their text; the code, a template\'s ${} and every line break stay', () => {
    const source = [
      "const a = 'alpha secret';",
      'const b = "beta secret";',
      'const c = `gamma ${ value + 1 } delta',
      'epsilon`;',
      'call(a, b, c);',
      '',
    ].join('\n');

    const code = stripStrings(source);
    const lines = code.split('\n');

    for (const word of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'secret']) {
      assert.strictEqual(code.includes(word), false, `the string text "${word}" is blanked`);
    }
    assert.ok(code.includes('value + 1'), 'the template expression stays code');
    assert.strictEqual(lines.length, 6, 'every line break stays, the one inside the template included');
    assert.match(lines[0], /^const a = /, 'the code before a string stays in place');
    assert.strictEqual(lines[4], 'call(a, b, c);', 'the code after a multi-line template stays on its own line');
  });

  test('after stripComments, a quote inside a comment leaves the code after that comment intact', () => {
    const source = [
      "// don't reach the network here",
      'const first = fetchThing(1);',
      "/* it's held */ run(2);",
      "const hidden = 'gone';",
      '',
    ].join('\n');

    const code = stripStrings(stripComments(source));

    assert.ok(code.includes('const first = fetchThing(1);'), 'the line after a line comment holding a quote');
    assert.ok(code.includes('run(2);'), 'the code after a block comment holding a quote');
    assert.strictEqual(code.includes('gone'), false, 'a real string after the comments is still blanked');
  });

  test('stripStrings alone keeps a comment holding a quote and the code after it, and blanks a string that follows', () => {
    const source = [
      "// don't reach the network here",
      'const first = fetchThing(1);',
      "/* it's held */ run(2);",
      "const hidden = 'gone';",
      '',
    ].join('\n');

    const lines = stripStrings(source).split('\n');

    assert.strictEqual(lines[0], "// don't reach the network here", 'the line comment holding a quote stays as written');
    assert.strictEqual(lines[1], 'const first = fetchThing(1);', 'the code after the line comment stays');
    assert.strictEqual(lines[2], "/* it's held */ run(2);", 'the block comment holding a quote and the code after it stay');
    assert.strictEqual(lines[3], "const hidden = '    ';", 'a real string after the comments is blanked');
    assert.strictEqual(lines.length, 5, 'every line break stays');
  });

  test('stripComments keeps a // inside a template\'s ${}, nested template or string, and blanks a real comment after it', () => {
    const source = [
      'const link = `go ${ host + `https://example.com/a` }',
      "and ${ 'http://b.test' } on`;",
      '// real comment here',
      'call(link); // trailing note',
      '',
    ].join('\n');

    const lines = stripComments(source).split('\n');

    assert.strictEqual(lines[0], 'const link = `go ${ host + `https://example.com/a` }', 'the URL in a nested template inside ${} stays');
    assert.strictEqual(lines[1], "and ${ 'http://b.test' } on`;", 'the URL in a string inside ${} stays');
    assert.strictEqual(lines[2], '                    ', 'a real line comment after the template is blanked');
    assert.strictEqual(lines[3], 'call(link);                 ', 'a trailing comment is blanked and the code before it stays');
    assert.strictEqual(lines.length, 5, 'every line break stays, the one inside the template included');
  });

  test('a quote inside a template\'s ${} that never closes on its line is no string, so the template closes and later comments are blanked', () => {
    const ghost = "const q = `${x.replace(/\"/g, '')}`;\n}\n// require('ghost-pkg')\nconst y = `z`;";

    assert.deepStrictEqual(bareSpecifiers(ghost).map((found) => found.specifier), [], 'a require inside a later comment is not read');

    const source = [
      'function escape(x) {',
      "  const e = `${x.replace(/'/g, \"\\\\'\")}`;",
      '  return e;',
      '}',
      '// a real comment',
      'run(escape);',
      '',
    ].join('\n');

    const lines = stripComments(source).split('\n');

    assert.strictEqual(lines[1], "  const e = `${x.replace(/'/g, \"\\\\'\")}`;", 'the template line stays as written');
    assert.strictEqual(lines[3], '}', 'the brace closing the function stays');
    assert.strictEqual(lines[4], '                 ', 'the comment after the function is blanked');
    assert.strictEqual(lines[5], 'run(escape);', 'the code after the comment stays');
    assert.strictEqual(lines.length, 7, 'every line break stays');
  });

  test('a top-level quote that never closes on its line takes the rest of that line, so a backtick after it opens no template', () => {
    const source = [
      "const re = /[\"'`]/;",
      '// a real comment',
      'run(re);',
      '',
    ].join('\n');

    const lines = stripComments(source).split('\n');

    assert.strictEqual(lines[0], "const re = /[\"'`]/;", 'the regex line stays as written');
    assert.strictEqual(lines[1], '                 ', 'the comment on the next line is blanked');
    assert.strictEqual(lines[2], 'run(re);', 'the code after the comment stays');
    assert.strictEqual(lines.length, 4, 'every line break stays');
  });
});
