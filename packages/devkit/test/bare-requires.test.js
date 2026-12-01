/**
 * bare-requires: the scan marks a consumer's undeclared require of a package
 * the framework declares, and the nudge prints one line per finding naming
 * both fixes: declare it, or load the framework's copy through the caller's
 * door. Never an error.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { collectBareRequires, nudgeBareRequires } = require('../src/bare-requires.js');

const DOOR = (name) => `omega.require('${name}')`;

/** A temp dir holding the given files, relative path to contents. */
function tree(prefix, files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  for (const [rel, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), contents);
  }
  return dir;
}

/** A framework root declaring fs-jetpack. */
function framework() {
  return tree('devkit-bare-framework-', {
    'package.json': JSON.stringify({ name: '@omega.js/fake', dependencies: { 'fs-jetpack': '^5.1.0' } }),
  });
}

/** A consumer project whose src/index.js holds `source`, its manifest declaring `dependencies`. */
function project(source, dependencies = {}) {
  return tree('devkit-bare-project-', {
    'package.json': JSON.stringify({ name: 'consumer', dependencies }),
    'src/index.js': source,
  });
}

describe('bare-requires: the framework flag and the nudge', () => {
  test('an undeclared require of a framework-declared package is marked framework and names the door', async () => {
    const frameworkRoot = framework();
    const root = project("const jetpack = require('fs-jetpack');\n");

    const findings = collectBareRequires(root, { srcDir: 'src', frameworkRoot });
    expect(findings.length, 'one undeclared package, one finding').toBe(1);
    expect(findings[0].framework, 'the framework declares it').toBe(true);

    const lines = [];
    await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });
    expect(lines).toStrictEqual([
      `${path.join('src', 'index.js')}:1: \`fs-jetpack\` is not declared in this project's package.json: declare it (\`npm install fs-jetpack\`), or load the framework's copy with omega.require('fs-jetpack')`,
    ]);
  });

  test('an undeclared require of a package the framework does not declare gets the declare-only text', async () => {
    const frameworkRoot = framework();
    const root = project("const pad = require('left-pad');\n");

    const findings = collectBareRequires(root, { srcDir: 'src', frameworkRoot });
    expect(findings.length).toBe(1);
    expect(findings[0].framework, 'not the framework\'s package').toBeFalsy();

    const lines = [];
    await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });
    expect(lines.length).toBe(1);
    expect(lines[0].startsWith(`${path.join('src', 'index.js')}:1: \`left-pad\``), lines[0]).toBe(true);
    expect(lines[0], 'the fix is to declare it').toMatch(/npm install left-pad/);
    expect(lines[0].includes('omega.require'), 'no framework copy to offer').toBe(false);
  });

  test('a declared package yields nothing, framework-declared or not', async () => {
    const frameworkRoot = framework();
    const root = project(
      "const jetpack = require('fs-jetpack');\nconst pad = require('left-pad');\n",
      { 'fs-jetpack': '^4.0.0', 'left-pad': '^1.3.0' },
    );

    expect(collectBareRequires(root, { srcDir: 'src', frameworkRoot }), 'a consumer-declared version always wins').toStrictEqual([]);

    const lines = [];
    const findings = await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });
    expect(findings).toStrictEqual([]);
    expect(lines).toStrictEqual([]);
  });

  test('the nudge warns once per finding and returns the findings', async () => {
    const frameworkRoot = framework();
    const root = project("const jetpack = require('fs-jetpack');\nconst pad = require('left-pad');\n");

    const lines = [];
    const findings = await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });

    expect(findings.length, 'both undeclared packages').toBe(2);
    expect(lines.length, 'one warning line per finding').toBe(2);
    expect(findings.map((finding) => Boolean(finding.framework)).sort()).toStrictEqual([false, true]);
    expect(lines.some((line) => line.includes("omega.require('fs-jetpack')"))).toBe(true);
    expect(lines.some((line) => line.includes('`left-pad`'))).toBe(true);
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

    expect(findings.length, lines.join(' | ')).toBe(4);
    expect(lines.map((line) => line.match(/^.*?:\d+: `[^`]+`/)[0]).sort()).toStrictEqual([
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

    expect(findings.map((finding) => `${finding.line} ${finding.module}`)).toStrictEqual([
      '1 named-pkg',
      '2 star-pkg',
    ]);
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

    expect(findings.map((finding) => `${finding.line} ${finding.module}`)).toStrictEqual(['5 real-pkg']);
  });

  test('the nudge never throws: an empty project warns nothing and returns no findings', async () => {
    const frameworkRoot = framework();
    const root = tree('devkit-bare-empty-', {});

    const lines = [];
    const findings = await nudgeBareRequires({ root, srcDir: 'src', frameworkRoot, door: DOOR, warn: (line) => lines.push(line) });

    expect(findings).toStrictEqual([]);
    expect(lines).toStrictEqual([]);
  });
});
