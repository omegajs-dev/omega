/**
 * Test: the compiled Firestore rules model. The brand's `firestore.rules` is SOURCE (pure rules, no hooks); the framework
 * half ships inside this package; every stage compiles the two into
 * `dist/firestore.rules`, which firebase.json points the emulator AND
 * `firebase deploy` at. A brand match block whose path names a framework block
 * MERGES into it, which is how a brand tightens.
 *
 * String work against temp dirs, no project, no emulator. What the merged rules
 * DO is proven against the real emulator in test/rules/brand-merge.test.js and
 * test/rules/field-helpers.test.js.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const {
  BRAND_RULES_SEED,
  COMPILED_RULES_FILE,
  RULES_VERSION,
  compileRules,
  compileFirestoreRules,
  extractDocumentsBody,
} = require('../../../dist/cli/utils/compile-rules.js');
const { stageFunctions } = require('../../../dist/cli/utils/stage-functions.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const PACKAGE_DIR = path.join(__dirname, '..', '..', '..');
const TEMPLATES_DIR = path.join(PACKAGE_DIR, 'templates');
const FIXTURE_DIR = path.join(PACKAGE_DIR, 'dist', 'test', 'fixtures', 'firebase-project');

// The dash the shipped rules files and the artifact header are written with.
const DASH = String.fromCharCode(0x2014);

/**
 * The shipped seed with `rules` written into its own rules region.
 * @param {string} [rules]
 * @returns {string}
 */
function brandSourceWith(rules) {
  const seed = jetpack.read(BRAND_RULES_SEED);
  if (!rules) {
    return seed;
  }

  const lineEnd = seed.indexOf('\n', seed.indexOf('// ─── Your rules ─'));

  return `${seed.slice(0, lineEnd + 1)}${rules}\n${seed.slice(lineEnd + 1)}`;
}

function seedTarget(prefix, brandSource) {
  const targetPath = mkTmp(prefix);

  jetpack.write(path.join(targetPath, 'package.json'), JSON.stringify({ name: 'rules-compile-app', dependencies: {} }, null, 2));
  jetpack.write(path.join(targetPath, 'src', 'index.js'), '// entry\n');
  jetpack.write(path.join(targetPath, 'config', 'omega.json5'), JSON.stringify({
    brand: { name: 'Rules Compile', url: 'https://rules-compile.test' },
    cloud: { config: { projectId: 'demo-rules-compile' } },
    targets: { backend: { type: 'backend' } },
  }, null, 2));
  jetpack.write(path.join(targetPath, 'firebase.json'), JSON.stringify({ firestore: { rules: COMPILED_RULES_FILE } }, null, 2));

  if (brandSource) {
    jetpack.write(path.join(targetPath, 'firestore.rules'), brandSource);
  }

  return targetPath;
}

function compileSeed() {
  return compileRules({ brandSource: jetpack.read(BRAND_RULES_SEED) }).compiled;
}

describe('Compiled Firestore rules: two sources, one artifact, merged by match', () => {
  // The header is the whole clarity requirement: a reader who opens the
  // generated file must learn, without leaving it, that it is generated and
  // WHICH two files to edit instead.
  test('compiled-header-names-both-sources-and-forbids-editing', async () => {
    const header = compileSeed().split('rules_version')[0];

    assert.ok(header.includes(`GENERATED FILE ${DASH} DO NOT EDIT`), 'the artifact must say it is generated');
    assert.match(header, /\.\/firestore\.rules/, 'the header must name the BRAND source');
    assert.match(header, /EDIT THAT FILE/, 'the header must say which file to edit instead');
    assert.match(header, /node_modules\/@omega\.js\/backend\/templates\/firestore\.framework\.rules/, 'the header must name the framework half by its install path');
    assert.strictEqual(header.includes(`rules schema v${RULES_VERSION}`), true, 'the header must stamp the rules schema version');
    assert.match(header, /MERGED/, 'the header must say that a matching block of yours merges in');
  });

  test('compiled-header-fits-in-eight-lines', async () => {
    const lines = compileSeed().split('\n');
    const header = lines.findIndex((line) => !line.startsWith('//'));

    assert.ok(header > 0, 'the artifact opens with a header');
    assert.ok(header <= 8, `the header runs ${header} lines`);
  });

  // One scope, or the halves cannot call each other's functions: Firestore
  // resolves functions within a match block, and ORs `allow` across sibling blocks.
  test('both-halves-share-one-documents-scope', async () => {
    const compiled = compileRules({ brandSource: brandSourceWith('    function brandOnlyHelper() {\n      return true;\n    }') }).compiled;
    const body = extractDocumentsBody(compiled, 'compiled');

    assert.strictEqual(compiled.match(/rules_version/g).length, 1, 'exactly one rules_version declaration');
    assert.strictEqual(compiled.match(/service cloud\.firestore/g).length, 1, 'exactly one service block');
    assert.strictEqual((compiled.match(/match \/databases\/\{database\}\/documents/g) || []).length, 1, 'exactly one documents match block');
    assert.match(body, /function brandOnlyHelper\(\)/, 'a brand function must land in the shared scope');
    assert.match(body, /function isUser\(identity\)/, 'the framework helpers must land in the same scope');
  });

  // The merge contract at the string level: the brand's condition ANDs onto the
  // framework's for the op both blocks declare, and the brand's block does NOT
  // also survive as a sibling (a sibling would only widen).
  test('a-brand-block-merges-into-the-framework-block-it-matches', async () => {
    const { compiled, merged, warnings } = compileRules({
      brandSource: brandSourceWith([
        '    match /users/{uid} {',
        '      allow create, update: if !isWritingAny([\'xp\']) && isEmailVerified();',
        '    }',
      ].join('\n')),
    });

    assert.deepStrictEqual(merged, ['/users/{uid}'], 'the merged block must be reported');
    assert.deepStrictEqual(warnings, [], 'a same-op merge has nothing to warn about');
    assert.match(compiled, /allow create, update: if isUser\(uid\) && !isWritingFrameworkField\(\) && \(!isWritingAny\(\['xp'\]\) && isEmailVerified\(\)\);/, 'the brand condition must be parenthesized and ANDed onto the framework\'s');
    assert.strictEqual((compiled.match(/match \/users\/\{uid\} \{/g) || []).length, 1, 'the brand block must be MERGED, never left as a widening sibling');
    assert.match(compiled, /allow read: if isUser\(uid\);/, 'an op the brand said nothing about is untouched');
    assert.match(compiled, /⤷ merged with your firestore\.rules/, 'the artifact must mark what merged into what');
  });

  // Wildcard names are the author's business: blocks pair on the PATH, and
  // the brand's variable is renamed to the framework's inside the fold-in.
  test('a-brand-wildcard-name-is-canonicalized-and-renamed', async () => {
    const { compiled, merged } = compileRules({
      brandSource: brandSourceWith([
        '    match /users/{userId} {',
        '      allow create, update: if isUser(userId);',
        '',
        '      match /journal/{entryId} {',
        '        allow read: if isUser(userId);',
        '      }',
        '    }',
      ].join('\n')),
    });

    // The `⤷ merged` marker quotes the brand's block, so only the RULES
    // (never the comments) have to be free of the brand's own name.
    const code = compiled.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

    assert.deepStrictEqual(merged, ['/users/{uid}'], 'the block must merge despite the different wildcard name');
    assert.strictEqual(code.includes('userId'), false, 'no rule may still name the brand\'s own wildcard');
    assert.match(compiled, /allow create, update: if isUser\(uid\) && !isWritingFrameworkField\(\) && \(isUser\(uid\)\);/, 'the folded condition must read the framework\'s variable');
    assert.match(compiled, /match \/journal\/\{entryId\} \{\n\s+allow read: if isUser\(uid\);/, 'a nested match must splice in, renamed');
  });

  // A path the framework never declares passes through, and an op it never
  // declares appends (it widens, as a sibling block did). An op covering the
  // same ground under another NAME (`get` beside `read`) appends and says so.
  test('a-brand-only-path-passes-through-and-a-brand-only-op-appends', async () => {
    const { compiled, warnings } = compileRules({
      brandSource: brandSourceWith([
        '    match /leaderboards/{id} {',
        '      allow read: if true;',
        '    }',
        '',
        '    match /users/{uid} {',
        '      allow delete: if isUser(uid);',
        '      allow get: if isAdmin();',
        '    }',
      ].join('\n')),
    });

    const brandSection = compiled.split('Framework rules (@omega.js/backend)')[0];
    const userBlock = compiled.split('match /users/{uid} {')[1].split('\n    }')[0];

    assert.match(brandSection, /match \/leaderboards\/\{id\} \{/, 'a brand-only path stays in the brand section, untouched');
    assert.match(userBlock, /⤷ from your firestore\.rules\n\s+allow delete: if isUser\(uid\);/, 'a brand-only op appends into the merged block');
    assert.match(userBlock, /allow create, update: if isUser\(uid\) && !isWritingFrameworkField\(\);/, 'the framework ops are untouched by an op it does not declare');
    assert.strictEqual(warnings.length, 1, `expected the widening warning, got ${warnings.length}`);
    assert.match(warnings[0], /your `allow get` overlaps the framework's `allow read`/, 'the widen-not-tighten case must be reported, never silent');

    // The other direction: ONE brand op covering SEVERAL framework ops. The
    // remedy names every one, or obeying it would tighten half the rule.
    const { warnings: aliasWarnings } = compileRules({
      brandSource: brandSourceWith([
        '    match /users/{uid} {',
        '      allow write: if isAdmin();',
        '    }',
      ].join('\n')),
    });

    assert.strictEqual(aliasWarnings.length, 1, `expected the widening warning, got ${aliasWarnings.length}`);
    assert.match(aliasWarnings[0], /your `allow write` overlaps the framework's `allow create, update`/, 'the warning must name every framework op the brand op covers');
    assert.match(aliasWarnings[0], /Meant to tighten\? Write `allow create, update`\./, 'the remedy must name every overlapping op, or obeying it half-tightens');
  });

  // The block over every document allows no write, so a brand's op there tightens nothing,
  // whatever its name: an admin's writes are allowed on a path of their own.
  const everyDocument = (...rules) => compileRules({
    brandSource: brandSourceWith(['    match /{doc=**} {', ...rules.map((rule) => `      ${rule}`), '    }'].join('\n')),
  }).warnings;
  const closesNothing = 'closes nothing here: an admin\'s browser writes through `match /{collection}/{document=**}`. Meant to tighten? Write `allow create, update, delete` there.';

  test('a-write-that-opens-and-closes-nothing-on-every-document-is-said-with-the-path-that-does', async () => {
    const said = [`firestore.rules: in \`match /{doc=**}\`, your \`allow write\` opens nothing and ${closesNothing}`];

    assert.deepStrictEqual(everyDocument('allow write: if false;'), said);
    assert.deepStrictEqual(everyDocument('allow read, write: if isAdmin() && isEmailVerified();'), said, 'the read beside it tightens, and is not named');

    // The second block meets a condition the first one was joined to
    const { warnings } = compileRules({
      brandSource: brandSourceWith(['write: if isAdmin()', 'write: if false'].map((rule) => `    match /{doc=**} {\n      allow ${rule};\n    }`).join('\n\n')),
    });
    assert.deepStrictEqual(warnings, said);
  });

  for (const op of ['create', 'update', 'delete']) {
    test(`a-lone-${op}-on-every-document-is-said-to-grant-and-to-close-nothing`, async () => {
      assert.deepStrictEqual(everyDocument(`allow ${op}: if isAdmin() && isEmailVerified();`), [
        `firestore.rules: in \`match /{doc=**}\`, your \`allow ${op}\` GRANTS ${op} on top of the framework's rules, and ${closesNothing}`,
      ]);
    });
  }

  test('a-write-for-every-admin-loses-nothing-and-the-path-that-tightens-is-taken-with-no-word', async () => {
    assert.deepStrictEqual(everyDocument('allow read, write: if isAdmin();'), []);

    const { compiled, warnings } = compileRules({
      brandSource: brandSourceWith('    match /{collection}/{document=**} {\n      allow create, update, delete: if false;\n    }'),
    });
    const block = compiled.split('match /{collection}/{document=**} {')[1].split('\n    }')[0];

    assert.deepStrictEqual(warnings, []);
    assert.deepStrictEqual(block.match(/allow [^:]+(?=:)|&& \(false\);/g), ['allow create, update', '&& (false);', 'allow delete', '&& (false);']);
  });

  // A framework statement covering several ops splits only as far as it must.
  test('a-multi-op-framework-statement-splits-only-for-the-tightened-op', async () => {
    const { compiled } = compileRules({
      brandSource: brandSourceWith([
        '    match /payments-carts/{cartId} {',
        '      allow update: if getIncomingData().total < 100;',
        '    }',
      ].join('\n')),
    });

    const block = compiled.split('match /payments-carts/{uid} {')[1].split('\n    }')[0];

    assert.match(block, /allow create: if isUser\(uid\) && isNewCart\(uid\);/, 'the untightened op keeps the framework condition alone');
    assert.match(block, /allow update: if isUser\(uid\)[\s\S]*?== 'completed' && isNewCart\(uid\)\)\) && \(getIncomingData\(\)\.total < 100\);/, 'only the tightened op carries the brand condition');
  });

  // Two brand blocks on the SAME canonical path: the second tightens what the
  // first produced, in order. The merge marker quotes the brand's path, braces
  // and all, so a merged block cannot be re-split on its text.
  test('two-brand-blocks-on-one-path-both-tighten-in-order', async () => {
    const { compiled, merged } = compileRules({
      brandSource: brandSourceWith([
        '    match /users/{userId} {',
        '      allow create, update: if !isWritingAny([\'xp\']);',
        '    }',
        '',
        '    match /users/{uid} {',
        '      allow create, update: if isEmailVerified();',
        '    }',
      ].join('\n')),
    });

    assert.deepStrictEqual(merged, ['/users/{uid}', '/users/{uid}'], 'both blocks must merge into the same framework block');
    assert.match(compiled, /allow create, update: if isUser\(uid\) && !isWritingFrameworkField\(\) && \(!isWritingAny\(\['xp'\]\)\) && \(isEmailVerified\(\)\);/, 'both brand conditions must AND on, in the order they were written');
    assert.strictEqual((compiled.match(/match \/users\/\{uid\} \{/g) || []).length, 1, 'the two blocks must land in the ONE framework block');
    assert.strictEqual((compiled.match(/⤷ merged with your firestore\.rules/g) || []).length, 2, 'every merge must be marked, not just the last one');
    assert.match(compiled, /allow read: if isUser\(uid\);/, 'an op neither block declared is untouched');
  });

  // The framework's user rule names CREATE and UPDATE only: `allow write` would
  // cover delete, where every field helper reads incoming data a delete lacks.
  // Delete is left to the admin catch-all, denied by the rule, not an error.
  test('the-framework-users-rule-declares-create-and-update-only', async () => {
    const block = compileSeed().split('match /users/{uid} {')[1].split('\n    }')[0];

    assert.match(block, /allow create, update: if isUser\(uid\) && !isWritingFrameworkField\(\);/, 'the write ops must be named, not spelled `write`');
    assert.match(block, /allow read: if isUser\(uid\);/, 'the read rule is unchanged');
    assert.strictEqual(/allow[^:]*\bwrite\b/.test(block), false, 'no `allow write` may survive: it silently covers delete');
    assert.strictEqual(/allow[^:]*\bdelete\b/.test(block), false, 'and delete is deliberately left to the admin catch-all');
  });

  // The malformed-doc guard on a notification token.
  test('notifications-update-requires-token-to-equal-the-doc-id', async () => {
    const compiled = compileSeed();
    const block = compiled.split('match /notifications/{token} {')[1].split('    }')[0];
    const update = block.split('allow update:')[1];

    assert.match(update, /getIncomingData\(\)\.token == token/, 'update must require the incoming token to equal the doc id');
    assert.match(update, /getIncomingData\(\)\.token == getExistingData\(\)\.token/, 'update must keep the token immutable');
    assert.match(block, /allow get: if true;/, 'get: if true stays by design (token-as-capability)');
  });

  // The build step: every stage rebuilds the artifact, because the stage
  // wipes dist/ and firebase.json points at what is left behind.
  test('every-stage-recompiles-the-artifact-from-the-brand-source', async () => {
    const targetPath = seedTarget('omega-rules-stage-', jetpack.read(BRAND_RULES_SEED));
    const artifact = path.join(targetPath, COMPILED_RULES_FILE);

    const { staged } = stageFunctions({ projectDir: targetPath });
    assert.strictEqual(staged.some((step) => step.includes('firestore.rules')), true, 'the stage must report the compile step');
    assert.strictEqual(jetpack.exists(artifact), 'file', 'the stage must write the compiled artifact');

    // A brand-source edit reaches the artifact on the next stage: this is
    // what the watch does when firestore.rules changes.
    const source = path.join(targetPath, 'firestore.rules');
    jetpack.write(source, brandSourceWith('    match /posts/{id} {\n      allow read: if true;\n    }'));
    stageFunctions({ projectDir: targetPath });

    assert.strictEqual(jetpack.read(artifact).includes('match /posts/{id} {'), true, 'a brand-source edit must recompile');
  });

  // Nothing reads a compiled artifact firebase.json does not name.
  test('firebase-json-targets-the-compiled-artifact', async () => {
    const template = jetpack.read(path.join(TEMPLATES_DIR, 'firebase.json'), 'json');
    const fixture = jetpack.read(path.join(FIXTURE_DIR, 'firebase.json'), 'json');

    assert.strictEqual(template.firestore.rules, COMPILED_RULES_FILE, 'the shipped firebase.json must point at the compiled artifact');
    assert.strictEqual(fixture.firestore.rules, COMPILED_RULES_FILE, 'the self-test fixture must point at the compiled artifact');
  });

  // A stale firebase.json would boot the emulator on the brand half alone,
  // every framework rule silently gone. The build refuses to be quiet about it.
  test('a-stale-firebase-json-target-is-reported-loudly', async () => {
    const targetPath = seedTarget('omega-rules-stale-', jetpack.read(BRAND_RULES_SEED));
    const warnings = [];

    jetpack.write(path.join(targetPath, 'firebase.json'), JSON.stringify({ firestore: { rules: 'firestore.rules' } }, null, 2));
    compileFirestoreRules({ projectDir: targetPath, onWarn: (message) => warnings.push(message) });

    assert.strictEqual(warnings.length, 1, `expected one warning, got ${warnings.length}`);
    assert.strictEqual(warnings[0], 'firebase.json points firestore.rules at "firestore.rules": it must be "dist/firestore.rules" or the framework rules never load.', 'the warning must name the stale target and the one value that loads the framework half');
    assert.strictEqual(jetpack.exists(path.join(targetPath, COMPILED_RULES_FILE)), 'file', 'the artifact is written all the same');
  });

  // The Firebase CLI reads a firebase.json with comments, so a build does too
  for (const [names, rules, warned] of [
    ['the compiled artifact warns about nothing', 'dist/firestore.rules', 0],
    ['the brand source gives the one warning', 'firestore.rules', 1],
  ]) {
    test(`a-firebase-json-with-a-comment-compiles, and one that names ${names}`, () => {
      const targetPath = seedTarget('omega-rules-comment-', jetpack.read(BRAND_RULES_SEED));
      jetpack.write(path.join(targetPath, 'firebase.json'), `{\n  // where the rules come from\n  "firestore": { "rules": "${rules}" }\n}\n`);
      const warnings = [];

      compileFirestoreRules({ projectDir: targetPath, onWarn: (message) => warnings.push(message) });

      assert.strictEqual(jetpack.read(path.join(targetPath, COMPILED_RULES_FILE)), compileSeed());
      assert.strictEqual(warnings.length, warned, warnings.join('\n'));
    });
  }

  // The brand source is a teaching surface: it has to tell a brand how the
  // merge works and which helpers it may call.
  test('the-seeded-brand-source-teaches-the-merge-and-the-helpers', async () => {
    const seed = jetpack.read(BRAND_RULES_SEED);

    assert.strictEqual(seed.includes('OMEGA Rules'), false, 'the seed must carry no managed marker block');
    assert.match(seed, /templates\/firestore\.framework\.rules/, 'the seed must point at the framework half');
    assert.match(seed, /MERGE-BY-MATCH/, 'the seed must teach the merge model');
    assert.match(seed, /allow create, update: if isUser\(uid\) && !isWritingFrameworkField\(\) && \(!isWritingAny\(\['xp'\]\) && isEmailVerified\(\)\);/, 'the seed must carry the worked example of a merge');
    for (const helper of ['isUser', 'isAdmin', 'isAuthenticated', 'getAuthUid', 'getAuthEmail', 'getRoles', 'getExistingData', 'getIncomingData', 'isWritingField', 'isWritingAny', 'isOwner', 'isEmailVerified']) {
      assert.strictEqual(seed.includes(`${helper}(`), true, `the seed must name the ${helper}() helper as callable`);
    }
    assert.match(seed, /TOP-LEVEL: protecting `xp\.total` means listing `'xp'`/, 'the seed must warn that the field list is top-level');
  });
});
