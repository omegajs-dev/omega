/**
 * Rules-posture guard: every rule this brand opens is a rule someone reviewed.
 * `firestore.rules` is YOUR half of the compiled model, so adding a match block
 * is a DELIBERATE act: list the path below with why it is open, or the suite goes
 * red. Reads the rules FILES; a file this target does not carry skips its case.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const omega = require('@omega.js/backend');

// The framework's own copy: a target declares no json5 of its own
const JSON5 = omega.require('json5');

const APP_DIR = path.join(__dirname, '..', '..');

// ── Yours to fill in ────────────────────────────────────────────────────────
// Every path YOUR firestore.rules opens and every Storage path you expose, each with
// why: '/posts/{id}',   // public blog posts: read-only to clients, admin writes
// Empty is the scaffold's posture: the framework half and the default lock hold.
const AUTHORED_FIRESTORE_PATHS = [
  '/notes/{id}',          // a user's own notes: owner-only read, write and delete
  '/users/{userId}',      // tightens the framework's user rule: the notes counter is server-written only
];
const EXPOSED_STORAGE_PATHS = [];
// ────────────────────────────────────────────────────────────────────────────

// A custom-server backend carries no Firebase rules files: null, and the case skips
function read(file) {
  const full = path.join(APP_DIR, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}

// Comments carry no posture: they are stripped before any rule text is read, so
// a commented-out example never counts and a note inside a rule changes nothing.
function liveRules(contents) {
  return contents
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');
}

function rulePaths(contents) {
  return [...liveRules(contents).matchAll(/match\s+(\/\S+)/g)].map((match) => match[1]);
}

describe('Rules posture: every open path is a declared one', () => {
  test('firestore-rules-open-exactly-the-declared-paths', (t) => {
    const rules = read('firestore.rules');
    if (rules === null) return t.skip('no firestore.rules in this target');

    const authored = rulePaths(rules)
      // The scope opener every rules file carries, not a rule.
      .filter((rulePath) => !rulePath.startsWith('/databases/'));

    assert.deepStrictEqual(authored, AUTHORED_FIRESTORE_PATHS, 'firestore.rules opens a path this suite does not declare: add it to AUTHORED_FIRESTORE_PATHS with the reason, or take the rule out');
  });

  test('storage-rules-deny-every-path-not-exposed', (t) => {
    const storage = read('storage.rules');
    if (storage === null) return t.skip('no storage.rules in this target');

    assert.match(liveRules(storage), /match \/\{allPaths=\*\*\} \{\s*allow read, write: if false;/, 'the storage deny-all default is gone: every path without its own rule is now open');

    const exposed = rulePaths(storage)
      .filter((rulePath) => !rulePath.startsWith('/b/') && rulePath !== '/{allPaths=**}');

    assert.deepStrictEqual(exposed, EXPOSED_STORAGE_PATHS, 'storage.rules exposes a path this suite does not declare: add it to EXPOSED_STORAGE_PATHS with the reason, or take the rule out');
  });

  test('firebase-json-reads-the-compiled-firestore-rules', (t) => {
    const text = read('firebase.json');
    if (text === null) return t.skip('no firebase.json in this target');
    // Comments are fine in it, as they are for the Firebase CLI and every omega verb
    const firebase = JSON5.parse(text);

    // `firestore.rules` here is source: on its own it carries none of the
    // framework's gating. Pointed at directly, a deploy would ship whatever this
    // file alone says, which for a fresh brand is nothing at all.
    assert.strictEqual(firebase.firestore.rules, 'dist/firestore.rules', 'firestore rules no longer read the compiled artifact: the framework half is not being deployed');
    assert.strictEqual(firebase.database.rules, 'database.rules.json', 'the Realtime Database rules file moved');
    assert.strictEqual(firebase.storage.rules, 'storage.rules', 'the Storage rules file moved');
  });
});
