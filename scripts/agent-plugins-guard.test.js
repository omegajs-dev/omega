/**
 * The guard hook (PreToolUse Write|Edit): the upstream-first boundary that
 * refuses a consumer brand's edit to a generated file or a shadow copy of a
 * framework file.
 * Run: npm test -- scripts/agent-plugins-guard.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, describeRun } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');

const { ROOT, readJson, project, brand, monorepo, binOf } = require('./agent-plugins-fixtures');

const GUARD_HOOK = path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'guard', 'run.sh');

// An Edit payload carries the change (`edit`: its old_string, new_string and
// replace_all), which only database.rules.json is judged on; a Write carries what
// is about to land, the only thing a brand-new shadow path can be judged on.
const guard = (filePath, { content, edit, env } = {}) => run(GUARD_HOOK, [], {
  input: JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: content === undefined ? 'Edit' : 'Write',
    tool_input: content === undefined
      ? { file_path: filePath, ...edit }
      : { file_path: filePath, content },
  }),
  env: { ...process.env, ...(env || {}) },
});

// The LIVE install the shadow lookup reads: node_modules/@omega.js/<framework>,
// exactly where a real brand keeps it.
const install = (dir, framework, files) => {
  for (const [rel, body] of Object.entries(files)) {
    const file = path.join(dir, 'node_modules', '@omega.js', framework, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
};

const write = (dir, rel, body) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
};

const guardBrand = () => {
  const dir = brand({
    targets: {
      web: { name: 'a-brand-web', dependencies: { '@omega.js/web': '^1.0.0' } },
      backend: { name: 'a-brand-backend', dependencies: { '@omega.js/backend': '^1.0.0' } },
    },
  });
  // The REAL shapes, names and all: the guard is only as honest as the tree it
  // reads, and every one of these paths exists in the shipped packages.
  install(dir, 'web', {
    'core/_layouts/blueprint/index.html': '<html></html>\n',
    'core/_includes/core/head.html': '<head></head>\n',
    'core/css/main.scss': '// core\n',
    'core/css/pages/404/index.scss': '// the 404 page sheet\n',
    'core/js/main.js': '// core main\n',
    'core/js/pages/blog.js': '// a page module, not a shadow\n',
    'themes/classy/_includes/marketing/nav.html': '<nav></nav>\n',
    'themes/classy/css/base/_type.scss': '// type\n',
    'themes/base/_sections/marketing/hero/section.html': '<section></section>\n',
    'defaults/pages/index.md': '# home\n',
    'defaults/pages/about.md': '# about\n',
    'defaults/pages/pricing.md': '# pricing\n',
    'defaults/pages/contact.md': '# contact\n',
  });
  install(dir, 'backend', {
    'templates/firestore.framework.rules': '// the framework half\n',
    'templates/firestore.rules': '// the seed a brand owns after setup\n',
    'dist/omega/routes/general/email/post.js': 'module.exports = {};\n',
    'dist/omega/schemas/general/email/post.js': 'module.exports = {};\n',
    'dist/omega/index.js': '// the Omega class\n',
    'dist/omega/libraries/email/index.js': '// framework internals\n',
  });
  return dir;
};

// The SHIPPED template, so a change to omega's marker lines reaches the hook here.
const RULES_TEMPLATE = fs.readFileSync(path.join(ROOT, 'packages', 'backend', 'templates', 'database.rules.json'), 'utf8');
const TEMPLATE_MARKER = '    // ========== OMEGA Rules (v0.0.0) ==========\n';
const MARKER = '    // ========== OMEGA Rules (v1.0.0) ==========\n';
const OWN_RULE = '    "notes": { ".read": false },\n';

// A brand's file as a verb leaves it, a rule of the brand's own above omega's
// block, and the same file with no block in it.
const RULES = RULES_TEMPLATE.replace(TEMPLATE_MARKER, `${OWN_RULE}${MARKER}`);
const RULES_WITHOUT_BLOCK = `{\n  "rules": {\n${OWN_RULE}  }\n}\n`;

// Text that stands in omega's block alone.
const INSIDE = {
  old_string: '    // A client reads, creates, changes and deletes its own records alone: the ones whose uid is its own.\n    // gatherings',
  new_string: '    // gatherings',
};

// The path of a backend's database.rules.json in a brand with the template installed,
// holding `body`, or not written yet.
const rulesFile = (body) => {
  const dir = guardBrand();
  install(dir, 'backend', { 'templates/database.rules.json': RULES_TEMPLATE });
  const rel = 'targets/backend/database.rules.json';
  return body === undefined ? path.join(dir, rel) : write(dir, rel, body);
};

const passes = (result, what) => assert.strictEqual(result.status, 0, `${what} was refused: ${describeRun(result)}`);

const refusesRules = (result, what) => {
  assert.strictEqual(result.status, 2, `${what} was let through: ${describeRun(result)}`);
  assert.match(result.stderr, /omega:guard/);
  assert.match(result.stderr, /outside the block, under other names/, `${what}: the refusal does not say where the brand's own rules go`);
};

describe('agent-plugins-guard', () => {
  test('guard: generated and vendored files are refused outright', () => {
    const dir = guardBrand();
    const cases = [
      ['node_modules/@omega.js/web/core/_includes/core/head.html', /node_modules/],
      ['targets/web/dist/index.html', /dist/],
    ];
    for (const [rel, names] of cases) {
      const result = guard(path.join(dir, rel));
      assert.strictEqual(result.status, 2, `${rel} was let through`);
      assert.match(result.stderr, /omega:guard/, `${rel} refusal lacks the hook name`);
      assert.match(result.stderr, names, `${rel} refusal does not name the real source to edit`);
    }
  });

  test('guard: a generated header refuses the whole file', () => {
    const dir = guardBrand();
    const marked = write(dir, 'targets/web/src/generated.html',
      '<!-- GENERATED FILE — DO NOT EDIT -->\n<p>x</p>\n');
    const banner = write(dir, 'targets/web/src/banner.html',
      '<!-- Generated by @omega.js/web -->\n<p>x</p>\n');

    for (const file of [marked, banner]) {
      const result = guard(file);
      assert.strictEqual(result.status, 2, `${file} was let through`);
      assert.match(result.stderr, /omega:guard/);
    }
  });

  test('guard: a shadow copy is refused and names the framework file it mirrors', () => {
    const dir = guardBrand();
    // One row per real override-layer root — the MECHANISM lanes only.
    const table = [
      ['targets/web/src/_layouts/blueprint/index.html', '@omega.js/web/core/_layouts/blueprint/index.html'],
      ['targets/web/src/_includes/core/head.html', '@omega.js/web/core/_includes/core/head.html'],
      ['targets/web/src/_includes/marketing/nav.html', '@omega.js/web/themes/classy/_includes/marketing/nav.html'],
      ['targets/web/src/_sections/marketing/hero/section.html', '@omega.js/web/themes/base/_sections/marketing/hero/section.html'],
      ['targets/web/src/assets/css/pages/404/index.scss', '@omega.js/web/core/css/pages/404/index.scss'],
      ['targets/web/src/assets/css/base/_type.scss', '@omega.js/web/themes/classy/css/base/_type.scss'],
      ['targets/backend/firestore.framework.rules', '@omega.js/backend/templates/firestore.framework.rules'],
      ['targets/backend/src/routes/general/email/post.js', '@omega.js/backend/dist/omega/routes/general/email/post.js'],
      ['targets/backend/src/schemas/general/email/post.js', '@omega.js/backend/dist/omega/schemas/general/email/post.js'],
    ];

    for (const [rel, mirrored] of table) {
      write(dir, rel, 'a hand-written copy\n');
      const result = guard(path.join(dir, rel));
      assert.strictEqual(result.status, 2, `${rel} was let through`);
      assert.match(result.stderr, /omega:guard/);
      assert.ok(result.stderr.includes(mirrored), `${rel} refusal does not name ${mirrored}`);
      assert.match(result.stderr, /upstream-first/, `${rel} refusal does not say to file a framework issue`);
      assert.match(result.stderr, /omega:consumer-override:/, `${rel} refusal does not name the marker`);
    }
  });

  test('guard: content is never guarded — a brand page named like a default is its own', () => {
    const dir = guardBrand();
    // src/pages/ is the DESIGNED place for a brand's own copy: every page the
    // framework ships a default for is a page a brand is expected to write.
    for (const name of ['index.md', 'about.md', 'pricing.md', 'contact.md']) {
      const rel = `targets/web/src/pages/${name}`;
      const edit = guard(write(dir, rel, '# our own page\n'));
      assert.strictEqual(edit.status, 0, `${rel} was refused: ${describeRun(edit)}`);
      const fresh = guard(path.join(dir, rel), { content: '# a fresh page\n' });
      assert.strictEqual(fresh.status, 0, `a new ${rel} was refused: ${describeRun(fresh)}`);
    }
  });

  test('guard: the documented consumer entry files are free, and a union lane is not a shadow', () => {
    const dir = guardBrand();
    const free = [
      // theming.md tier 1 / the web guide's REPLACE-with-extend lane
      'targets/web/src/assets/css/main.scss',
      'targets/web/src/assets/js/main.js',
      // page and layout modules are a UNION: every layer's file runs
      'targets/web/src/assets/js/pages/blog.js',
      // not a layer root at all
      'targets/web/src/js/main.js',
      // the brand's authored Cloud Functions entry
      'targets/backend/src/index.js',
    ];
    for (const rel of free) {
      const result = guard(write(dir, rel, 'brand content\n'));
      assert.strictEqual(result.status, 0, `${rel} was refused: ${describeRun(result)}`);
    }
  });

  test('guard: the marker in the first five lines passes the same file', () => {
    const dir = guardBrand();
    const rel = 'targets/web/src/_includes/core/head.html';
    assert.strictEqual(guard(write(dir, rel, 'a hand-written copy\n')).status, 2, 'the shadow was not refused to begin with');

    write(dir, rel, '<!-- omega:consumer-override: this brand ships its own head -->\n<head></head>\n');
    const marked = guard(path.join(dir, rel));
    assert.strictEqual(marked.status, 0, `the marker did not let the edit through: ${describeRun(marked)}`);

    // Below the first five lines it is a comment, not a marker.
    write(dir, rel, '1\n2\n3\n4\n5\n// omega:consumer-override: too late\n');
    assert.strictEqual(guard(path.join(dir, rel)).status, 2, 'a marker on line six counted');
  });

  test('guard: the marker in the first five lines of a large Write passes, and on line six it does not', () => {
    const file = path.join(guardBrand(), 'targets/web/src/_includes/core/head.html');
    const marker = '<!-- omega:consumer-override: this brand ships its own head -->\n';
    const large = '<p>text</p>\n'.repeat(17000);
    passes(guard(file, { content: `${marker}${large}` }), 'a large Write with the marker on line one');
    assert.strictEqual(guard(file, { content: `${'\n'.repeat(5)}${marker}${large}` }).status, 2, 'a large Write with the marker on line six was let through');
  });

  test('guard: the marker of a large file on disk passes an Edit of it', () => {
    // One long line, as an inlined image or script is: the first five lines are themselves large
    const file = write(guardBrand(), 'targets/web/src/_includes/core/head.html',
      `<!-- omega:consumer-override: this brand ships its own head -->\n<style>${'a{}'.repeat(68000)}</style>\n`);
    passes(guard(file), 'an Edit of a large file with the marker on line one');
  });

  test('guard: a NEW shadow path is judged on the content being written', () => {
    const dir = guardBrand();
    const file = path.join(dir, 'targets', 'web', 'src', '_includes', 'core', 'head.html');

    const refused = guard(file, { content: '<head></head>\n' });
    assert.strictEqual(refused.status, 2, 'a brand-new shadow include was let through');
    assert.ok(refused.stderr.includes('@omega.js/web/core/_includes/core/head.html'));

    const allowed = guard(file, { content: '{% comment %}\n  omega:consumer-override: materialized by omega customize src/_includes/core/head.html\n{% endcomment %}\n' });
    assert.strictEqual(allowed.status, 0, `the marker in the written content did not let it through: ${describeRun(allowed)}`);
    assert.strictEqual(guard(file, { edit: { content: '<!-- omega:consumer-override: stray -->\n' } }).status, 2, "a marker in an Edit's stray content counted");
  });

  test('guard: OMEGA_CONSUMER_OVERRIDE=1 skips class 2 and never class 1', () => {
    const dir = guardBrand();
    const env = { OMEGA_CONSUMER_OVERRIDE: '1' };
    const shadow = write(dir, 'targets/web/src/_includes/core/head.html', 'a hand-written copy\n');
    const flagged = guard(shadow, { env });
    assert.strictEqual(flagged.status, 0, `the env flag did not skip the shadow check: ${describeRun(flagged)}`);

    for (const rel of ['node_modules/@omega.js/web/core/css/main.scss', 'targets/web/dist/index.html']) {
      assert.strictEqual(guard(path.join(dir, rel), { env }).status, 2, `${rel} escaped through the env flag`);
    }
    refusesRules(guard(rulesFile(RULES), { edit: INSIDE, env }), "omega's block, under the env flag");
  });

  test('guard: an Edit of database.rules.json outside omega\'s block passes', () => {
    const file = rulesFile(RULES);
    passes(guard(file, { edit: { old_string: '"notes": { ".read": false }', new_string: '"notes": { ".read": true }' } }), "a change to the brand's own rule");
    passes(guard(file, { edit: { old_string: OWN_RULE, new_string: `${OWN_RULE}    "drafts": { ".read": false },\n` } }), "a new rule of the brand's own");
  });

  test('guard: an Edit inside omega\'s block is refused, naming where the brand\'s own rules go', () => {
    refusesRules(guard(rulesFile(RULES), { edit: INSIDE }), "an Edit inside omega's block");
    refusesRules(guard(rulesFile(RULES), { edit: { ...INSIDE, content: RULES } }), "an Edit inside omega's block that carries a Write's content too");
  });

  test('guard: an Edit that starts outside omega\'s block and reaches into it is refused', () => {
    const file = rulesFile(RULES);
    refusesRules(guard(file, { edit: { old_string: `${OWN_RULE}${MARKER}`, new_string: OWN_RULE } }), 'an Edit that takes the opening marker');
    // The same reach with the block left as it reads is an edit of the brand's own rule alone
    passes(guard(file, { edit: { old_string: `${OWN_RULE}${MARKER}`, new_string: MARKER } }), "an Edit that names the marker and leaves it");
  });

  test('guard: a replace_all whose text also stands in omega\'s block is refused', () => {
    const file = rulesFile(RULES);
    refusesRules(guard(file, { edit: { old_string: '".read": false', new_string: '".read": true', replace_all: true } }), 'a replace_all that reaches the block');
    passes(guard(file, { edit: { old_string: '"notes"', new_string: '"memos"', replace_all: true } }), "a replace_all of the brand's own text");
  });

  test('guard: a Write of database.rules.json that leaves omega\'s block as it reads passes', () => {
    passes(guard(rulesFile(RULES), { content: RULES.replace('"notes"', '"memos"') }), 'a Write with the block untouched');
  });

  test('guard: a Write that drops omega\'s block, or changes one letter of it, is refused', () => {
    const file = rulesFile(RULES);
    refusesRules(guard(file, { content: RULES_WITHOUT_BLOCK }), 'a Write with no block');
    refusesRules(guard(file, { content: RULES.replace('"gatherings"', '"gatheringz"') }), 'a Write with one letter changed');
  });

  test('guard: with no block in database.rules.json, or no file, all but a block of omega\'s may be written', () => {
    const file = rulesFile(RULES_WITHOUT_BLOCK);
    passes(guard(file, { edit: { old_string: '"notes"', new_string: '"memos"' } }), 'an Edit of a file with no block');
    refusesRules(guard(file, { content: RULES }), 'a Write that brings a block in');
    refusesRules(guard(file, { edit: { old_string: OWN_RULE, new_string: RULES } }), 'an Edit that brings a block in');

    const absent = rulesFile();
    passes(guard(absent, { content: RULES_WITHOUT_BLOCK }), 'a new file with no block');
    refusesRules(guard(absent, { content: RULES }), 'a new file with a block');
    refusesRules(guard(absent, { edit: { old_string: '', new_string: RULES } }), 'a new file with a block, made by an Edit');
  });

  test('guard: an Edit of database.rules.json is matched as the Edit tool matches it', () => {
    // The tool reads CRLF as LF, and finds a straight quote by a curly one
    const windows = rulesFile(RULES.replaceAll('\n', '\r\n'));
    refusesRules(guard(windows, { edit: INSIDE }), 'an Edit across two CRLF lines of the block');
    passes(guard(windows, { edit: { old_string: OWN_RULE, new_string: '' } }), 'an Edit outside the block of a CRLF file');
    passes(guard(windows, { content: RULES }), 'a Write with the block untouched but for its line ends');

    refusesRules(guard(rulesFile(RULES), { edit: { old_string: 'the caller’s own', new_string: 'their own', replace_all: true } }), 'an Edit that finds the block by a curly quote');
  });

  test('a brand whose installed framework lacks the layout the guard reads is let through', () => {
    // An older OMEGA: the packages are installed, but with none of the core/,
    // themes/, templates/ or dist/omega/ trees the shadow lookup reads.
    const dir = brand({
      targets: {
        web: { name: 'old-web', dependencies: { '@omega.js/web': '^0.1.0' } },
        backend: { name: 'old-backend', dependencies: { '@omega.js/backend': '^0.1.0' } },
      },
    });
    install(dir, 'web', { 'package.json': '{ "name": "@omega.js/web", "version": "0.1.0" }\n', 'src/index.js': '// an older shape\n' });
    install(dir, 'backend', { 'package.json': '{ "name": "@omega.js/backend", "version": "0.1.0" }\n', 'src/index.js': '// an older shape\n' });

    for (const rel of [
      'targets/web/src/_includes/core/head.html',
      'targets/web/src/_layouts/blueprint/index.html',
      'targets/web/src/assets/css/base/_type.scss',
      'targets/backend/firestore.framework.rules',
      'targets/backend/src/routes/general/email/post.js',
    ]) {
      const result = guard(write(dir, rel, 'a hand-written file\n'));
      assert.strictEqual(result.status, 0, `${rel} was refused on a layout the guard cannot read: ${describeRun(result)}`);
    }

    // No install at all reads the same: nothing to mirror, nothing refused
    fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true });
    assert.strictEqual(guard(path.join(dir, 'targets/web/src/_includes/core/head.html')).status, 0);
  });

  test('guard: plain brand files and the brand\'s own rules source are free', () => {
    const dir = guardBrand();
    const free = [
      'targets/web/src/assets/css/brand.scss',
      'targets/backend/src/routes/checkout/post.js',
      'targets/backend/firestore.rules',
      'targets/backend/storage.rules',
      'targets/backend/firebase.json',
      'README.md',
      'config/omega.json5',
    ];
    for (const rel of free) {
      const result = guard(write(dir, rel, 'brand content\n'));
      assert.strictEqual(result.status, 0, `${rel} was refused: ${describeRun(result)}`);
    }
  });

  test('guard: the monorepo itself is never guarded', () => {
    const dir = monorepo();
    install(dir, 'web', { 'core/_includes/core/head.html': '<head></head>\n' });
    fs.mkdirSync(path.join(dir, 'brands', 'playground', 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'brands', 'playground', 'config', 'omega.json5'), "{\n  targets: {\n    web: { type: 'web' },\n  },\n}\n");
    write(dir, 'brands/playground/targets/web/package.json', JSON.stringify({ name: 'p', dependencies: { '@omega.js/web': '^1.0.0' } }));
    install(path.join(dir, 'brands', 'playground'), 'web', { 'core/_includes/core/head.html': '<head></head>\n' });

    for (const rel of [
      'brands/playground/targets/web/src/_includes/core/head.html',
      'packages/web/dist/index.js',
      'packages/web/core/_includes/core/head.html',
    ]) {
      const result = guard(write(dir, rel, 'crew content\n'));
      assert.strictEqual(result.status, 0, `${rel} was guarded inside the monorepo: ${describeRun(result)}`);
    }
  });

  test('guard: a project that is not a brand, and a missing jq, fail open', () => {
    const plain = project({ name: 'somebody-else', dependencies: { react: '^19.0.0' } });
    assert.strictEqual(guard(write(plain, 'node_modules/react/index.js', 'x\n')).status, 0);

    const nothing = mkTmp('omega-guard-bare-');
    fs.mkdirSync(path.join(nothing, '.git'));
    const bare = guard(path.join(nothing, 'dist', 'index.js'));
    assert.strictEqual(bare.status, 0, `a directory with no manifest was guarded: ${describeRun(bare)}`);

    // No jq: a PATH carrying every other tool the script uses, and not that one.
    const dir = guardBrand();
    const jqless = guard(path.join(dir, 'targets', 'web', 'dist', 'index.html'), { env: { PATH: binOf(['env', 'bash', 'cat', 'dirname', 'basename', 'head', 'grep']) } });
    assert.strictEqual(jqless.status, 0, `no jq did not fail open: ${describeRun(jqless)}`);
  });

  test('guard: a relative file_path fails open instead of walking forever', () => {
    // No .git anywhere up the tree, which is what exposes the loop: a walk that
    // only stops at a git root never stops when `dirname` bottoms out at ".".
    const dir = mkTmp('omega-guard-rel-');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'a-brand', dependencies: { '@omega.js/manager': '^1.0.0' } }));
    // `dirname` of a relative path bottoms out at "." and stays there, so an
    // unanchored walk never terminates. Both walks refuse a non-absolute dir.
    const result = run(GUARD_HOOK, [], {
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: 'targets/web/src/_includes/core/head.html' },
      }),
      cwd: dir,
      timeout: 10000,
    });
    assert.strictEqual(result.timedOut, false, 'the hook spun forever on a relative path');
    assert.strictEqual(result.status, 0, `a relative path did not fail open: ${describeRun(result)}`);
  });

  test('guard: hooks.json wires the guard as a third PreToolUse Write|Edit command', () => {
    const hooks = readJson(path.join(ROOT, 'agent-plugins', 'claude', 'hooks', 'hooks.json')).hooks;
    const entry = hooks.PreToolUse.find((h) => h.matcher === 'Write|Edit');
    assert.ok(entry, 'no PreToolUse Write|Edit entry');
    const commands = entry.hooks.map((hook) => hook.command);
    assert.ok(commands.some((command) => /hooks\/guard\/run\.sh/.test(command)), 'the guard is not registered');
  });
});
