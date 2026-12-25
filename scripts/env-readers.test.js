/**
 * env-readers guard: a key is sent only to a target whose own code reads it, so
 * no token sits where nothing uses it (docs/shared/config.md § The env schema).
 * A key counts as read once the scripts of that target, or devkit's, which every
 * target shares, name it, or the format table does for a key of a shipping format.
 * A comment does not count, nor does a suite or a workflow template.
 * What it cannot see: a key devkit names for one target alone, and one that is
 * named but never used.
 * Run: npm test -- scripts/env-readers.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { ENV_SCHEMA, FORMATS, WORKFLOW_OWNED_KEYS, workflowSecretKeys } = require('@omega.js/config');
const { commentsIn } = require('./code-comments.js');

const ROOT = path.join(__dirname, '..');
const SCRIPT = /\.[cm]?js$/;
const SUITE = /\/(?:test|scripts)\//;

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
    const shipped = formatKeys(target);
    const named = (name) => shipped.includes(name)
      || scripts.some((script) => script.text.includes(name) && new RegExp(`\\b${name}\\b`).test(codeOf(script)));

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
      { match: /^CONNECTIONS_[A-Z0-9_]+_CLIENT_(ID|SECRET)$/, delivery: { backend: 'env' } },
    ]), ['GOOGLE_ANALYTICS_SECRET_WEB: web', 'CLOUDFLARE_TOKEN: backend', 'HCAPTCHA_SECRET: backend']);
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
});
