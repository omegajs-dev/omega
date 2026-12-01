/**
 * stripStrings: a source with each string literal's text blanked, so a scan
 * reads code alone. A template's `${}` stays code, every line break stays, and
 * a quote inside a comment opens no string. stripComments walks the same code,
 * so a `//` inside a template's `${}` is no comment.
 */
const defineCases = require('@omega.js/devkit/test/define-cases');

const { bareSpecifiers, stripComments, stripStrings } = require('../src/load-forms.js');

module.exports = defineCases({
  type: 'group',
  description: 'load-forms',
  tests: [
    {
      name: 'single-quoted, double-quoted and template strings lose their text; the code, a template\'s ${} and every line break stay',
      run: (ctx) => {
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
          ctx.expect(code.includes(word), `the string text "${word}" is blanked`).toBe(false);
        }
        ctx.expect(code, 'the template expression stays code').toContain('value + 1');
        ctx.expect(lines.length, 'every line break stays, the one inside the template included').toBe(6);
        ctx.expect(lines[0], 'the code before a string stays in place').toMatch(/^const a = /);
        ctx.expect(lines[4], 'the code after a multi-line template stays on its own line').toBe('call(a, b, c);');
      },
    },

    {
      name: 'after stripComments, a quote inside a comment leaves the code after that comment intact',
      run: (ctx) => {
        const source = [
          "// don't reach the network here",
          'const first = fetchThing(1);',
          "/* it's held */ run(2);",
          "const hidden = 'gone';",
          '',
        ].join('\n');

        const code = stripStrings(stripComments(source));

        ctx.expect(code, 'the line after a line comment holding a quote').toContain('const first = fetchThing(1);');
        ctx.expect(code, 'the code after a block comment holding a quote').toContain('run(2);');
        ctx.expect(code.includes('gone'), 'a real string after the comments is still blanked').toBe(false);
      },
    },

    {
      name: 'stripStrings alone keeps a comment holding a quote and the code after it, and blanks a string that follows',
      run: (ctx) => {
        const source = [
          "// don't reach the network here",
          'const first = fetchThing(1);',
          "/* it's held */ run(2);",
          "const hidden = 'gone';",
          '',
        ].join('\n');

        const lines = stripStrings(source).split('\n');

        ctx.expect(lines[0], 'the line comment holding a quote stays as written').toBe("// don't reach the network here");
        ctx.expect(lines[1], 'the code after the line comment stays').toBe('const first = fetchThing(1);');
        ctx.expect(lines[2], 'the block comment holding a quote and the code after it stay').toBe("/* it's held */ run(2);");
        ctx.expect(lines[3], 'a real string after the comments is blanked').toBe("const hidden = '    ';");
        ctx.expect(lines.length, 'every line break stays').toBe(5);
      },
    },

    {
      name: 'stripComments keeps a // inside a template\'s ${}, nested template or string, and blanks a real comment after it',
      run: (ctx) => {
        const source = [
          'const link = `go ${ host + `https://example.com/a` }',
          "and ${ 'http://b.test' } on`;",
          '// real comment here',
          'call(link); // trailing note',
          '',
        ].join('\n');

        const lines = stripComments(source).split('\n');

        ctx.expect(lines[0], 'the URL in a nested template inside ${} stays').toBe('const link = `go ${ host + `https://example.com/a` }');
        ctx.expect(lines[1], 'the URL in a string inside ${} stays').toBe("and ${ 'http://b.test' } on`;");
        ctx.expect(lines[2], 'a real line comment after the template is blanked').toBe('                    ');
        ctx.expect(lines[3], 'a trailing comment is blanked and the code before it stays').toBe('call(link);                 ');
        ctx.expect(lines.length, 'every line break stays, the one inside the template included').toBe(5);
      },
    },

    {
      name: 'a quote inside a template\'s ${} that never closes on its line is no string, so the template closes and later comments are blanked',
      run: (ctx) => {
        const ghost = "const q = `${x.replace(/\"/g, '')}`;\n}\n// require('ghost-pkg')\nconst y = `z`;";

        ctx.expect(bareSpecifiers(ghost).map((found) => found.specifier), 'a require inside a later comment is not read').toEqual([]);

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

        ctx.expect(lines[1], 'the template line stays as written').toBe("  const e = `${x.replace(/'/g, \"\\\\'\")}`;");
        ctx.expect(lines[3], 'the brace closing the function stays').toBe('}');
        ctx.expect(lines[4], 'the comment after the function is blanked').toBe('                 ');
        ctx.expect(lines[5], 'the code after the comment stays').toBe('run(escape);');
        ctx.expect(lines.length, 'every line break stays').toBe(7);
      },
    },

    {
      name: 'a top-level quote that never closes on its line takes the rest of that line, so a backtick after it opens no template',
      run: (ctx) => {
        const source = [
          "const re = /[\"'`]/;",
          '// a real comment',
          'run(re);',
          '',
        ].join('\n');

        const lines = stripComments(source).split('\n');

        ctx.expect(lines[0], 'the regex line stays as written').toBe("const re = /[\"'`]/;");
        ctx.expect(lines[1], 'the comment on the next line is blanked').toBe('                 ');
        ctx.expect(lines[2], 'the code after the comment stays').toBe('run(re);');
        ctx.expect(lines.length, 'every line break stays').toBe(4);
      },
    },
  ],
});
