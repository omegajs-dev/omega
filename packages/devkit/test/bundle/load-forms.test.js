/**
 * stripStrings: a source with each string literal's text blanked, so a scan
 * reads code alone. A template's `${}` stays code, every line break stays, and
 * a quote inside a comment opens no string. stripComments walks the same code,
 * so a `//` inside a template's `${}` is no comment. bareSpecifiers names a
 * package only where the code itself loads one.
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

  test('a quote inside a template\'s ${}, in a regex or never closed on its line, opens no string, so the template closes and later comments are blanked', () => {
    for (const held of ["x.replace(/\"/g, '')", 'x " y']) {
      const ghost = `const q = \`\${${held}}\`;\n}\n// require('ghost-pkg')\nconst y = \`z\`;`;

      assert.deepStrictEqual(bareSpecifiers(ghost).map((found) => found.specifier), [], `a require inside a later comment is not read: ${ghost}`);
    }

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

  test('quotes in a regex, or a top-level quote never closed on its line, leave a backtick after them opening no template', () => {
    for (const line of ["const re = /[\"'`]/;", 'const re = " `;']) {
      const lines = stripComments([line, '// a real comment', 'run(re);', ''].join('\n')).split('\n');

      assert.deepStrictEqual(lines, [line, '                 ', 'run(re);', ''], 'only the comment is blanked');
    }
  });
});

describe('bareSpecifiers: a load is named only where the code makes one', () => {
  test('a sentence holding from "x" loads nothing, in a template, a quoted text or a text inside a ${}', () => {
    for (const source of [
      'const a = `cannot move it from "${stored.status}" to "${status}"`;',
      'const b = "moved it from \'here-pkg\' to there";',
      "const c = 'moved it from \"here-pkg\" to there';",
      'const d = `done${ moved ? "; it came from \'here-pkg\'" : "" }`;',
    ]) {
      assert.deepStrictEqual(bareSpecifiers(source), [], source);
    }
  });

  test('a load written inside a text loads nothing, on one line or in a template that holds a whole file', () => {
    for (const source of [
      'say("add require(\'x-pkg\') to it");',
      "say('add import(\"x-pkg\") to it');",
      "const file = `import a from 'x-pkg';\nimport 'y-pkg';\nconst z = require('z-pkg');\n`;",
    ]) {
      assert.deepStrictEqual(bareSpecifiers(source), [], source);
    }
  });

  test('a require or import method of an object loads nothing', () => {
    for (const source of [
      "const key = omega.env.require('NAME');",
      "const line = `vault:${omega.env.require('NAME')}`;",
      "const jetpack = desktop.require('fs-jetpack');",
      "const a = omega?.require('x-pkg');",
      "const b = omega\n  .require('x-pkg');",
      "const c = omega.\n  require('x-pkg');",
      "const d = loader.import('x-pkg');",
    ]) {
      assert.deepStrictEqual(bareSpecifiers(source), [], source);
    }
  });

  test('each real load is named, at the place its word stands', () => {
    for (const [source, word] of [
      ["const list = [...require('x-pkg')];", 'require'],
      ["const text = `it holds ${ require('x-pkg').length } rows`;", 'require'],
      ["const later = () => import('x-pkg');", 'import'],
      ["import 'x-pkg';", 'import'],
      ["import a from 'x-pkg';", 'from'],
      ["export { a } from 'x-pkg';", 'from'],
    ]) {
      assert.deepStrictEqual(bareSpecifiers(source), [{ specifier: 'x-pkg', index: source.indexOf(word) }], source);
    }
  });

  // A regex opens no text, whichever mark it holds, and ends at its own last slash
  for (const [what, regexes] of [
    ['a backtick', ['/`/g', '/[`]/', '/a`b/i']],
    ['a quote', ['/"/g', "/'/", '/["\']/']],
    ['an escaped slash', ['/^https?:\\/\\//', '/\\/`/', '/\\/"/']],
    ['a slash inside [...]', ['/[/`]/', '/[/"]/', '/[/*]/']],
  ]) {
    test(`a real load after a regex that holds ${what} is named, on the same line and on the next lines`, () => {
      for (const regex of regexes) {
        for (const line of [
          `const re = ${regex};`,
          `const kept = text.replace(${regex}, '');`,
          `if (text) return ${regex};`,
          `if (text) ${regex}.test(text);`,
          `for await (const text of texts) ${regex}.test(text);`,
          `const all = [...${regex}.exec(text)];`,
        ]) {
          const source = `${line} const a = require('x-pkg');\nconst b = require('y-pkg');\nimport 'z-pkg';\n`;

          assert.deepStrictEqual(bareSpecifiers(source).map((load) => load.specifier), ['x-pkg', 'y-pkg', 'z-pkg'], source);
        }
      }
    });
  }

  // Read as a regex, the first slash would take all the code up to the next one
  test('a division hides no load, before it or between two of them', () => {
    for (const source of [
      "const share = a / b / c; const x = require('x-pkg');",
      "const share = a / b; const x = require('x-pkg'); const half = share / 2;",
      "const share = (a + b) / c; const x = require('x-pkg'); const half = list[0] / 2;",
      "const share = 10 / count; const x = require('x-pkg'); const half = sum() / 2;",
    ]) {
      assert.deepStrictEqual(bareSpecifiers(source), [{ specifier: 'x-pkg', index: source.indexOf('require') }], source);
    }
  });

  test('a load that is only text in a string loads nothing, after a regex or a division too', () => {
    for (const source of [
      "const kept = text.replace(/`/g, ''); say(\"add require('x-pkg') to it\");",
      "const re = /[\"/]/; say(`add import 'x-pkg' to it`);",
      "const share = a / b; say(\"add require('x-pkg') to it\"); const half = share / 2;",
      "say(\"split on /`/, then require('x-pkg')\");",
    ]) {
      assert.deepStrictEqual(bareSpecifiers(source), [], source);
    }
  });
});
