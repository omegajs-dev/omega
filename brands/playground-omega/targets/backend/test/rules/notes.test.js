/**
 * Firestore rules for the notes feature (firestore.rules, compiled with the
 * framework half into dist/firestore.rules): a note is its owner's alone, and
 * the counter on the owner's user document (`users/{uid}.notes`) is
 * server-written only, while the rest of the user document stays the owner's.
 *
 * Seeded through the Admin SDK (rules bypassed), then exercised as the two
 * personas test/_init.js declares for it (`rules-owner`, `rules-other`). The
 * owner deletes each note again, so no note outlives the suite.
 *
 * Run (from this target): npx omega test test/rules/notes.test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

// The seeded note, and the one the owner creates
const NOTE = 'notes/rules-note';
const OWN_NOTE = 'notes/rules-own';

// The compiled artifact firebase.json points the emulator at
const COMPILED_RULES = path.join(__dirname, '..', '..', 'dist', 'firestore.rules');

describe('Firestore rules for notes and the user notes counter', () => {
  const step = steps();

  test('seed-a-note', step(async () => {
    const { accounts, firestore } = await emulator();
    const owner = accounts['rules-owner'].uid;

    await firestore.set(NOTE, { id: 'rules-note', owner, text: 'Rules' });
  }));

  test('the-owner-reads-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectSuccess(rules.asAccount('rules-owner').doc(NOTE).get());
  }));

  test('another-account-cannot-read-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectFailure(rules.asAccount('rules-other').doc(NOTE).get());
  }));

  test('a-signed-out-visitor-cannot-read-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectFailure(rules.asAnonymous().doc(NOTE).get());
  }));

  test('the-owner-creates-a-note-in-their-own-name', step(async () => {
    const { accounts, rules } = await emulator();
    const owner = accounts['rules-owner'].uid;

    await rules.expectSuccess(
      rules.asAccount('rules-owner').doc(OWN_NOTE).set({ id: 'rules-own', owner, text: 'Mine' }),
    );
  }));

  test('nobody-creates-a-note-in-another-accounts-name', step(async () => {
    const { accounts, rules } = await emulator();
    const victim = accounts['rules-owner'].uid;

    await rules.expectFailure(
      rules.asAccount('rules-other').doc('notes/rules-forged').set({ id: 'rules-forged', owner: victim, text: 'Forged' }),
    );
  }));

  test('the-owner-cannot-hand-the-note-to-another-account', step(async () => {
    const { accounts, rules } = await emulator();
    await rules.expectFailure(
      rules.asAccount('rules-owner').doc(NOTE).update({ owner: accounts['rules-other'].uid }),
    );
  }));

  test('another-account-cannot-delete-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectFailure(rules.asAccount('rules-other').doc(NOTE).delete());
  }));

  test('the-owner-deletes-both-notes', step(async () => {
    const { rules } = await emulator();
    await rules.expectSuccess(rules.asAccount('rules-owner').doc(NOTE).delete());
    await rules.expectSuccess(rules.asAccount('rules-owner').doc(OWN_NOTE).delete());
  }));

  test('the-owner-cannot-write-their-notes-counter', step(async () => {
    const { accounts, rules } = await emulator();
    const userPath = `users/${accounts['rules-owner'].uid}`;

    await rules.expectFailure(rules.asAccount('rules-owner').doc(userPath).update({ notes: { created: 999 } }));
  }));

  test('the-owner-still-writes-another-own-field', step(async () => {
    const { accounts, rules } = await emulator();
    const userPath = `users/${accounts['rules-owner'].uid}`;

    await rules.expectSuccess(rules.asAccount('rules-owner').doc(userPath).update({ 'personal.name.first': 'Noted' }));
  }));

  test('the-compiled-rules-hold-no-notes-stats-match', step(async () => {
    const compiled = fs.readFileSync(COMPILED_RULES, 'utf8');

    assert.strictEqual(/match\s+\/notes-stats\//.test(compiled), false, 'the sibling counter collection has a rule');
  }));
});
