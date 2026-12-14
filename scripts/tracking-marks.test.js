/**
 * tracking-marks tests: nothing omega prints, and no file it writes or copies
 * into a brand, holds a tracking mark (docs/shared/logging.md § No tracking marks
 * in what a brand sees). Source is read for its strings, a written file whole.
 * Run: npm test -- scripts/tracking-marks.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { marksIn, marksInStrings, marksInFile } = require('./tracking-marks.js');

const ROOT = path.join(__dirname, '..');

// Every tree whose JavaScript runs in a brand. git's `:(glob)` has no braces, so each tree is spelled out.
const SOURCE = [
  ...['bin', 'servers', 'src', 'tools'].map((tree) => `:(glob)packages/*/${tree}/**`),
  ...['core', 'runtime', 'sw', 'themes'].map((tree) => `:(glob)packages/web/${tree}/**`),
];

// Every file `omega` scaffolds, builds a page from, or copies on `omega customize`.
const WRITTEN = [
  ...['config', 'defaults', 'gulp/templates', 'omega/routes/admin/post/templates', 'services/seo/templates'].map((tree) => `:(glob)packages/*/src/${tree}/**`),
  ':(glob)packages/backend/templates/**',
  ...['defaults', 'scaffold', 'themes', 'core/_includes', 'core/_layouts'].map((tree) => `:(glob)packages/web/${tree}/**`),
  ':(glob)packages/web/core/css/main.scss',
];

// Bootstrap's own source, whose comments cite its own issues, and the suites' fixtures.
const NOT_OURS = /^packages\/web\/themes\/bootstrap\/(?:js|scss)\/|\/test\/fixtures\//;
const SCRIPT = /\.[cm]?js$|\/bin\/[^/.]+$/;

// Each shape a mark takes, by the text holding it and the marks read there.
const MARKS = [
  ['the key moved (#443)', ['#443']],
  ['one release repo (#620/#799)', ['#620', '#799']],
  ['a warm core (#5)', ['#5']],
  ['see issue #7', ['#7']],
  ['(friction #44: presented per type)', ['#44']],
  ['as issue 123 says', ['issue 123']],
  ['not before #14', ['#14']],
  ['closed until #247', ['#247']],
  ['the pre-#647 list', ['#647']],
  ['shipped in omega#345.', ['#345']],
  ['#1274', ['#1274']],
  ['tracked in omegajs-dev/omega#1274', ['omegajs-dev/omega#1274']],
  ['gone ([#678](https://github.com/Omega-JS-Stack/omega/issues/678))', ['#678', 'Omega-JS-Stack/omega/issues/678']],
  ['Deliberate deploys (D13): commits', ['D13']],
  ['Vendored webfonts (D5)', ['D5']],
  ['one pricing source (C2)', ['C2']],
  ['Icon set (C4 cp112)', ['C4', 'cp112']],
  ['config (N7 auto-allocation)', ['N7']],
  ['the cp71-era link', ['cp71']],
  ['the floor (phase 3)', ['phase 3']],
  ['the redesign (round 18)', ['round 18']],
  ['the wait moves (Ian QA)', ['Ian']],
  ["per Ian's refs", ['Ian']],
  ['one formula (Ian 2026-07-31)', ['Ian']],
  ['404, reimagined 2026-07-16', ['reimagined 2026-07-16']],
  ['Showcase variants (spec §9)', ['§9']],
];

// What reads like one and is none.
const FAIR = {
  'a gray, a six-digit color or a color property': ['border: 1px solid #333', '0 1px 2px #000', 'linear-gradient(#000, #111)', '#333', '#718096', 'color: #456', 'background:#123'],
  'an order, an invoice or a rank': ['Order #1042 shipped', 'Invoice #10293', 'The #1 platform', 'Image #2'],
  'a page anchor or an entity': ['/pricing#12', 'https://omegajs.dev/docs#345', 'guide.html#678', '<a href="#12">Up</a>', '&#128542;'],
  'a name with a digit': ['stored in R2 (R2 bucket)', 'AWS (S3)', 'Apple silicon (M1, M2)', 'paper (A4)', 'heading (H2)', 'vitamin D3', 'built with D3.js', 'N95 masks', 'M12 C14 2 3 4 5 6'],
  'a step named in a sentence': ['Phase 2 of your trial'],
  'a sample name': ['name="user.name" value="Ian"', 'a valued client, Iana'],
  'a release date': ['released 2026-07-16'],
  'a section with its page named': ['docs/web/omega-sections-spec.md § 8', '§ Plan limits'],
};

/** Every mark `scan` reads in `files`, as `file:line mark`. */
function scanFiles(root, files, scan) {
  return files.flatMap((file) => scan(file, fs.readFileSync(path.join(root, file), 'utf8')).map((hit) => `${file}:${hit}`));
}

/** The repo's own files under `pathspecs` that are on disk. */
function listed(pathspecs) {
  return trackedFiles(ROOT, pathspecs).filter((file) => !NOT_OURS.test(file) && fs.existsSync(path.join(ROOT, file)));
}

describe('tracking-marks', () => {
  for (const [text, marks] of MARKS) {
    test(`a mark: ${text}`, () => {
      assert.deepStrictEqual(marksIn(text).map(({ mark }) => mark), marks);
    });
  }

  for (const [what, texts] of Object.entries(FAIR)) {
    test(`no mark: ${what}`, () => {
      assert.deepStrictEqual(texts.filter((text) => marksIn(text).length > 0), []);
    });
  }

  test('a script is read for its strings alone, each mark with its line', () => {
    const files = {
      'plain.js': "// Why (#11).\nclass Box { #a12 = 1; read() { return this.#a12; } }\nthrow new Error('the key moved (#12)');\n",
      'template.mjs': "import fs from 'node:fs';\nfs.log(`run ${name} again\n  (see omega#345)`);\n",
    };
    const root = writeTree(files, 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(files), marksInStrings), ['plain.js:3 #12', 'template.mjs:2 #345']);
  });

  test('a workflow template and a theme layout are read whole, a stylesheet for its comments, and a binary not at all', () => {
    const files = {
      'build.yml': 'on: workflow_dispatch\n# Deliberate deploys (D13): commits never publish\n',
      'layout.html': '---\n# D5: system type for now\n---\n<!-- The shell (cp182) -->\n',
      '_theme.scss': '// The chip (#242)\na { background: linear-gradient(#123, #456); }\n',
      'hero.gif': 'GIF89a\0 (#12) (D13)',
    };
    const root = writeTree(files, 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(files), marksInFile), ['build.yml:2 D13', 'layout.html:2 D5', 'layout.html:4 cp182', '_theme.scss:1 #242']);
  });

  test('no message in shipped source holds a tracking mark', () => {
    const files = listed(SOURCE).filter((file) => SCRIPT.test(file));

    assert.ok(files.length > 0, 'the listing found the source');
    assert.deepStrictEqual(scanFiles(ROOT, files, marksInStrings), [], 'a message carries a tracking mark: drop it, and name the doc page where a reader needs more');
  });

  test('no file omega writes into a brand holds a tracking mark', () => {
    const files = listed(WRITTEN);

    assert.ok(files.length > 0, 'the listing found the files');
    assert.deepStrictEqual(scanFiles(ROOT, files, marksInFile), [], 'a file a brand receives carries a tracking mark: drop it and keep the sentence whole');
  });
});
