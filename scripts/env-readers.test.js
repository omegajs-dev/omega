/**
 * env-readers guard (docs/shared/config.md § The env schema). A key is sent only to a
 * target whose own code reads it: its scripts, or devkit's, name it, or the format table
 * does. A comment does not count, nor a suite or a workflow template. It cannot see a key
 * devkit names for one target alone, nor one that is named but never used.
 * And the schema is the one list: no other shipped code reads a secret with no row, or
 * types a list of keys, a permission or the name of a kept file. It cannot see a lone key
 * read through a variable, nor a permission that is an everyday word, such as `repo`.
 * Run: npm test -- scripts/env-readers.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles, escapeRegex } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { ENV_SCHEMA, FORMATS, WORKFLOW_OWNED_KEYS, envSchemaEntry, workflowSecretKeys } = require('@omega.js/config');
const { CREDENTIAL_SHAPE } = require('@omega.js/devkit/test/credential-scrub');
const { PACKAGES_DIR, productionFiles, parse, visit } = require('../packages/devkit/test/lib/_production-source.js');
const { commentsIn } = require('./code-comments.js');

const ROOT = path.join(__dirname, '..');
const SCRIPT = /\.[cm]?js$/;
const SUITE = /\/(?:test|scripts)\//;

// Read by a program of someone else's that the target runs, so no script of ours names it
const READ_BY_PROGRAM = {
  CSC_INSTALLER_KEY_PASSWORD: 'electron-builder, at the .pkg installer a brand adds',
};

// A family whose names one function of config makes, so no script types them: the target whose own code
// calls it reads the keys. Devkit's call does not count, which looks for the names at GitHub alone
const NAMED_BY = { CONNECTIONS_: 'connectionEnvKeys' };

/** The files git lists under <pathspecs> that are on disk, each with its text. */
function readFiles(pathspecs) {
  return trackedFiles(ROOT, pathspecs)
    .filter((file) => fs.existsSync(path.join(ROOT, file)))
    .map((file) => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }));
}

/** A file's text with every comment blanked. */
function codeOf({ file, text }) {
  return commentsIn(file, text).reduce((code, { start, end }) => code.slice(0, start) + ' '.repeat(end - start) + code.slice(end), text);
}

/** The name a target reads <entry> under; a family's is the fixed start of its pattern. */
function nameOf({ name, deliverAs, match }) {
  return deliverAs || name || /[A-Z][A-Z0-9_]*/.exec(match.source)[0];
}

/** The keys the format table names for <target>'s shipping formats. */
function formatKeys(target) {
  return Object.values(FORMATS[target] || {}).flatMap((formats) => Object.values(formats)).flatMap((format) => format.requires);
}

/** Each `KEY: target` that <schema> sends to a target where nothing reads the key. */
function unread(schema) {
  const targets = [...new Set(schema.flatMap((entry) => Object.keys(entry.delivery || {})))];

  return targets.flatMap((target) => {
    const scripts = readFiles([`packages/${target}`, 'packages/devkit']).filter(({ file }) => SCRIPT.test(file) && !SUITE.test(file));
    const own = scripts.filter(({ file }) => file.startsWith(`packages/${target}/`));
    const shipped = formatKeys(target);
    const says = (among, word, code) => among.some((script) => script.text.includes(word) && code.test(codeOf(script)));
    const named = (name) => name in READ_BY_PROGRAM
      || shipped.includes(name)
      || says(scripts, name, new RegExp(`\\b${name}\\b`))
      || (name in NAMED_BY && says(own, NAMED_BY[name], new RegExp(`\\b${NAMED_BY[name]}\\(`)));

    return schema
      .filter((entry) => entry.delivery?.[target] && !named(nameOf(entry)))
      .map((entry) => `${entry.name || entry.match}: ${target}`);
  });
}

/** Each target's workflow template: the secrets it names, and those <schema> sends there. */
function templates(schema) {
  return readFiles([':(glob)packages/*/**/.github/workflows/*.yml'])
    .map((template) => ({ ...template, target: template.file.split('/')[1] }))
    .filter(({ target }) => schema.some((entry) => entry.delivery?.[target]))
    .map((template) => ({
      target: template.target,
      named: [...new Set([...codeOf(template).matchAll(/\bsecrets\.(\w+)/g)].map(([, key]) => key))],
      sent: workflowSecretKeys(template.target, { schema }),
    }));
}

/** Each `KEY: target` a template names that <schema> does not send to that target. */
const strays = (schema) => templates(schema).flatMap(({ target, named, sent }) => named.filter((key) => !sent.includes(key)).map((key) => `${key}: ${target}`));

// ─── The schema is the one list ──────────────────────────────────────────────

// Read by name with no row, each with its reason
const NO_ROW = {
  GITHUB_TOKEN: 'the second name `gh` itself takes a token under',
  GOOGLE_APPLICATION_CREDENTIALS: 'Google\'s own, read by its library',
  NODE_TLS_REJECT_UNAUTHORIZED: 'a switch of Node, no secret',
  OMEGA_SKIP_FIREBASE_AUTH: 'a switch, no secret',
};

// A service account's key has no permission of its own: each call asks for the one it needs
const ASKS_ITS_OWN_SCOPE = ['manager/src/lib/firestore-rest.js', 'manager/src/lib/auth-admin.js'];

// Says a permission's words for something else, each with its reason
const NO_PERMISSION = {
  'manager/src/services/edge/ensure/cache-rules.js': 'Cloudflare calls the list of rules itself Cache Rules',
};

const KEY_NAME = /^[A-Z][A-Z0-9_]+$/;
const GOOGLE_SCOPE = /googleapis\.com\/auth\/\w/;

// The words no text says but for the permission: the service's own with a sign in it, and the
// middle of a Cloudflare name. A single plain word is no such one, and a Google scope has its rule
const PERMISSION_WORDS = ENV_SCHEMA
  .flatMap(({ permissions = [] }) => permissions)
  .flatMap(({ name, ids = [name] }) => [...ids.filter((id) => /[:._]/.test(id)), name.split(' > ')[1]])
  .filter((word) => word && /[:._ ]/.test(word) && !GOOGLE_SCOPE.test(word));
const PERMISSION = new RegExp(`(?<!\\w)(?:${PERMISSION_WORDS.map(escapeRegex).join('|')})(?!\\w)`);

// The names of the kept files; one with a blank in it is no fixed text
const KEPT_FILES = new Set(ENV_SCHEMA
  .flatMap(({ heldAt = {} }) => [heldAt.target, heldAt.brand, heldAt.company])
  .filter(Boolean)
  .map((file) => path.posix.basename(file))
  .filter((name) => !name.includes('{')));

/** The key <node> reads off an env object by its name, or null. */
function keyRead({ type, object, property, computed }) {
  if (type !== 'MemberExpression' || !/env$/i.test(object.property?.name || object.name || '')) return null;
  const key = computed ? property.value : property.name;
  return KEY_NAME.test(key) ? key : null;
}

/** The names shaped like a key an array holds, as texts or inside its objects. */
function namesListed({ elements }) {
  const texts = [];
  for (const element of elements.filter(Boolean)) {
    if (element.type === 'Literal') texts.push(element.value);
    if (element.type === 'ObjectExpression') visit(element, ({ type, value }) => { if (type === 'Literal') texts.push(value); });
  }
  return [...new Set(texts.filter((text) => KEY_NAME.test(text)))];
}

/** Every node of the `permissions` of <program>'s rows, a list a row names by its constant included. */
function permissionsOfRows(program) {
  const nodes = new Set();
  const lists = new Set();
  const keep = (node) => visit(node, (inner) => {
    nodes.add(inner);
    if (inner.type === 'Identifier') lists.add(inner.name);
  });

  visit(program, ({ type, properties }) => {
    if (type !== 'ObjectExpression') return;
    const named = (name) => properties.find(({ key }) => key && (key.name ?? key.value) === name);
    // An owner is what tells a row from any other object with permissions
    if (named('owner') && named('permissions')) keep(named('permissions').value);
  });
  visit(program, ({ type, id, init }) => { if (type === 'VariableDeclarator' && init && lists.has(id.name)) keep(init); });
  return nodes;
}

/** What one source types that a row of the schema says, or should, as `{ line, rule, what }`. */
function typedElsewhere(source) {
  const found = [];
  const program = parse(source);
  const ofRows = permissionsOfRows(program);
  visit(program, (node) => {
    const say = (rule, what) => found.push({ line: node.loc.start.line, rule, what });

    const listed = node.type === 'ArrayExpression' ? namesListed(node) : [];
    const keys = listed.filter((name) => envSchemaEntry(name));
    if (keys.length > 1) say('a list of keys', keys.join(', '));

    // A name listed beside a key is read as one, through a variable
    const read = keys.length > 0 ? listed : [keyRead(node)].filter(Boolean);
    for (const key of read) {
      if (CREDENTIAL_SHAPE.test(key) && !envSchemaEntry(key) && !(key in NO_ROW)) say('a key with no row', key);
    }

    const text = node.type === 'TemplateElement' ? node.value.cooked : node.type === 'Literal' && node.value;
    if (typeof text !== 'string') return;
    if (GOOGLE_SCOPE.test(text)) say('a Google scope', text);
    const [permission] = ofRows.has(node) ? [] : PERMISSION.exec(text) || [];
    if (permission) say('a permission', permission);
    // A message naming the file has spaces, and a path has none
    if (!/\s/.test(text) && KEPT_FILES.has(path.posix.basename(text))) say('the name of a kept file', path.posix.basename(text));
  });
  return found;
}

describe('env-readers', () => {
  // The schema is handed in, so the case holds whatever the real one says
  test('a key sent where nothing reads it is named, one only a comment names included', () => {
    assert.deepStrictEqual(unread([
      { name: 'CLOUDFLARE_TOKEN', delivery: { web: 'ci', backend: 'env' } },
      { name: 'HCAPTCHA_SECRET', delivery: { backend: 'env' } },
      { name: 'GOOGLE_ANALYTICS_SECRET_WEB', deliverAs: 'GOOGLE_ANALYTICS_SECRET', delivery: { web: 'ci' } },
      { name: 'GOOGLE_ANALYTICS_SECRET_DESKTOP', deliverAs: 'GOOGLE_ANALYTICS_SECRET', delivery: { desktop: 'bake' } },
      { name: 'SNAPCRAFT_STORE_CREDENTIALS', delivery: { desktop: 'ci' } },
      { name: 'OMEGA_LICENSE_KEY', delivery: { extension: 'ci' } },
      { match: /^CONNECTIONS_[A-Z0-9_]+_CLIENT_(ID|SECRET)$/, delivery: { backend: 'env', desktop: 'ci' } },
    ]), ['GOOGLE_ANALYTICS_SECRET_WEB: web', 'CLOUDFLARE_TOKEN: backend', 'HCAPTCHA_SECRET: backend', '/^CONNECTIONS_[A-Z0-9_]+_CLIENT_(ID|SECRET)$/: desktop']);
  });

  test('every key the schema sends to a target is read there', () => {
    const offenders = unread(ENV_SCHEMA);

    assert.deepStrictEqual(offenders, [], `nothing in the target's own code, nor in devkit, names these keys: take the target out of the key's \`targets\` and \`delivery\`, or the entry out of the schema:\n  ${offenders.join('\n  ')}`);
  });

  test('a secret a workflow template names that the schema does not send to its target is named', () => {
    const noToken = ENV_SCHEMA.filter((entry) => entry.name !== 'GH_TOKEN');

    assert.deepStrictEqual(strays(noToken).sort(), ['GH_TOKEN: backend', 'GH_TOKEN: desktop', 'GH_TOKEN: extension', 'GH_TOKEN: web']);
  });

  test('every secret a workflow template names is one the schema sends to that target', () => {
    const offenders = strays(ENV_SCHEMA);

    assert.deepStrictEqual(offenders, [], `the template hands its runner a key the schema does not send there:\n  ${offenders.join('\n  ')}`);
  });

  // The generated block never restates these, so a template that leaves one out starves its run
  test('every key the generated block leaves to the template is one the template hands to its run', () => {
    const missing = templates(ENV_SCHEMA).flatMap(({ target, named, sent }) => WORKFLOW_OWNED_KEYS
      .filter((key) => sent.includes(key) && !named.includes(key))
      .map((key) => `${key}: ${target}`));

    assert.deepStrictEqual(missing, []);
  });

  test('a key with no row, a list of keys, a Google scope and the name of a kept file are each named with their line; one key read where it is used and a comment are not', () => {
    const source = [
      'const sync = env.ACME_SYNC_API_KEY || process.env[\'ACME_SYNC_TOKEN\'];',
      'const signing = [\'CSC_LINK\', \'APPLE_API_KEY\'];',
      'const asked = [{ key: \'GH_TOKEN\' }, { key: \'SIGNTOOL_PATH\' }, { key: \'ACME_SYNC_PASSWORD\' }];',
      'const scope = \'https://www.googleapis.com/auth/firebase\';',
      'const held = `${dir}/csr/private.key`;',
      'const purge = options.env.CLOUDFLARE_TOKEN || env.GITHUB_TOKEN;',
      '// env.ACME_SYNC_API_KEY, [\'CSC_LINK\', \'APPLE_API_KEY\'] and private.key',
    ].join('\n');

    assert.deepStrictEqual(typedElsewhere(source), [
      { line: 1, rule: 'a key with no row', what: 'ACME_SYNC_API_KEY' },
      { line: 1, rule: 'a key with no row', what: 'ACME_SYNC_TOKEN' },
      { line: 2, rule: 'a list of keys', what: 'CSC_LINK, APPLE_API_KEY' },
      { line: 3, rule: 'a list of keys', what: 'GH_TOKEN, SIGNTOOL_PATH' },
      { line: 3, rule: 'a key with no row', what: 'ACME_SYNC_PASSWORD' },
      { line: 4, rule: 'a Google scope', what: 'https://www.googleapis.com/auth/firebase' },
      { line: 5, rule: 'the name of a kept file', what: 'private.key' },
    ]);
  });

  test('a permission typed in a text is named with its line; a comment, an everyday word and a row\'s own permissions are not', () => {
    const source = [
      'const groups = \'the token needs admin:org\';',
      'const reason = `${key} lacks Account Settings, so it stops`;',
      'const asked = { permissions: [\'mail.send\'] };',
      'const everyday = [\'repo\', \'workflow\', \'firebase\'];',
      '// admin:org and Account Settings',
      'const ORG = [{ name: \'org:read\', for: \'find the teams\' }];',
      'const row = { name: \'SENTRY_AUTH_TOKEN\', owner: \'monitoring\', permissions: ORG };',
      'const other = { name: \'GH_TOKEN\', owner: \'repo\', permissions: [{ name: \'admin:org\' }], description: \'With read:org.\' };',
    ].join('\n');

    assert.deepStrictEqual(typedElsewhere(source), [
      { line: 1, rule: 'a permission', what: 'admin:org' },
      { line: 2, rule: 'a permission', what: 'Account Settings' },
      { line: 3, rule: 'a permission', what: 'mail.send' },
      { line: 8, rule: 'a permission', what: 'read:org' },
    ]);
  });

  /** What the shipped files that `reads` picks type of a row, each as `<file>:<line> <rule>: <what>`, that `counts` does not let by. */
  function offendersIn(reads, counts) {
    const files = productionFiles().map((file) => path.relative(PACKAGES_DIR, file)).filter(reads);
    assert.ok(files.length > 0, 'the walk found no source file, so this case would prove nothing');

    return files.flatMap((name) => typedElsewhere(fs.readFileSync(path.join(PACKAGES_DIR, name), 'utf8'))
      .filter(({ rule }) => counts(rule, name))
      .map(({ line, rule, what }) => `${name}:${line} ${rule}: ${what}`));
  }

  test('no shipped code outside the schema types a key with no row, a list of keys, a Google scope or the name of a kept file', () => {
    const offenders = offendersIn(
      (name) => !name.startsWith('config/'),
      (rule, name) => rule !== 'a permission' && (rule !== 'a Google scope' || !ASKS_ITS_OWN_SCOPE.includes(name)),
    );

    assert.deepStrictEqual(offenders, [], `give the key a row in the env schema, and read the list, the scope or the path from there:\n  ${offenders.join('\n  ')}`);
  });

  test('no shipped code but the rows types a permission of a key or a sign-in, the rest of the schema included', () => {
    const offenders = offendersIn((name) => !(name in NO_PERMISSION), (rule) => rule === 'a permission');

    assert.deepStrictEqual(offenders, [], `read the name off the row, with \`permissionNames\` or the line of a refusal:\n  ${offenders.join('\n  ')}`);
  });
});
