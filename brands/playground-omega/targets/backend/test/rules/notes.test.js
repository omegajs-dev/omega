/**
 * Firestore rules for the notes feature (firestore.rules, compiled with the
 * framework half into dist/firestore.rules): a note is its owner's alone, and
 * the counter on the owner's user document (`users/{uid}.notes`) is
 * server-written only, while the rest of the user document stays the owner's.
 *
 * Seeded through the Admin SDK (rules bypassed), then exercised as the notes
 * personas test/_init.js declares.
 *
 * Run (from this target): npx omega test test/rules/notes.test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

const NOTE = 'notes/rules-note';

// The compiled artifact firebase.json points the emulator at
const COMPILED_RULES = path.join(__dirname, '..', '..', 'dist', 'firestore.rules');

describe('Firestore rules for notes and the user notes counter', () => {
  const step = steps();

  test('seed-a-note', step(async () => {
    const { accounts, firestore } = await emulator();
    const owner = accounts['notes-owner'].uid;

    await firestore.set(NOTE, { id: 'rules-note', owner, text: 'Rules' });
  }));

  test('the-owner-reads-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectSuccess(rules.asAccount('notes-owner').doc(NOTE).get());
  }));

  test('another-account-cannot-read-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectFailure(rules.asAccount('notes-other').doc(NOTE).get());
  }));

  test('a-signed-out-visitor-cannot-read-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectFailure(rules.asAnonymous().doc(NOTE).get());
  }));

  test('the-owner-creates-a-note-in-their-own-name', step(async () => {
    const { accounts, rules } = await emulator();
    const owner = accounts['notes-owner'].uid;

    await rules.expectSuccess(
      rules.asAccount('notes-owner').doc('notes/rules-own').set({ id: 'rules-own', owner, text: 'Mine' }),
    );
  }));

  test('nobody-creates-a-note-in-another-accounts-name', step(async () => {
    const { accounts, rules } = await emulator();
    const victim = accounts['notes-owner'].uid;

    await rules.expectFailure(
      rules.asAccount('notes-other').doc('notes/rules-forged').set({ id: 'rules-forged', owner: victim, text: 'Forged' }),
    );
  }));

  test('the-owner-cannot-hand-the-note-to-another-account', step(async () => {
    const { accounts, rules } = await emulator();
    await rules.expectFailure(
      rules.asAccount('notes-owner').doc(NOTE).update({ owner: accounts['notes-other'].uid }),
    );
  }));

  test('another-account-cannot-delete-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectFailure(rules.asAccount('notes-other').doc(NOTE).delete());
  }));

  test('the-owner-deletes-the-note', step(async () => {
    const { rules } = await emulator();
    await rules.expectSuccess(rules.asAccount('notes-owner').doc(NOTE).delete());
  }));

  test('the-owner-cannot-write-their-notes-counter', step(async () => {
    const { accounts, rules } = await emulator();
    const userPath = `users/${accounts['notes-owner'].uid}`;

    await rules.expectFailure(rules.asAccount('notes-owner').doc(userPath).update({ notes: { created: 999 } }));
  }));

  test('the-owner-still-writes-another-own-field', step(async () => {
    const { accounts, rules } = await emulator();
    const userPath = `users/${accounts['notes-owner'].uid}`;

    await rules.expectSuccess(rules.asAccount('notes-owner').doc(userPath).update({ 'personal.name.first': 'Noted' }));
  }));

  test('notes-stats-is-gone-from-the-compiled-rules', step(async () => {
    const compiled = fs.readFileSync(COMPILED_RULES, 'utf8');

    assert.strictEqual(/match\s+\/notes-stats\//.test(compiled), false, 'the sibling counter collection still has a rule');
  }));
});
