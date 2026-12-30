/**
 * tracking-marks tests: nothing omega prints, and no file it writes or copies
 * into a brand, holds a tracking mark (docs/shared/logging.md § No tracking marks
 * in a message, a brand file or a comment). Source is read for its strings, a written file whole,
 * and every tracked file's comments for marks and length (CONTRIBUTING.md § Code comments).
 * Every file of both kinds is read whole for a mail address at a host somebody could own too.
 * Run: npm test -- scripts/tracking-marks.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { marksIn, marksInStrings, marksInFile, marksInComments, realAddressesIn } = require('./tracking-marks.js');
const { longRuns, NOT_OURS } = require('./code-comments.js');

const ROOT = path.join(__dirname, '..');

// Every tree whose JavaScript runs in a brand. git's `:(glob)` has no braces, so each tree is spelled out.
const SOURCE = [
  ...['bin', 'servers', 'src', 'tools'].map((tree) => `:(glob)packages/*/${tree}/**`),
  ...['core', 'runtime', 'sw', 'themes'].map((tree) => `:(glob)packages/web/${tree}/**`),
];

// Every file `omega` scaffolds, builds a page from, or copies on `omega customize`.
const WRITTEN = [
  ...['config', 'defaults', 'gulp/templates', 'omega/routes/admin/posts/templates', 'services/seo/templates'].map((tree) => `:(glob)packages/*/src/${tree}/**`),
  ':(glob)packages/backend/templates/**',
  ...['defaults', 'scaffold', 'themes', 'translations', 'core/_includes', 'core/_layouts'].map((tree) => `:(glob)packages/web/${tree}/**`),
  ':(glob)packages/web/core/css/main.scss',
];

// The suites' fixtures never reach a brand.
const FIXTURES = /\/test\/fixtures\//;
const SCRIPT = /\.[cm]?js$|\/bin\/[^/.]+$/;

// One planted mark per kind, each on the line its file's expectation names.
const PLANTED = {
  'script.js': [
    "const a = 1; // the key moved (#12)",
    '/* config (N7 auto-allocation) */',
    'const b = 2;',
    "// per Ian's refs",
    'const c = 3; // checked 2026-08-20',
    '// it used to send seconds',
  ],
  'theme.scss': [
    '// the key moved (#12)',
    'a { color: #333; }',
    '/* config (N7 auto-allocation) */',
    'b { margin: 0; }',
    "// per Ian's refs",
    'c { padding: 0; } // checked 2026-08-20',
    '/* it used to',
    '   clip */',
  ],
  'config.json5': [
    '{',
    '  // the key moved (#12)',
    '  a: 1,',
    '  /* config (N7 auto-allocation) */',
    "  b: 2, // per Ian's refs",
    '  // checked 2026-08-20',
    '  c: 3,',
    '  // it used to be seconds',
    '}',
  ],
  '.github/workflows/build.yml': [
    'on: workflow_dispatch',
    '# the key moved (#12)',
    'jobs:',
    '  build:',
    '    # config (N7 auto-allocation)',
    "    runs-on: ubuntu-latest # per Ian's refs",
    '    steps:',
    '      # checked 2026-08-20',
    '      - run: echo hi',
    '      # it used to cache',
  ],
  'run.sh': [
    '#!/usr/bin/env bash',
    '# the key moved (#12)',
    'set -e',
    'echo hi # config (N7 auto-allocation)',
    "# per Ian's refs",
    'x=1 # checked 2026-08-20',
    '# it used to retry',
  ],
  'firestore.rules': [
    "rules_version = '2';",
    '// the key moved (#12)',
    'service cloud.firestore {',
    '  /* config (N7 auto-allocation) */',
    '  match /databases/{database}/documents {',
    "    // per Ian's refs",
    '    allow read: if true; // checked 2026-08-20',
    '    // it used to allow writes',
    '  }',
    '}',
  ],
  'page.html': [
    '---',
    '# the key moved (#12)',
    'title: Home',
    '---',
    '<!-- config (N7 auto-allocation) -->',
    "{% comment %}per Ian's refs{% endcomment %}",
    '<script>',
    '  // checked 2026-08-20',
    '</script>',
    '<style>',
    '  /* it used to clip */',
    '</style>',
  ],
};

// The lines each planted file carries its five marks on, in the order planted.
const PLANTED_LINES = {
  'script.js': [1, 2, 4, 5, 6],
  'theme.scss': [1, 3, 5, 6, 7],
  'config.json5': [2, 4, 5, 6, 8],
  '.github/workflows/build.yml': [2, 5, 6, 8, 10],
  'run.sh': [2, 4, 5, 6, 7],
  'firestore.rules': [2, 4, 6, 7, 8],
  'page.html': [2, 5, 6, 8, 11],
};

// The same words where no comment is: a string, a URL, a `url()`, a here-document.
const NOT_COMMENTS = {
  'strings.js': [
    "const msg = '// the key moved (#12)';",
    'const tpl = `/* config (N7 auto-allocation) */`;',
    "const link = 'https://example.com/docs/#12';",
    "const why = '// it used to send seconds';",
  ],
  'urls.scss': [
    "a::before { content: \"// per Ian's refs (#12)\"; }",
    'b { background: url(//cdn.example.com/cp71-era/hero.png); }',
    'c { background: url(https://cdn.example.com/cp71-era/hero.png); }',
  ],
  'strings.json5': [
    '{',
    "  note: '// the key moved (#12)',",
    "  link: 'https://example.com/used to/N7',",
    '}',
  ],
  'strings.rules': [
    "rules_version = '2';",
    'service cloud.firestore {',
    '  match /databases/{database}/documents {',
    "    allow read: if resource.data.note == \"// per Ian's refs\";",
    '  }',
    '}',
  ],
  'heredoc.sh': [
    'cat <<EOF',
    '# the key moved (#12)',
    '# config (N7 auto-allocation)',
    'EOF',
    "echo \"# per Ian's refs\"",
    "echo '# it used to retry'",
    'curl https://example.com/#12',
  ],
  'page.html': [
    '<a href="https://example.com/docs/#12">Docs</a>',
    "<script>const msg = '// it used to send seconds';</script>",
  ],
};

// What a comment may still say: somebody else's bug, a public standard, a date that is a value.
const ALLOWED = {
  'allowed.js': [
    '// waits on https://github.com/sass/dart-sass/issues/2011',
    '// copied from sass/dart-sass#12',
    '// the verifier is RFC 7636 §4.2',
    '// the format is "2026-08-20"',
    '// a post lives at /posts/2026-08-20-slug',
    '// see https://example.com/cp71-era/N7#12',
    '// the day list lives at /posts/2026-08-20',
    'module.exports = {};',
  ],
  'allowed.scss': [
    '// waits on https://github.com/twbs/bootstrap/issues/36942',
    '// copied from twbs/bootstrap#12',
    'a { color: red; } // a post lives at /posts/2026-08-20-slug',
  ],
};

/** `count` comment lines, each `prefix` and its number. */
function commentLines(prefix, count) {
  return Array.from({ length: count }, (_, at) => `${prefix} line ${at + 1}`);
}

/** A `/**` block of `count` lines in all, its opener and closer included. */
function docBlock(count) {
  return ['/**', ...commentLines(' *', count - 2), ' */'];
}

/** Each file's lines joined, as `writeTree` takes them. */
function joined(files) {
  return Object.fromEntries(Object.entries(files).map(([file, lines]) => [file, `${lines.join('\n')}\n`]));
}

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
  ['gone ([#678](https://github.com/omegajs-dev/omega/issues/678))', ['#678', 'omegajs-dev/omega/issues/678']],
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
  ['the sample "Issue 0863" in a test', []],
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

// The files whose sample addresses need a host somebody owns, each with its reason. Any other sample is at example.com.
const SAMPLE_HOSTS = {
  'packages/backend/src/omega/libraries/prompts/infer-contact.md': 'the AI learns a company from the host of the address',
  'packages/backend/src/test/signup-accounts.js': 'the test account signs up from a throwaway host, which the validation knows by name',
};

// A mail address at a host somebody could own, in each kind of file that ships.
const PLANTED_ADDRESSES = {
  'send.js': ['const a = 1;', "const to = 'sales@omegajs-test.dev';", '// Ask jane.doe+omega@omegajs-test.dev first', '// or somebody@myexample.com, not jane@mail.example.com'],
  'page.html': ['<form>', '  <input type="email" placeholder="you@omegajs-test.dev">', '</form>'],
  'prompt.md': ['# Who wrote it', '', '- jane@omegajs-test.dev is Jane, and joe@mail.omegajs-test.dev is Joe'],
  '.github/workflows/build.yml': ['steps:', '  - run: git config --global user.email "bot@omegajs-test.dev"'],
};

// What reads like a person's address and is nobody's.
const NOBODYS = [
  // A host nobody can own
  'you@example.com', 'jane@mail.example.com', 'jane@example.org', 'jane@example.net', 'support@acme.example', 'support@acme.test',
  'nobody@acme.invalid', 'root@app.localhost', 'me@printer.local',
  // A robot of Google's, GitHub's no-reply address and git's sign-in name
  '1234-compute@developer.gserviceaccount.com', '"$GITHUB_ACTOR@users.noreply.github.com"', 'git@github.com:owner/repo.git',
  // The key of an error report's address, and a picture's size
  "dsn: 'https://0123456789abcdef@o1.ingest.omegajs-test.dev/42'", 'icon@2x.png',
];

/** Every mark `scan` reads in `files`, as `file:line mark`. */
function scanFiles(root, files, scan) {
  return files.flatMap((file) => scan(file, fs.readFileSync(path.join(root, file), 'utf8')).map((hit) => `${file}:${hit}`));
}

/** The repo's own files under `pathspecs` that are on disk. */
function listed(pathspecs) {
  return trackedFiles(ROOT, pathspecs).filter((file) => !NOT_OURS.test(file) && !FIXTURES.test(file) && fs.existsSync(path.join(ROOT, file)));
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

  test('a mark planted in a comment of each kind of file is named with its line', () => {
    const root = writeTree(joined(PLANTED), 'tracking-marks-');
    const marks = ['#12', 'N7', 'Ian', '2026-08-20', 'used to'];
    const expected = Object.entries(PLANTED_LINES).flatMap(([file, lines]) => lines.map((line, at) => `${file}:${line} ${marks[at]}`));

    assert.deepStrictEqual(scanFiles(root, Object.keys(PLANTED), marksInComments).sort(), expected.sort());
  });

  for (const phrase of ['no longer', 'before it was', 'moved to', 'any more', 'anymore', 'legacy parity']) {
    test(`a past state in a comment is named: ${phrase}`, () => {
      const root = writeTree(joined({ 'past.js': ['const a = 1;', `// the cache ${phrase} clips`] }), 'tracking-marks-');

      assert.deepStrictEqual(scanFiles(root, ['past.js'], marksInComments), [`past.js:2 ${phrase}`]);
    });
  }

  test('the same words in a string, a URL, a url() or a here-document are not named', () => {
    const root = writeTree(joined(NOT_COMMENTS), 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(NOT_COMMENTS), marksInComments), []);
  });

  test("an upstream bug, owner/repo#12, a standard's section, a quoted date or a date in a path is not named", () => {
    const root = writeTree(joined(ALLOWED), 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(ALLOWED), marksInComments), []);
  });

  test('a run of 5, a header of 9 or a /** block of 13 is named with its length', () => {
    const files = {
      'long.js': [...commentLines('//', 9), 'const a = 1;', '', ...commentLines('//', 5), 'const b = 2;', '', ...docBlock(13), 'function f() {}'],
      'long.scss': ['a { color: red; }', ...commentLines('//', 5), 'b { color: blue; }'],
      'long.yml': ['on: push', ...commentLines('#', 5), 'jobs: {}'],
      'long.sh': ['set -e', ...commentLines('#', 5), 'echo hi'],
    };
    const root = writeTree(joined(files), 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(files), longRuns), ['long.js:1 9', 'long.js:12 5', 'long.js:19 13', 'long.scss:2 5', 'long.yml:2 5', 'long.sh:2 5']);
  });

  test('a run of 4, a header of 8 and a /** block of 12 pass', () => {
    const files = {
      'fits.js': [...commentLines('//', 8), 'const a = 1;', '', ...commentLines('//', 4), 'const b = 2;', '', ...docBlock(12), 'function f() {}'],
      'fits.scss': ['a { color: red; }', ...commentLines('//', 4), 'b { color: blue; }'],
      'fits.sh': ['#!/usr/bin/env bash', ...commentLines('#', 8), 'set -e', ...commentLines('#', 4), 'echo hi'],
    };
    const root = writeTree(joined(files), 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(files), longRuns), []);
  });

  test('two runs of 4 split by a blank line, or a directive inside a run of 4, pass', () => {
    const files = {
      'split.js': ['const a = 1;', ...commentLines('//', 4), '', ...commentLines('//', 4), 'const b = 2;'],
      'directive.js': ['const a = 1;', '// one', '// two', '// eslint-disable-next-line no-console', '// three', '// four', 'console.log(a);'],
      'directive.sh': ['set -e', '# one', '# two', '# shellcheck disable=SC2086', '# three', '# four', 'echo $x'],
    };
    const root = writeTree(joined(files), 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(files), longRuns), []);
  });

  test('a word that only opens like a directive counts in its run', () => {
    const files = { 'todos.js': ['const a = 1;', '// one', '// TODOs live on the board', '// eslintrc sits at the root', '// four', '// five', 'const b = 2;'] };
    const root = writeTree(joined(files), 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, ['todos.js'], longRuns), ['todos.js:2 5']);
  });

  test('an IE conditional in a page is markup, so a mark or a run inside it is not named', () => {
    const files = {
      'head.html': ['<head>', '<!--[if lte IE 11]>', '  <p>Upgrade your browser (#12)</p>', '  <script src="/ie.js"></script>', '  <link rel="stylesheet" href="/ie.css">', '  <meta name="ie" content="1">', '<![endif]-->', '</head>'],
    };
    const root = writeTree(joined(files), 'tracking-marks-');

    assert.deepStrictEqual([...scanFiles(root, ['head.html'], marksInComments), ...scanFiles(root, ['head.html'], longRuns)], []);
  });

  test('no comment in a tracked file holds a mark or runs past its limit', () => {
    const files = trackedFiles(ROOT, ['.']).filter((file) => fs.existsSync(path.join(ROOT, file)));

    assert.ok(files.length > 0, 'the listing found the files');
    assert.deepStrictEqual({
      marks: scanFiles(ROOT, files, marksInComments),
      longRuns: scanFiles(ROOT, files, longRuns),
    }, { marks: [], longRuns: [] }, 'a comment carries a trace or runs long: cut the trace, then what the code already says (CONTRIBUTING.md § Code comments)');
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

  test('an address at a host somebody could own is named with its line, in a string, a comment, a page, a prompt and a scaffold file', () => {
    const root = writeTree(joined(PLANTED_ADDRESSES), 'tracking-marks-');

    assert.deepStrictEqual(scanFiles(root, Object.keys(PLANTED_ADDRESSES), realAddressesIn), [
      'send.js:2 sales@omegajs-test.dev',
      'send.js:3 jane.doe+omega@omegajs-test.dev',
      // Its host only ends in the letters of example.com, so somebody could own it
      'send.js:4 somebody@myexample.com',
      'page.html:2 you@omegajs-test.dev',
      'prompt.md:3 jane@omegajs-test.dev',
      'prompt.md:3 joe@mail.omegajs-test.dev',
      '.github/workflows/build.yml:2 bot@omegajs-test.dev',
    ]);
  });

  test("a host nobody can own, a robot, git's sign-in name, a key in a web address and a picture's size are no real address", () => {
    assert.deepStrictEqual(NOBODYS.filter((text) => realAddressesIn('page.html', text).length > 0), []);
  });

  test('no file that ships holds a real mail address, but the samples that need a real host', () => {
    const files = listed([...SOURCE, ...WRITTEN, ':(glob)docs/**', ':(glob)packages/*/README.md']).filter((file) => !Object.hasOwn(SAMPLE_HOSTS, file));

    assert.ok(files.length > 0, 'the listing found the files');
    assert.deepStrictEqual(scanFiles(ROOT, files, realAddressesIn), [], 'a real address ships: read it from the config, or write the sample at example.com');
  });

  test('each file of SAMPLE_HOSTS still holds such an address', () => {
    assert.deepStrictEqual(Object.keys(SAMPLE_HOSTS).filter((file) => scanFiles(ROOT, [file], realAddressesIn).length === 0), [], 'take the file off the list');
  });
});
