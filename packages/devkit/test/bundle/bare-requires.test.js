/**
 * bare-requires: the scan marks a consumer's undeclared require of a package
 * the framework declares, and the nudge prints one line per finding naming
 * both fixes: declare it, or load the framework's copy through the caller's
 * door. Never an error.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');

const { collectBareRequires, nudgeBareRequires } = require('../../src/bare-requires.js');

const DOOR = (name) => `omega.require('${name}')`;

/** A framework root declaring `dependencies`, fs-jetpack unless named. */
function framework(dependencies = { 'fs-jetpack': '^5.1.0' }) {
  return writeTree({
    'package.json': JSON.stringify({ name: '@omega.js/fake', dependencies }),
  }, 'devkit-bare-framework-');
}

/** A consumer project whose `file` holds `source`, its manifest declaring `dependencies`. */
function project(source, dependencies = {}, file = 'src/index.js') {
  return writeTree({
    'package.json': JSON.stringify({ name: 'consumer', dependencies }),
    [file]: source,
  }, 'devkit-bare-project-');
}

describe('bare-requires: the framework flag and the nudge', () => {
  test('an undeclared require of a framework-declared package is marked framework and names the door', async () => {
    const frameworkRoot = framework();
    const root = project("const jetpack = require('fs-jetpack');\n");

    const findings = collectBareRequires(root, { srcDir: 'src', frameworkRoot });
    assert.strictEqual(findings.length, 1, 'one undeclared package, one finding');
    assert.strictEqual(findings[0].framework, true, 'the framework declares it');

    const lines = [];
    await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });
    assert.deepStrictEqual(lines, [
      `${path.join('src', 'index.js')}:1: \`fs-jetpack\` is not declared in this project's package.json: declare it (\`npm install fs-jetpack\`), or load the framework's copy with omega.require('fs-jetpack')`,
    ]);
  });

  test('an undeclared require of a package the framework does not declare gets the declare-only text', async () => {
    const frameworkRoot = framework();
    const root = project("const pad = require('left-pad');\n");

    const findings = collectBareRequires(root, { srcDir: 'src', frameworkRoot });
    assert.strictEqual(findings.length, 1);
    assert.ok(!findings[0].framework, 'not the framework\'s package');

    const lines = [];
    await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(lines[0].startsWith(`${path.join('src', 'index.js')}:1: \`left-pad\``), true, lines[0]);
    assert.match(lines[0], /npm install left-pad/, 'the fix is to declare it');
    assert.strictEqual(lines[0].includes('omega.require'), false, 'no framework copy to offer');
  });

  test('a desktop hook that loads a package through desktop.require gets no warning, and a plain require in the same file still does', async () => {
    const frameworkRoot = framework();
    const throughTheDoor = [
      "import desktop from '@omega.js/desktop';",
      "const jetpack = desktop.require('fs-jetpack');",
      'export default async () => jetpack;',
      '',
    ].join('\n');

    const look = async (source) => {
      const root = project(source, { '@omega.js/desktop': '^1.0.0' }, 'hooks/build/pre.js');
      const lines = [];
      await nudgeBareRequires({ root, srcDir: 'hooks', frameworkRoot, door: (name) => `desktop.require('${name}')`, warn: (line) => lines.push(line) });
      return lines;
    };

    assert.deepStrictEqual(await look(throughTheDoor), [], 'the line already has the form the warning would advise');

    const plain = await look(`${throughTheDoor}const again = require('fs-jetpack');\n`);
    assert.strictEqual(plain.length, 1, plain.join(' | '));
    assert.strictEqual(plain[0].startsWith(`${path.join('hooks', 'build', 'pre.js')}:4: \`fs-jetpack\``), true, plain[0]);
  });

  test('a desktop hook that imports the omega client without declaring it hears both ways out', async () => {
    const frameworkRoot = framework({ '@omega.js/client': '^1.0.0' });
    const root = project("import { FormManager } from '@omega.js/client/modules/form-manager.js';\n", { '@omega.js/desktop': '^1.0.0' }, 'hooks/build/pre.js');

    const lines = [];
    await nudgeBareRequires({ root, srcDir: 'hooks', frameworkRoot, door: (name) => `desktop.require('${name}')`, warn: (line) => lines.push(line) });

    assert.deepStrictEqual(lines, [
      `${path.join('hooks', 'build', 'pre.js')}:1: \`@omega.js/client\` is not declared in this project's package.json: declare it (\`npm install @omega.js/client\`), or load the framework's copy with desktop.require('@omega.js/client')`,
    ]);
  });

  test('a declared package yields nothing, framework-declared or not', async () => {
    const frameworkRoot = framework();
    const root = project(
      "const jetpack = require('fs-jetpack');\nconst pad = require('left-pad');\n",
      { 'fs-jetpack': '^4.0.0', 'left-pad': '^1.3.0' },
    );

    assert.deepStrictEqual(collectBareRequires(root, { srcDir: 'src', frameworkRoot }), [], 'a consumer-declared version always wins');

    const lines = [];
    const findings = await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });
    assert.deepStrictEqual(findings, []);
    assert.deepStrictEqual(lines, []);
  });

  test('the nudge warns once per finding and returns the findings', async () => {
    const frameworkRoot = framework();
    const root = project("const jetpack = require('fs-jetpack');\nconst pad = require('left-pad');\n");

    const lines = [];
    const findings = await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });

    assert.strictEqual(findings.length, 2, 'both undeclared packages');
    assert.strictEqual(lines.length, 2, 'one warning line per finding');
    assert.deepStrictEqual(findings.map((finding) => Boolean(finding.framework)).sort(), [false, true]);
    assert.strictEqual(lines.some((line) => line.includes("omega.require('fs-jetpack')")), true);
    assert.strictEqual(lines.some((line) => line.includes('`left-pad`')), true);
  });

  test('an ES module handler: each import form of a package is listed, a relative or node: import is not', async () => {
    const root = project([
      "import alpha from 'alpha-pkg';",
      "import { beta } from '@scope/beta-pkg/sub';",
      "import 'gamma-pkg';",
      "import helper from './helper.js';",
      "import fs from 'node:fs';",
      'export default async () => {',
      "  const delta = await import('delta-pkg');",
      '  return [alpha, beta, helper, fs, delta];',
      '};',
      '',
    ].join('\n'));

    const lines = [];
    const findings = await nudgeBareRequires({ root, srcDir: 'src', door: DOOR, warn: (line) => lines.push(line) });
    const file = path.join('src', 'index.js');

    assert.strictEqual(findings.length, 4, lines.join(' | '));
    assert.deepStrictEqual(lines.map((line) => line.match(/^.*?:\d+: `[^`]+`/)[0]).sort(), [
      `${file}:1: \`alpha-pkg\``,
      `${file}:2: \`@scope/beta-pkg\``,
      `${file}:3: \`gamma-pkg\``,
      `${file}:7: \`delta-pkg\``,
    ]);
  });

  test('a re-export from a package is listed, in both export forms', async () => {
    const root = project([
      "export { a } from 'named-pkg';",
      "export * from 'star-pkg';",
      '',
    ].join('\n'));

    const findings = collectBareRequires(root, { srcDir: 'src' });

    assert.deepStrictEqual(findings.map((finding) => `${finding.line} ${finding.module}`), [
      '1 named-pkg',
      '2 star-pkg',
    ]);
  });

  test('a name that begins with omega: is the framework\'s own, never a package to install', async () => {
    const root = project("import coreMain from 'omega:main';\nimport real from 'real-pkg';\n", {}, 'src/assets/js/main.js');

    const findings = collectBareRequires(root);

    assert.deepStrictEqual(findings.map((finding) => `${finding.line} ${finding.module}`), ['2 real-pkg']);
  });

  test('a package named only inside a comment is not listed, and a later line keeps its number', async () => {
    const root = project([
      "// const old = require('line-comment-pkg');",
      '/**',
      " * import x from 'block-comment-pkg';",
      ' */',
      "import real from 'real-pkg';",
      '',
    ].join('\n'));

    const findings = collectBareRequires(root, { srcDir: 'src' });

    assert.deepStrictEqual(findings.map((finding) => `${finding.line} ${finding.module}`), ['5 real-pkg']);
  });

  test('`skip` leaves a folder at the top of the sources unread, and one of its name further down is read', () => {
    const root = writeTree({
      'package.json': JSON.stringify({ name: 'consumer' }),
      'src/data/widget.js': "require('top-pkg');\n",
      'src/lib/data/rows.js': "require('deep-pkg');\n",
    }, 'devkit-bare-skip-');

    const findings = collectBareRequires(root, { skip: ['data'] });

    assert.deepStrictEqual(findings.map((finding) => finding.module), ['deep-pkg']);
  });

  test('the nudge never throws: an empty project warns nothing and returns no findings', async () => {
    const frameworkRoot = framework();
    const root = writeTree({}, 'devkit-bare-empty-');

    const lines = [];
    const findings = await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });

    assert.deepStrictEqual(findings, []);
    assert.deepStrictEqual(lines, []);
  });
});
