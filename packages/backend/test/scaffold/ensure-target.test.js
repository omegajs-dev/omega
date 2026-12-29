/**
 * Test: `ensureTarget()`, the local, idempotent scaffold every verb runs.
 *
 * The "write it if missing" half (the config artifacts, the Node version, the
 * defaults tree) is one function that `ensureStaged()` calls, so nobody has to
 * remember a setup command per target. It must heal a fresh target on the first
 * run and go completely quiet on the second.
 *
 * Run (from packages/backend): npm test -- test/scaffold/ensure-target.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

/** The vendored devkit module whose peer installer ensureTarget runs on each verb. */
const TARGET_DEPENDENCIES = path.join(__dirname, '..', '..', 'dist', 'vendor', 'devkit', 'target-dependencies.js');

const { ensureTargetOffline } = require('../lib/_ensure-target-offline.js');
const BuildCommand = require('../../dist/cli/commands/build.js');
const TestCommand = require('../../dist/cli/commands/test.js');
const { writeJson } = require('../../dist/vendor/devkit/write-json.js');
const { RULES_VERSION } = require('../../dist/cli/utils/compile-rules.js');
const { renderNewsletter } = require('../../dist/omega/libraries/email/generators/lib/mjml-template.js');
const { loadConfig } = require('../lib/_shared-config.js');
const NEWSLETTER_ISSUE = require('../fixtures/email/clean.json');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureWrites } = require('@omega.js/backend/test');

/** A virgin backend target: a manifest and nothing else. Its peers are declared, so a verb run here installs nothing. */
function seedTarget() {
  const dir = fs.realpathSync(mkTmp('omega-ensure-target-'));
  jetpack.write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0', dependencies: frameworkPackage.peerDependencies }, null, 2));
  return dir;
}

/** The scripts both writers derive: the verb table's, the manifest's declarations over them. */
const frameworkPackage = require('../../package.json');
const { verbScripts, projectScripts } = require('../../dist/vendor/devkit/verb-scripts.js');
const { getTests } = require('../../dist/cli/commands/setup-tests/index.js');
const { CUSTOM_OWNED_SCRIPTS: CUSTOM_OWNED } = require('../../dist/cli/utils/project-type.js');
const PROJECT_SCRIPTS = projectScripts(frameworkPackage);

// The backend's door: a handler-body call, since a top-level import cannot use it
const DOOR = "omega.require('fs-jetpack') inside the handler body";

// The Realtime rules as a new brand gets them: the shipped file with today's number in its marker
const SHIPPED_RULES = jetpack.read(path.join(__dirname, '..', '..', 'templates', 'database.rules.json')).replace('(v0.0.0)', `(v${RULES_VERSION})`);

// omega's block in a brand's rules file, its two marker lines with it
const RULES_BLOCK = /\/\/ =+ OMEGA Rules \(v[\d.]+\) =+[\s\S]*\/\/ =+ End OMEGA Rules =+/;
const TODAYS_BLOCK = SHIPPED_RULES.match(RULES_BLOCK)[0];

/** A brand's rules file: omega's block, with rules of the brand's own before and after it. */
const rulesFile = ({ block = TODAYS_BLOCK, before = '', after = '' }) => `{\n  "rules": {\n    ${before}\n    ${block}\n    ${after}\n  }\n}\n`;

/** What omega says of a name that stands in its block and outside it. */
const heldTwice = (name) => `database.rules.json holds "${name}" twice, in omega's block and outside it, and Firebase refuses such a file: take your own out, or give it another name`;

/** The target manifest, parsed. */
function manifestOf(dir) {
  return JSON.parse(jetpack.read(path.join(dir, 'package.json')));
}

/** ensureTarget with its output captured, its peer install recorded and never run. */
async function run(dir) {
  const lines = [];
  const warnings = [];
  const { result, peers } = await ensureTargetOffline({ projectDir: dir, log: (message) => lines.push(message), warn: (message) => warnings.push(message) });
  return { ...result, lines, warnings, peers };
}

/** `run` over a target with these Realtime rules: the file after it, and the warnings that name the file. */
async function runWithRules(contents) {
  const dir = seedTarget();
  const file = path.join(dir, 'database.rules.json');
  jetpack.write(file, contents);

  const { warnings } = await run(dir);
  return { rules: jetpack.read(file), warned: warnings.filter((line) => line.includes('database.rules.json')) };
}

/** runEnsureTarget as a verb runs it, every line it prints captured. */
async function runVerb(dir) {
  const command = new BuildCommand({ firebaseProjectPath: dir, argv: {}, options: {} });
  const lines = [];
  command.log = (message) => lines.push(String(message));
  command.logWarning = (message) => lines.push(String(message));
  await command.runEnsureTarget();
  return lines;
}

/**
 * runVerb with devkit's peer installer stubbed for that ONE call: the options
 * it was handed come back instead of an npm install, and the real installer
 * is restored before the next case, so no other file inherits the stub.
 */
async function runVerbRecordingPeers(dir) {
  const module = require(TARGET_DEPENDENCIES);
  const real = module.ensurePeerDependencies;
  const calls = [];
  module.ensurePeerDependencies = async (options) => { calls.push(options); };
  try {
    await runVerb(dir);
  } finally {
    module.ensurePeerDependencies = real;
  }
  return calls;
}

/** A target whose src/index.js requires fs-jetpack, its manifest declaring `dependencies`. */
function seedRequiringTarget(dependencies) {
  const dir = seedTarget();
  jetpack.write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0', dependencies: { ...frameworkPackage.peerDependencies, ...dependencies } }, null, 2));
  jetpack.write(path.join(dir, 'src', 'index.js'), "const jetpack = require('fs-jetpack');\n\nmodule.exports = { jetpack };\n");
  return dir;
}

describe('ensureTarget(): the verbs scaffold the target, once, then quietly', () => {
  test('a-fresh-target-gets-the-scaffold', async () => {
    const dir = seedTarget();

    try {
      const first = await run(dir);

      assert.strictEqual(jetpack.exists(path.join(dir, '.firebaserc')), 'file', '.firebaserc is derived from the resolved config');
      assert.strictEqual(jetpack.exists(path.join(dir, 'firebase.json')), 'file', 'firebase.json is scaffolded from the template');
      assert.strictEqual(jetpack.exists(path.join(dir, 'src', 'index.js')), 'file', 'the authored Cloud Functions entry is seeded');
      assert.strictEqual(jetpack.exists(path.join(dir, 'firestore.rules')), 'file', "the brand's rules SOURCE half is seeded");
      assert.strictEqual(jetpack.exists(path.join(dir, 'database.rules.json')), 'file', 'the emulator dies ENOENT without it');
      assert.strictEqual(jetpack.exists(path.join(dir, 'config', 'omega.json5')), 'file', 'a standalone target carries the full config template');

      assert.strictEqual(first.written.length > 0, true, 'the first run reports what it wrote');
      assert.strictEqual(first.lines.length > 0, true, 'the first run says so');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('a-brand-color-added-to-the-copied-config-is-the-newsletters', async () => {
    const dir = seedTarget();
    const file = path.join(dir, 'config', 'omega.json5');

    await run(dir);

    const copied = JSON5.parse(jetpack.read(file));
    writeJson(file, { ...copied, brand: { ...copied.brand, color: '#166534' } });

    const { brand, marketing } = loadConfig(dir, 'backend', { record: false }).config;
    const { html } = await renderNewsletter({
      brand,
      newsletterConfig: marketing.newsletter.content[0],
      structure: structuredClone(NEWSLETTER_ISSUE),
      imagePaths: [],
    });
    const seen = ['#166534', '#5b5bff'].filter((color) => html.toLowerCase().includes(color));

    assert.deepStrictEqual(seen, ['#166534'], 'the newsletter is in the brand\'s color, with nothing in omega\'s purple');
  });

  test('a-project-used-alone-collects-both-lists-and-sends-nothing-by-itself-and-its-copied-config-hides-no-default-of-the-email-switches', async () => {
    const dir = seedTarget();
    const switches = (defaults) => {
      const { config, errors } = loadConfig(dir, 'backend', { record: false, defaults });

      assert.deepStrictEqual(errors, []);
      const { campaigns, newsletter, prune } = config.marketing;
      return { campaigns: campaigns.enabled, newsletter: newsletter.enabled, sales: campaigns.recurring?.enabled, weekly: newsletter.recurring?.enabled, prune: prune.enabled };
    };

    await run(dir);

    assert.deepStrictEqual(switches(), { campaigns: true, newsletter: true, sales: false, weekly: false, prune: false });
    // Each default turned round: a line in the copied file would stand over it
    const turnedRound = { enabled: false, recurring: { enabled: true } };
    assert.deepStrictEqual(switches({ marketing: { campaigns: turnedRound, newsletter: turnedRound, prune: { enabled: true } } }), { campaigns: false, newsletter: false, sales: true, weekly: true, prune: true });
  });

  test('a-project-used-alone-names-the-toolchain-node-at-its-root', async () => {
    const dir = seedTarget();

    await run(dir);

    const manifest = manifestOf(dir);
    assert.strictEqual((jetpack.read(path.join(dir, '.nvmrc')) || '').trim(), 'v24');
    assert.deepStrictEqual(manifest.devEngines, { runtime: { name: 'node', version: '^24' } });
    assert.strictEqual(manifest.engines, undefined, 'the runtime Node is the staged package\'s to name');
  });

  test('a-brand-target-names-no-node-version-of-its-own', async () => {
    const brand = fs.realpathSync(mkTmp('omega-ensure-target-node-'));
    const targetDir = path.join(brand, 'targets', 'backend');
    jetpack.write(path.join(brand, 'package.json'), JSON.stringify({ name: 'acme', private: true, workspaces: ['targets/*'] }, null, 2));
    jetpack.write(path.join(brand, 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' }, targets: { backend: { type: 'backend' } } }\n");
    jetpack.write(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-backend', version: '0.0.0', dependencies: frameworkPackage.peerDependencies }, null, 2));

    await run(targetDir);

    const manifest = manifestOf(targetDir);
    assert.strictEqual(manifest.license, 'UNLICENSED', 'the scaffold ran on the target manifest');
    assert.strictEqual(jetpack.exists(path.join(targetDir, '.nvmrc')), false);
    assert.strictEqual(manifest.engines, undefined);
    assert.strictEqual(manifest.devEngines, undefined);
  });

  test('the-license-is-stated-once-and-never-overwritten', async () => {
    // UNLICENSED is npm's word for closed-source commercial code, and
    // every framework's ensure-target seeds it the same way, so a target
    // manifest never ships the "no license field" npm warning. A brand that
    // authored its own keeps it: licensing is the brand's call.
    const fresh = seedTarget();
    const authored = seedTarget();

    try {
      await run(fresh);
      assert.strictEqual(manifestOf(fresh).license, 'UNLICENSED', 'a manifest stating no license gets the default');

      jetpack.write(path.join(authored, 'package.json'), JSON.stringify({ name: 'fixture-backend', license: 'MIT' }, null, 2));
      await run(authored);
      assert.strictEqual(manifestOf(authored).license, 'MIT', 'an authored license survives every verb run');
    } finally {
      jetpack.remove(fresh);
      jetpack.remove(authored);
    }
  });

  test('a-second-run-is-a-silent-no-op', async () => {
    const dir = seedTarget();

    try {
      await run(dir);
      const before = jetpack.inspectTree(dir, { checksum: 'sha1' });

      const second = await run(dir);
      const after = jetpack.inspectTree(dir, { checksum: 'sha1' });

      assert.deepStrictEqual(second.written, [], 'nothing is written twice');
      assert.deepStrictEqual(second.merged, [], 'a byte-identical default is not a merge');
      assert.deepStrictEqual(second.changed, [], 'nothing is migrated twice');
      assert.deepStrictEqual(second.lines, [], 'idempotent means quiet');
      assert.strictEqual(after.checksum, before.checksum, 'the tree is byte-identical after a second run');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('consumer-authored-files-are-never-clobbered', async () => {
    const dir = seedTarget();

    try {
      jetpack.write(path.join(dir, 'src', 'index.js'), '// mine\n');
      jetpack.write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-backend', description: 'Our own backend' }, null, 2));

      await run(dir);

      assert.strictEqual(jetpack.read(path.join(dir, 'src', 'index.js')), '// mine\n', 'an authored entry survives');
      assert.strictEqual(manifestOf(dir).description, 'Our own backend', 'an authored manifest key survives');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('an-empty-firebase-json-is-scaffolded-over', async () => {
    const template = JSON.parse(jetpack.read(path.join(__dirname, '..', '..', 'templates', 'firebase.json')));

    for (const contents of ['', '{}']) {
      const dir = seedTarget();
      jetpack.write(path.join(dir, 'firebase.json'), contents);

      const result = await run(dir);

      assert.ok(result.written.includes('firebase.json'), `a firebase.json of ${JSON.stringify(contents)} is reported written`);
      assert.deepStrictEqual(JSON.parse(jetpack.read(path.join(dir, 'firebase.json'))), template, `a firebase.json of ${JSON.stringify(contents)} takes the template`);
    }
  });

  test('a-realtime-rules-file-that-is-missing-or-empty-is-written-with-todays-number', async () => {
    for (const contents of [null, '']) {
      const dir = seedTarget();
      if (contents !== null) jetpack.write(path.join(dir, 'database.rules.json'), contents);

      const { written } = await run(dir);

      assert.ok(written.includes('database.rules.json'), `a file of ${JSON.stringify(contents)} is reported written`);
      assert.strictEqual(jetpack.read(path.join(dir, 'database.rules.json')), SHIPPED_RULES, `a file of ${JSON.stringify(contents)} takes the shipped rules`);
    }
  });

  test('an-older-realtime-block-is-replaced-and-the-brands-own-rules-beside-it-stay', async () => {
    const dir = seedTarget();
    const file = path.join(dir, 'database.rules.json');
    const brandFile = (block) => `{\n  // Ours\n  "rules": {\n    "scores": { ".read":true },\n    ${block}\n\n    "chat": { "$room": { ".write": "auth != null" } }\n  }\n}`;
    jetpack.write(file, brandFile('// ========== OMEGA Rules (v1.0.0) ==========\n    "sessions": { ".write": true },\n    // ========== End OMEGA Rules =========='));

    const first = await run(dir);

    assert.strictEqual(jetpack.read(file), brandFile(TODAYS_BLOCK), 'the block is the shipped one, and the rest is byte for byte as before');
    assert.ok(first.changed.some((line) => line.includes('database.rules.json')), `the run names the file, got ${JSON.stringify(first.changed)}`);

    const stamp = fs.statSync(file).mtimeMs;
    const second = await run(dir);

    assert.deepStrictEqual([second.written, second.changed], [[], []], 'a second run has nothing to say');
    assert.strictEqual(fs.statSync(file).mtimeMs, stamp, 'and writes no file');
  });

  test('a-realtime-rules-file-with-no-block-is-left-alone-and-said', async () => {
    const dir = seedTarget();
    const contents = '{\n  "rules": {\n    "sessions": { ".read": false }\n  }\n}\n';
    jetpack.write(path.join(dir, 'database.rules.json'), contents);

    const { written, changed, warnings } = await run(dir);

    assert.strictEqual(jetpack.read(path.join(dir, 'database.rules.json')), contents, 'the file is byte for byte as before');
    assert.deepStrictEqual([...written, ...changed].filter((line) => line.includes('database.rules.json')), [], 'the run claims no change to it');
    assert.strictEqual(warnings.filter((line) => line.includes('database.rules.json')).length, 1, 'and one warning names it, since a deploy ships it as it stands');
  });

  test('a-rule-of-the-brands-own-under-a-name-of-omegas-block-is-left-alone-and-said', async () => {
    const contents = rulesFile({ after: '"sessions": { ".read": false }' });

    const { rules, warned } = await runWithRules(contents);

    assert.strictEqual(warned.length, 1, `one warning, got ${JSON.stringify(warned)}`);
    assert.ok(warned[0].includes(heldTwice('sessions')), `it names the rule, got ${warned[0]}`);
    assert.strictEqual(rules, contents, 'the file is byte for byte as before');
  });

  test('one-before-omegas-block-is-said-too-behind-a-rule-that-quotes-a-lone-quote', async () => {
    // The lone \" ends no string: read as one that does, it turns every quote after it the wrong way round
    const { warned } = await runWithRules(rulesFile({ before: `"notes": { ".validate": "!newData.val().contains('\\"')" },\n    "sessions": { ".read": false },` }));

    assert.ok(warned.join('\n').includes(heldTwice('sessions')), `it names the rule, got ${JSON.stringify(warned)}`);
  });

  test('a-name-of-omegas-block-that-is-no-second-rule-beside-it-is-not-said', async () => {
    for (const [what, after] of [
      ['a rule under another name', '"clubs": { ".read": true }'],
      ['the name deeper down', '"clubs": { "sessions": { ".read": true } }'],
      ['the name in a comment', '// "sessions": { ".read": true },\n    /* "sessions": { ".read": true } */'],
      ['the name in a string with a \\" before it', '".validate": "newData.child(auth.uid == \\"\\" ? \\"sessions\\" : \\"clubs\\").exists()"'],
      ['the name deeper down, after a string that quotes a bracket', '"clubs": { ".validate": "newData.val() != \\"}\\"", "sessions": { ".read": true } }'],
    ]) {
      const { warned } = await runWithRules(rulesFile({ after }));

      assert.deepStrictEqual(warned, [], what);
    }
  });

  test('a-block-brought-up-to-date-over-a-rule-of-the-brands-own-is-said-by-the-same-run', async () => {
    const after = '"sessions": { ".read": false }';
    const older = '// ========== OMEGA Rules (v1.0.0) ==========\n    "visits": { ".write": true },\n    // ========== End OMEGA Rules ==========';

    const { rules, warned } = await runWithRules(rulesFile({ block: older, after }));

    assert.strictEqual(rules, rulesFile({ after }), 'the block is today\'s, and the brand\'s own rule stays beside it');
    assert.ok(warned.join('\n').includes(heldTwice('sessions')), `the run names the rule that now stands twice, got ${JSON.stringify(warned)}`);
  });

  test('the-standard-scripts-sync-to-their-defaults-on-every-run', async () => {
    // ONE overwrite policy with the three sibling frameworks and with the
    // manager walk: a key this framework declares is framework-owned
    // and takes the default on every verb run; a consumer who wants other
    // behavior uses hook points, never an edited standard script.
    const dir = seedTarget();

    try {
      await run(dir);

      for (const [key, value] of Object.entries(PROJECT_SCRIPTS)) {
        assert.strictEqual(manifestOf(dir).scripts[key], value, `a fresh target gets the framework default for ${key}`);
      }

      // A hand-edited standard key and a consumer-added one
      const edited = manifestOf(dir);
      edited.scripts.deploy = 'echo mine';
      edited.scripts.render = 'render deploy';
      jetpack.write(path.join(dir, 'package.json'), JSON.stringify(edited, null, 2));

      const healed = await run(dir);
      const after = manifestOf(dir);
      assert.strictEqual(after.scripts.deploy, PROJECT_SCRIPTS.deploy, 'an edited standard script is rewritten to the default');
      assert.strictEqual(after.scripts.render, 'render deploy', 'a key the framework never declares is the consumer\'s own');
      assert.strictEqual(healed.changed.length > 0, true, 'and the run reports the sync');
      assert.strictEqual(jetpack.read(path.join(dir, 'package.json')).endsWith('\n'), true, 'the write keeps npm\'s trailing newline, like every sibling writer');

      // Converged: a third run writes nothing
      const before = jetpack.read(path.join(dir, 'package.json'));
      const third = await run(dir);
      assert.deepStrictEqual(third.changed, [], 'a converged manifest is not a change');
      assert.strictEqual(jetpack.read(path.join(dir, 'package.json')), before, 'and is byte-identical');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('the-verb-scripts-derive-from-the-verb-table', async () => {
    const dir = seedTarget();

    try {
      await run(dir);
      const scripts = manifestOf(dir).scripts;
      const derived = verbScripts(frameworkPackage.name);

      const declaredScripts = frameworkPackage.projectScripts || {};
      for (const [verb, command] of Object.entries(derived)) {
        const declared = declaredScripts[verb];
        assert.strictEqual(scripts[verb], declared || command, `${verb} lands as ${declared ? 'its declared command' : 'its bare verb'}`);
      }
      assert.strictEqual(scripts.start, 'omega dev', 'the dev row derives npm\'s start, like on every framework');
      assert.strictEqual(scripts.test, 'omega test', 'test is the verb like on every framework');
      for (const retired of ['emulator', 'test:static', 'test:emulator']) {
        assert.strictEqual(scripts[retired], undefined, `no \`${retired}\` script: dev and test are the entries`);
      }

      // No verb script is typed by hand: the manifest declares only what the table cannot derive
      const typed = Object.keys(declaredScripts).filter((key) => key in derived);
      assert.deepStrictEqual(typed, []);
    } finally {
      jetpack.remove(dir);
    }
  });

  test('the-standard-scripts-spell-the-verb-bare', async () => {
    // Bare `omega <verb>` inside a package script, web's form and the one
    // the three siblings share: npm already puts node_modules/.bin
    // on the path there, so the `npx` prefix bought nothing. It stays
    // canonical for docs and the terminal, never for a script.
    for (const [key, value] of Object.entries(PROJECT_SCRIPTS)) {
      assert.strictEqual(value.includes('npx omega'), false, `${key} must spell the verb bare`);
    }

    const dir = seedTarget();

    try {
      // A target still carrying the old spelling, plus a consumer key that
      // happens to use npx: only the framework-owned ones are rewritten
      const seeded = manifestOf(dir);
      seeded.scripts = { start: 'npx omega serve', deploy: 'npx omega deploy', lint: 'npx eslint .' };
      jetpack.write(path.join(dir, 'package.json'), JSON.stringify(seeded, null, 2));

      await run(dir);
      const healed = manifestOf(dir).scripts;

      assert.strictEqual(healed.start, PROJECT_SCRIPTS.start, 'the old `npx omega serve` heals to the bare verb');
      assert.strictEqual(healed.deploy, PROJECT_SCRIPTS.deploy, 'and so does every other framework-owned key');
      assert.strictEqual(healed.lint, 'npx eslint .', 'a key the framework never declares is the consumer\'s own');

      // Converged: the second pass writes nothing
      const before = jetpack.read(path.join(dir, 'package.json'));
      assert.deepStrictEqual((await run(dir)).changed, [], 'a healed manifest is not a change');
      assert.strictEqual(jetpack.read(path.join(dir, 'package.json')), before, 'and is byte-identical');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('a-custom-server-backend-keeps-the-verbs-its-mode-refuses', async () => {
    // Per KEY, not per target: a custom-server backend names
    // its own start/deploy because those verbs refuse in that mode; the
    // rest of the standard keys are still this framework's.
    const dir = seedTarget();

    try {
      jetpack.write(path.join(dir, 'config', 'omega.json5'), JSON.stringify({
        brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
        targets: { backend: { type: 'backend', projectType: 'custom' } },
      }));
      const seeded = manifestOf(dir);
      seeded.scripts = { start: 'node server.js' };
      jetpack.write(path.join(dir, 'package.json'), JSON.stringify(seeded, null, 2));

      await run(dir);
      const scripts = manifestOf(dir).scripts;

      assert.strictEqual(scripts.start, 'node server.js', 'the brand names its own server command');
      for (const key of CUSTOM_OWNED) {
        if (key === 'start') continue;
        assert.strictEqual(scripts[key], undefined, `${key} is the brand's in custom mode: never written, never scaffolded`);
      }
      for (const key of Object.keys(PROJECT_SCRIPTS)) {
        if (CUSTOM_OWNED.includes(key)) continue;
        assert.strictEqual(scripts[key], PROJECT_SCRIPTS[key], `${key} still works in custom mode, so the framework still owns it`);
      }

      // Converged: a second run writes nothing
      const before = jetpack.read(path.join(dir, 'package.json'));
      assert.deepStrictEqual((await run(dir)).changed, [], 'a converged custom target is not a change');
      assert.strictEqual(jetpack.read(path.join(dir, 'package.json')), before, 'and is byte-identical');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('staging-runs-it-first-so-every-verb-does', async () => {
    // ensureStaged() is the one call every runtime surface makes before it
    // touches dist/: emulator, serve, test, build, deploy. Reading it here
    // proves the wiring without booting a verb.
    const source = jetpack.read(path.join(__dirname, '..', '..', 'dist', 'cli', 'commands', 'base-command.js'));

    assert.match(source, /ensureTarget\(/, 'ensureStaged() runs the scaffold before it stages');
  });

  test('a-verb-prints-the-scaffolds-warnings-and-build-runs-it-first', async () => {
    // A brand target whose AGENTS.md carries notes is kept with a
    // move-it warning. The verb has to print that warning, not drop it,
    // and a bare `omega build` has to reach the scaffold at all.
    const brand = fs.realpathSync(mkTmp('omega-ensure-target-brand-'));
    const targetDir = path.join(brand, 'targets', 'backend');

    try {
      jetpack.write(path.join(brand, 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
      jetpack.write(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-backend', version: '0.0.0', dependencies: frameworkPackage.peerDependencies }, null, 2));
      jetpack.write(path.join(targetDir, 'AGENTS.md'),
        '# ========== Default Values ==========\nframework guidance\n\n# ========== Custom Values ==========\nOur deploy needs the VPN up.\n');

      const command = new BuildCommand({ firebaseProjectPath: targetDir, argv: {}, options: {} });
      const warnings = [];
      command.log = () => {};
      command.logWarning = (message) => warnings.push(message);
      await command.runEnsureTarget();

      assert.ok(warnings.some((message) => message.includes('Kept AGENTS.md')), 'the scaffold warning reaches the verb output');
      assert.match(jetpack.read(path.join(targetDir, 'AGENTS.md')), /VPN/, 'the notes stay');

      // Build runs the scaffold before it stages: stop it at that seam.
      const order = [];
      command.attachVerbLog = () => {};
      command.runEnsureTarget = () => { order.push('ensureTarget'); throw new Error('stop'); };
      await command.execute().catch((error) => order.push(error.message));
      assert.deepStrictEqual(order, ['ensureTarget', 'stop'], 'build reaches ensureTarget first');
    } finally {
      jetpack.remove(brand);
    }
  });

  test('a-workspace-root-is-refused-without-writing-a-file', async () => {
    // The accident: `omega deploy` at a workspace root scaffolding a whole
    // backend target into it (firebase.json, src/, rules) before failing
    // anyway. Parity with the same case in @omega.js/desktop's suite.
    const dir = seedTarget();

    try {
      const manifestPath = path.join(dir, 'package.json');
      jetpack.write(manifestPath, `${JSON.stringify({ name: 'acme', workspaces: ['targets/*'] }, null, 2)}\n`);
      const before = jetpack.read(manifestPath);

      let refusal = null;
      try {
        await run(dir);
      } catch (e) {
        refusal = e;
      }

      assert.ok(refusal, 'a workspace root fails loud, not silently');
      assert.match(refusal.message, /refusing to scaffold into/, 'the refusal says what it refused');
      assert.match(refusal.message, /declares "workspaces"/, 'and why');
      assert.strictEqual(refusal.message.includes(dir), true, 'naming the directory it was aimed at');

      assert.deepStrictEqual(jetpack.list(dir), ['package.json'], 'nothing was scaffolded');
      assert.strictEqual(jetpack.read(manifestPath), before, 'the manifest is byte-identical');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('the-frameworks-own-tree-is-not-a-consumer-target', async () => {
    // Running the framework's own suite from packages/backend puts the
    // framework at the cwd. Scaffolding there would scatter the consumer
    // defaults through the package. Sibling of the same guard in
    // @omega.js/desktop's ensure-target.
    const dir = seedTarget();

    try {
      const frameworkName = require('../../package.json').name;
      jetpack.write(path.join(dir, 'package.json'), JSON.stringify({ name: frameworkName, version: '0.0.0' }, null, 2));

      const result = await run(dir);

      assert.deepStrictEqual(result.written, [], 'nothing is written into the framework tree');
      assert.deepStrictEqual(result.changed, [], 'the manifest is left alone');
      assert.deepStrictEqual(result.lines, [], 'and it says nothing: a normal state, not a broken one');
      assert.strictEqual(jetpack.exists(path.join(dir, 'firebase.json')), false, 'no consumer artifact appears');

      // The verb aligns no peers either: the framework's own manifest is not a consumer's
      assert.strictEqual((await runVerbRecordingPeers(dir)).length, 0, 'no peer install runs on the framework\'s own tree');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('an-undeclared-framework-dependency-gets-one-warning-naming-the-door', async () => {
    // The require keeps working by hoisting: the verb never errors, it
    // names the two fixes once, declare it or load the framework's copy.
    const dir = seedRequiringTarget({});

    try {
      const lines = await runVerb(dir);
      const nudges = lines.filter((line) => line.includes(DOOR));

      assert.strictEqual(nudges.length, 1, `one warning line for the one package: ${lines.join(' | ')}`);
      assert.match(nudges[0], /npm install fs-jetpack/, 'and it names the other fix too');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('a-declared-framework-dependency-gets-no-warning', async () => {
    const dir = seedRequiringTarget({ 'fs-jetpack': '^5.1.0' });

    try {
      const lines = await runVerb(dir);

      assert.deepStrictEqual(lines.filter((line) => line.includes('fs-jetpack')), [], 'a consumer-declared version always wins, silently');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('a-route-that-calls-a-function-by-its-raw-address-is-named-with-its-line-and-the-scaffold-goes-on', async () => {
    const dir = seedTarget();
    const route = path.join('src', 'routes', 'essays', 'get.js');
    jetpack.write(path.join(dir, route), "\nfetch('https://us-central1-acme.cloudfunctions.net/essays');\n");

    const { warnings, written } = await run(dir);

    assert.ok(warnings.some((line) => line.includes(`${route}:2: `)), `no warning names the call: ${warnings.join(' | ')}`);
    assert.ok(written.length > 0, 'the defaults tree is written');
  });

  test('every-verb-aligns-the-backends-peer-dependencies', async () => {
    // The one peer mechanism desktop and extension already run: devkit's
    // ensurePeerDependencies, handed the backend's own peer set.
    const peers = frameworkPackage.peerDependencies;
    assert.deepStrictEqual(Object.keys(peers).sort(), ['firebase-admin', 'firebase-functions'], 'the backend peers on the two firebase packages');

    const dir = seedTarget();

    try {
      const calls = await runVerbRecordingPeers(dir);

      assert.strictEqual(calls.length, 1, 'runEnsureTarget calls ensurePeerDependencies once');
      assert.strictEqual(calls[0].projectDir, dir, 'on the verb\'s target');
      assert.deepStrictEqual(calls[0].package.peerDependencies, peers, 'with the backend\'s peer set');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('a-test-run-prints-the-framework-deps-nudge-once', async (t) => {
    // `omega test` scaffolds the target, then stages it. The undeclared
    // require is named once per verb, not once per step.
    const dir = seedRequiringTarget({});
    const command = new TestCommand({ firebaseProjectPath: dir, argv: {}, options: {} });
    const lines = [];

    command.log = (message) => lines.push(String(message));
    command.logWarning = (message) => lines.push(String(message));

    try {
      const writes = captureWrites(t);
      await command.runEnsureTarget();
      await command.ensureStaged({ environment: 'testing' });
      writes.stop();
      const nudges = [...lines, ...[...writes.stdout, ...writes.stderr].join('').split('\n')].filter((line) => line.includes(DOOR));

      assert.strictEqual(nudges.length, 1, `the nudge prints once per verb: ${nudges.join(' | ')}`);
    } finally {
      jetpack.remove(dir);
    }
  });

  test('ensure-target-alone-aligns-a-target-behind-on-a-firebase-peer', async () => {
    // The way desktop and extension do it: the scaffold every verb runs
    // aligns the peers itself, so no caller has to remember a second step.
    const peers = frameworkPackage.peerDependencies;
    const dir = seedTarget();

    try {
      writeJson(path.join(dir, 'package.json'), {
        name: 'fixture-backend',
        version: '0.0.0',
        dependencies: { ...peers, 'firebase-admin': '1.0.0' },
      });

      const calls = (await run(dir)).peers;

      assert.strictEqual(calls.length, 1, 'ensureTarget aligns the peers itself, once');
      assert.strictEqual(calls[0].projectDir, dir, 'on the target it scaffolds');
      assert.deepStrictEqual(calls[0].package.peerDependencies, peers, 'with the backend\'s peer set');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('the-setup-checks-no-longer-carry-the-firebase-version-checks', async () => {
    // `using updated firebase-admin` and its firebase-functions twin were a
    // second peer mechanism; the verb's alignment is the one left.
    const dir = seedTarget();

    try {
      jetpack.write(path.join(dir, 'config', 'omega.json5'), JSON.stringify({
        brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
        targets: { backend: { type: 'backend' } },
      }));
      const roster = getTests({ main: { firebaseProjectPath: dir } }).map((test) => test.constructor.name);

      assert.ok(roster.length > 0, 'the roster is read');
      assert.strictEqual(roster.includes('FirebaseAdminTest'), false, 'no `using updated firebase-admin` check');
      assert.strictEqual(roster.includes('FirebaseFunctionsTest'), false, 'no `using updated firebase-functions` check');
    } finally {
      jetpack.remove(dir);
    }
  });
});
