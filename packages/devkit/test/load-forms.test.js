/**
 * stripStrings: a source with each string literal's text blanked, so a scan
 * reads code alone. A template's `${}` stays code, every line break stays, and
 * a quote inside a comment opens no string. stripComments walks the same code,
 * so a `//` inside a template's `${}` is no comment.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { bareSpecifiers, stripComments, stripStrings } = require('../src/load-forms.js');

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
      expect(code.includes(word), `the string text "${word}" is blanked`).toBe(false);
    }
    expect(code, 'the template expression stays code').toContain('value + 1');
    expect(lines.length, 'every line break stays, the one inside the template included').toBe(6);
    expect(lines[0], 'the code before a string stays in place').toMatch(/^const a = /);
    expect(lines[4], 'the code after a multi-line template stays on its own line').toBe('call(a, b, c);');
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

    expect(code, 'the line after a line comment holding a quote').toContain('const first = fetchThing(1);');
    expect(code, 'the code after a block comment holding a quote').toContain('run(2);');
    expect(code.includes('gone'), 'a real string after the comments is still blanked').toBe(false);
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

    expect(lines[0], 'the line comment holding a quote stays as written').toBe("// don't reach the network here");
    expect(lines[1], 'the code after the line comment stays').toBe('const first = fetchThing(1);');
    expect(lines[2], 'the block comment holding a quote and the code after it stay').toBe("/* it's held */ run(2);");
    expect(lines[3], 'a real string after the comments is blanked').toBe("const hidden = '    ';");
    expect(lines.length, 'every line break stays').toBe(5);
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

    expect(lines[0], 'the URL in a nested template inside ${} stays').toBe('const link = `go ${ host + `https://example.com/a` }');
    expect(lines[1], 'the URL in a string inside ${} stays').toBe("and ${ 'http://b.test' } on`;");
    expect(lines[2], 'a real line comment after the template is blanked').toBe('                    ');
    expect(lines[3], 'a trailing comment is blanked and the code before it stays').toBe('call(link);                 ');
    expect(lines.length, 'every line break stays, the one inside the template included').toBe(5);
  });

  test('a quote inside a template\'s ${} that never closes on its line is no string, so the template closes and later comments are blanked', () => {
    const ghost = "const q = `${x.replace(/\"/g, '')}`;\n}\n// require('ghost-pkg')\nconst y = `z`;";

    expect(bareSpecifiers(ghost).map((found) => found.specifier), 'a require inside a later comment is not read').toStrictEqual([]);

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

    expect(lines[1], 'the template line stays as written').toBe("  const e = `${x.replace(/'/g, \"\\\\'\")}`;");
    expect(lines[3], 'the brace closing the function stays').toBe('}');
    expect(lines[4], 'the comment after the function is blanked').toBe('                 ');
    expect(lines[5], 'the code after the comment stays').toBe('run(escape);');
    expect(lines.length, 'every line break stays').toBe(7);
  });

  test('a top-level quote that never closes on its line takes the rest of that line, so a backtick after it opens no template', () => {
    const source = [
      "const re = /[\"'`]/;",
      '// a real comment',
      'run(re);',
      '',
    ].join('\n');

    const lines = stripComments(source).split('\n');

    expect(lines[0], 'the regex line stays as written').toBe("const re = /[\"'`]/;");
    expect(lines[1], 'the comment on the next line is blanked').toBe('                 ');
    expect(lines[2], 'the code after the comment stays').toBe('run(re);');
    expect(lines.length, 'every line break stays').toBe(4);
  });
});
