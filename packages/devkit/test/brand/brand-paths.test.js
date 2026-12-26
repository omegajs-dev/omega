/**
 * The guard of the one cascade: what a company and its brands can share is found
 * through @omega.js/config's `levelFile`, `levelDir` or `levelTree`. A path built
 * straight on a brand's or a company's root, or holding `.omega`, asks one level
 * alone, so each one in the packages' code is on the list below with the reason.
 * An answer is saved the same way: one manager file writes a config value and one a
 * key, so the level is picked in one place.
 * Out of its reach: a root under another name, a path built in two steps (a folder
 * opened on the root, then a file in it), and a path on a target's root.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { PACKAGES_DIR, productionFiles, parse, visit } = require('../lib/_production-source.js');

// The lookup itself, which joins each level's root
const LOOKUP = path.join(PACKAGES_DIR, 'config', 'src', 'levels.js');

const ROOTS = new Set(['brandRoot', 'companyRoot', 'companyDir']);

// Per reason, the paths it holds for: the file under packages/, then the path as `spell` writes it.
const ONE_LEVEL = {
  'a name or a folder handed to the lookup, or the config and `.env` chain reading every level itself': [
    'config/src/env.js {ENV_FILE}',
    'config/src/load.js config/{FILE_NAME}',
    'devkit/src/service-account.js {SECRETS_DIR}',
    'devkit/src/signing-tree.js .omega/certificates/apple',
    'manager/src/lib/google-auth.js .omega/auth',
  ],
  'a Firebase key, and the sign-in client saved beside it, open one project': [
    'devkit/src/service-account.js .omega/secrets',
    'manager/src/services/account/index.js {SERVICE_ACCOUNT_REL}',
    'manager/src/services/cloud/ensure/authentication.js {GOOGLE_OAUTH_REL}',
    'manager/src/services/cloud/ensure/service-account.js {SERVICE_ACCOUNT_REL}',
    'manager/src/services/migrations/index.js {SERVICE_ACCOUNT_REL}',
  ],
  'a brand is a repo of its own: its packages, targets, workflows, tests and agent settings': [
    'config/src/ports.js targets',
    'config/src/repo.js package.json',
    'devkit/src/brand-version.js package.json',
    'devkit/src/brand-version.js targets',
    'devkit/src/brand-version.js targets/{name}/package.json',
    'devkit/src/ci-workflows.js .github/workflows',
    'devkit/src/ci-workflows.js .github/workflows/{targetName}-{name}',
    'devkit/src/deploy-snapshot.js {split()}',
    'devkit/src/local.js targets',
    'manager/src/commands/test.js {BRAND_E2E_DIR}',
    'manager/src/commands/test.js {each}',
    'manager/src/commands/update.js package.json',
    'manager/src/lib/brand-state.js targets/{name}',
    'manager/src/lib/brand-state.js {relative}',
    'manager/src/lib/brand.js targets',
    'manager/src/lib/claude-settings.js {LOCAL_SETTINGS_FILE}',
    'manager/src/lib/claude-settings.js {SETTINGS_FILE}',
    'manager/src/lib/push-checks.js {SETTINGS_FILE}',
    'manager/src/lib/root-manifest.js package.json',
    'manager/src/services/repo/ensure/runners.js .github/workflows',
    'manager/src/services/workspace/ensure/env-rules.js {targetPath()}',
    'manager/src/services/workspace/ensure/scripts.js package.json',
    'manager/src/services/workspace/ensure/structure.js package.json',
  ],
  'a deploy writes what it read of the company beside the brand\'s config, for a machine that has no company': [
    'config/src/company.js {COMPANY_RESOLVED_FILE}',
    'devkit/src/deploy-snapshot.js {COMPANY_RESOLVED_DIR}',
    'devkit/src/deploy-snapshot.js {COMPANY_RESOLVED_FILE}',
    'devkit/src/deploy-snapshot.js {entry}',
  ],
  'a write to the one level it is for: an answer, new files, a post, the art drawn for a brand': [
    'manager/src/company-init.js {COMPANY_DIR}',
    'manager/src/company-init.js {relative}',
    'manager/src/devlog/lib/publish-website.js {relativePath}',
    'manager/src/lib/answer-home.js {file}',
    'manager/src/lib/company-scaffold.js .omega/certificates/apple/certificates',
    'manager/src/lib/company-scaffold.js .omega/certificates/apple/csr',
    'manager/src/lib/scaffold.js {path}',
    'manager/src/services/assets/ensure/logo-gen.js {source}',
    'manager/src/services/assets/index.js {BRANDMARK_SOURCE}',
  ],
  'a record, cache or lock of one folder\'s own runs': [
    'config/src/mint-bridge.js .omega/assets',
    'devkit/src/deploy-record.js .omega/state.json',
    'devkit/src/local.js .omega/dev-watch.lock',
    'devkit/src/local.js .omega/heal.lock',
    'devkit/src/local.js .omega/vendor-propagation.lock',
    'devkit/src/pack-local.js .omega/staged',
    'manager/src/commands/deploy.js logs/deploy.log',
    'manager/src/commands/dev.js logs/dev.log',
    'manager/src/commands/pipeline.js .omega/runs',
    'manager/src/commands/pipeline.js logs/pipeline.log',
    'manager/src/commands/snapshot.js logs/snapshot.log',
    'manager/src/commands/test.js logs/test.log',
    'manager/src/commands/update.js logs/update.log',
    'manager/src/devlog/index.js .omega/devlog/{slug}.md',
    'manager/src/lib/run-output.js .omega/runs/{runTimestamp}.json',
    'manager/src/lib/verb-fanout.js logs/{verb}.log',
    'manager/src/services/assets/index.js {MINT_ROOT}',
    'manager/src/services/edge/lib/read-cache.js .omega/cache/cloudflare/{operationName}.json',
    'manager/src/services/migrations/lib/migration-runner.js .omega/migrations/{collection}/{replace()}',
    'manager/src/services/update/lib/cache.js .omega/cache/update.json',
    'web/src/commands/build.js .omega/cache/firebase-auth',
    'web/src/commands/build.js .omega/cache/imagemin',
    'web/src/consumer.js .omega',
    'web/src/consumer.js .omega/asset-manifest.json',
    'web/src/sample-content.js .omega/sample-content',
    'web/src/static-assets.js .omega/cache/brand-image',
  ],
  'a message naming the place': [
    'devkit/src/deploy-snapshot.js {WORKFLOWS_DIR}',
    'devkit/src/deploy.js .github/workflows',
    'manager/src/services/cloud/ensure/service-account.js .omega/secrets/',
    'manager/src/services/edge/ensure/workers.js workers/{script}',
  ],
  'the folder\'s name, for git or a build\'s fingerprint to pass over': [
    'manager/src/lib/gitignore.js .omega/',
    'manager/src/services/update/lib/fingerprint.js .omega',
  ],
  'a dev session watches each level\'s own files': [
    'backend/src/cli/utils/stage-functions.js config',
    'backend/src/cli/utils/stage-functions.js {SECRETS_DIR}',
  ],
  'the machine\'s own folder, above every level': [
    'devkit/src/omega-home.js .omega',
  ],
};

// What the manager saves, the calls that put it in a file, and the one file that makes them
const WRITERS = {
  'a config value': { calls: ['writeConfigValues', 'writeConfigFileValues', 'applyConfigEdits'], home: 'manager/src/lib/config-write.js' },
  'a key': { calls: ['setEnvLines'], home: 'manager/src/lib/env-secret.js' },
};

// `omega migrate` renames a key in the file it already sits in: no answer, so no level to pick
const MIGRATE = 'manager/src/migrate/';

const nameOf = (node) => (node.type === 'MemberExpression' ? nameOf(node.property) : node.name || node.type);

/** A path's part as text: a string as it is, anything else its name in braces. */
function spell(node) {
  if (node.type === 'SpreadElement') return spell(node.argument);
  if (node.type === 'Literal') return String(node.value);
  if (node.type === 'TemplateLiteral') return spellFrom(node, 0);
  if (node.type === 'CallExpression') return `{${nameOf(node.callee)}()}`;
  return `{${nameOf(node)}}`;
}

/** A template from its text part <start> on. */
function spellFrom({ quasis, expressions }, start) {
  return quasis.slice(start)
    .map((quasi, index) => quasi.value.raw + (expressions[start + index] ? spell(expressions[start + index]) : ''))
    .join('');
}

const holdsOmega = (text) => text.split('/').includes('.omega');

/** A whole text as a path with `.omega` in it, or none: a sentence naming one has spaces. */
const omegaPath = (text) => (!/\s/.test(text) && holdsOmega(text) ? [text.replace(/^\//, '')] : []);

/** Whether a brand's or a company's root is named anywhere in an expression. */
function namesRoot(expression) {
  let found = false;
  visit(expression, (node) => {
    const ofObject = node.type === 'MemberExpression' && ['brand', 'company'].includes(nameOf(node.object)) && ['root', 'dir'].includes(nameOf(node));
    found = found || ofObject || (node.type === 'Identifier' && ROOTS.has(node.name));
  });
  return found;
}

/** The paths one join, resolve or template builds on a root, or with `.omega` in them, and a string that is one. */
function pathsOf(node) {
  if (node.type === 'Literal') return typeof node.value === 'string' ? omegaPath(node.value) : [];

  if (node.type === 'TemplateLiteral') {
    const onRoots = node.expressions
      .map((root, index) => ({ root, rest: spellFrom(node, index + 1) }))
      .filter(({ rest }) => rest.startsWith('/'))
      // In a message the path ends where the sentence goes on
      .map(({ root, rest }) => ({ root, built: rest.slice(1).split(/[\s:]/)[0] }))
      .filter(({ root, built }) => namesRoot(root) || holdsOmega(built))
      .map(({ built }) => built);
    return onRoots.length > 0 ? onRoots : omegaPath(spell(node));
  }

  if (node.type !== 'CallExpression' || !['join', 'resolve'].includes(nameOf(node.callee)) || node.arguments.length < 2) return [];
  const [root, ...rest] = node.arguments;
  if (!namesRoot(root) && !node.arguments.some((part) => holdsOmega(spell(part)))) return [];
  return [(root.type === 'Literal' ? node.arguments : rest).map(spell).join('/')];
}

/**
 * Every path one source builds on a brand's or a company's root, or with `.omega` in it.
 * @param {string} source
 * @returns {Array<{ line: number, path: string }>}
 */
function rootPaths(source) {
  const found = [];
  visit(parse(source), (node) => {
    // A string inside a join, resolve or template is a part of the path that one builds
    const isPart = (built) => found.some((outer) => outer.start <= node.start && node.end <= outer.end && outer.path.includes(built));
    const own = pathsOf(node).filter((built) => !isPart(built));
    found.push(...own.map((built) => ({ start: node.start, end: node.end, line: node.loc.start.line, path: built })));
  });
  return found.map(({ line, path: built }) => ({ line, path: built }));
}

/**
 * Each line where one source calls a function of one of these names.
 * @param {string} source
 * @param {string[]} names
 * @returns {number[]}
 */
function callLines(source, names) {
  const lines = [];
  visit(parse(source), (node) => {
    if (node.type === 'CallExpression' && names.includes(nameOf(node.callee))) lines.push(node.loc.start.line);
  });
  return lines;
}

describe('brand-paths', () => {
  test('every path built on a brand\'s or a company\'s root is on the list of what one level alone holds, and each on the list is still built', () => {
    const files = productionFiles().filter((file) => file !== LOOKUP);
    assert.ok(files.length > 0, 'the walk found no source file, so this case would prove nothing');

    const built = files.flatMap((file) => {
      const name = path.relative(PACKAGES_DIR, file);
      return rootPaths(fs.readFileSync(file, 'utf8')).map((one) => ({ entry: `${name} ${one.path}`, where: `${name}:${one.line} ${one.path}` }));
    });
    const listed = Object.values(ONE_LEVEL).flat();

    const offenders = built.filter(({ entry }) => !listed.includes(entry)).map(({ where }) => where);
    assert.deepStrictEqual(offenders, [], `ask levelFile, levelDir or levelTree for these, or list each with the reason one level alone holds it:\n${offenders.join('\n')}`);

    const gone = listed.filter((entry) => !built.some((one) => one.entry === entry));
    assert.deepStrictEqual(gone, [], `no file builds these any more, so take each off the list:\n${gone.join('\n')}`);
  });

  test('one manager file writes a config value and one writes a key, so no service picks the level of an answer', () => {
    const files = productionFiles()
      .map((file) => path.relative(PACKAGES_DIR, file))
      .filter((name) => name.startsWith('manager/src/') && !name.startsWith(MIGRATE));

    for (const [what, { calls, home }] of Object.entries(WRITERS)) {
      const made = files.flatMap((name) => callLines(fs.readFileSync(path.join(PACKAGES_DIR, name), 'utf8'), calls).map((line) => ({ name, line })));
      const others = made.filter(({ name }) => name !== home).map(({ name, line }) => `${name}:${line}`);
      assert.deepStrictEqual(others, [], `${home} alone writes ${what}: hand it the answer`);
      assert.ok(made.length > 0, `${home} writes ${what} no more, so this case proves nothing`);
    }
  });

  test('a file or a login read straight from a root is found with its line, and one the lookup is asked for is not', () => {
    const source = [
      'const tone = path.join(brandRoot, \'config\', \'tone.md\');',
      'const login = join(anyRoot, \'.omega\', \'auth\');',
      'const shared = levelFile(path.join(\'config\', \'tone.md\'), { brandRoot, companyRoot });',
      'const told = `looked in ${context.company.dir}/config/tone.md: none`;',
      'const key = \'.omega/secrets/service-account.json\';',
      'const tokens = jetpack.cwd(brandRoot).read(\'.omega/auth/google-tokens.json\');',
      'const run = brandRoot + \'/.omega/runs/last.json\';',
      'const hint = \'delete .omega/auth/google-tokens.json and rerun\';',
    ].join('\n');

    assert.deepStrictEqual(rootPaths(source), [
      { line: 1, path: 'config/tone.md' },
      { line: 2, path: '.omega/auth' },
      { line: 4, path: 'config/tone.md' },
      { line: 5, path: '.omega/secrets/service-account.json' },
      { line: 6, path: '.omega/auth/google-tokens.json' },
      { line: 7, path: '.omega/runs/last.json' },
    ]);
  });
});
