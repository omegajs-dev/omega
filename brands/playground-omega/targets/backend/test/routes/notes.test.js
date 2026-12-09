/**
 * The notes routes end to end over the real HTTP surface: GET, POST and DELETE
 * /notes, served by the target's own `notes` function through its hosting
 * rewrite (src/routes/notes/), their schemas (src/schemas/notes/), and the
 * welcome note the on-create auth hook (src/hooks/auth/on-create.js) seeds.
 *
 * The suite writes notes, so it runs as the two personas test/_init.js declares
 * for it (`notes-owner`, `notes-other`) and never as a shared one.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps, SPAWN_DEADLINE } = require('@omega.js/backend/test');

const ROUTE = 'notes';
const WELCOME_TEXT = 'Welcome to the playground';

// How long the auth trigger gets to seed the welcome note.
const TRIGGER_MS = 20000;

describe('Notes routes: create, list, delete, and their gates', () => {
  const step = steps();
  // The note the create step makes, which the later steps read.
  let noteId = null;
  // The UNIX second the welcome note was stamped in.
  let welcomeSecond = null;

  test('signed-out-caller-is-refused', step(async () => {
    const { http } = await emulator();

    assertError(await http.as('none').get(ROUTE), 401, 'listing needs a signed-in caller');
    assertError(await http.as('none').post(ROUTE, { text: 'Anonymous' }), 401, 'so does creating');
    assertError(await http.as('none').delete(ROUTE, { id: 'any' }), 401, 'and deleting');
  }));

  test('the-auth-hook-seeded-a-welcome-note', step(async (t) => {
    const { http } = await emulator();

    // The on-create hook runs in the auth trigger, after the persona was
    // created, so its write lands on its own schedule
    const welcome = await t.waitFor(async () => {
      const response = await http.as('notes-owner').get(ROUTE);
      const found = response.data?.notes?.find((note) => note.text === WELCOME_TEXT);
      assert.ok(found, 'the new account starts with the welcome note');
      return found;
    }, { timeout: TRIGGER_MS, interval: 500 });

    welcomeSecond = welcome.metadata.created.timestampUNIX;
  }));

  test('create-stores-the-note-under-the-caller', step(async (t) => {
    const { http, firestore, accounts } = await emulator();

    // The list orders by metadata.created.timestampUNIX, which has one-second
    // resolution: a note in the welcome note's second ties, and the tie breaks
    // by id. Creating once the clock is past that second makes this note newest.
    await t.waitFor(() => assert.ok(Math.floor(Date.now() / 1000) > welcomeSecond, `the clock is past the welcome note's second ${welcomeSecond}`), { timeout: SPAWN_DEADLINE });

    const response = await http.as('notes-owner').post(ROUTE, { text: '  First note  ', id: 'caller-picked-id' });

    assertSuccess(response, 'a signed-in caller creates a note');

    const note = response.data.note;

    assert.notStrictEqual(note.id, 'caller-picked-id', 'the schema mints the id, the caller cannot set it');
    assert.strictEqual(note.text, 'First note', 'the text is trimmed');

    const stored = await firestore.get(`notes/${note.id}`);

    assert.strictEqual(stored.owner, accounts['notes-owner'].uid, 'the note belongs to the caller');
    assert.strictEqual(stored.text, 'First note', 'as sent');
    assert.ok(stored.metadata.created.timestampUNIX > 0, 'stamped under metadata.created');

    noteId = note.id;
  }));

  test('list-returns-the-callers-notes-newest-first', step(async () => {
    const { http } = await emulator();
    const response = await http.as('notes-owner').get(ROUTE);

    assertSuccess(response, 'the owner lists their notes');
    assert.strictEqual(response.data.notes[0].id, noteId, 'the newest note leads');

    const other = await http.as('notes-other').get(ROUTE);

    assertSuccess(other, 'another account lists its own');
    assert.ok(!other.data.notes.some((note) => note.id === noteId), 'and never sees this one');
  }));

  test('list-honours-the-limit', step(async () => {
    const { http } = await emulator();
    const response = await http.as('notes-owner').get(ROUTE, { limit: 1 });

    assertSuccess(response, 'a limit is accepted');
    assert.strictEqual(response.data.notes.length, 1, 'and caps the page');
  }));

  test('empty-text-is-refused-by-the-schema', step(async () => {
    const { http } = await emulator();

    assertError(await http.as('notes-owner').post(ROUTE, { text: '' }), 400, 'an empty note is refused');
    assertError(await http.as('notes-owner').post(ROUTE, { text: '   ' }), 400, 'and so is a blank one');
    assertError(await http.as('notes-owner').delete(ROUTE, {}), 400, 'a delete names its note');
  }));

  test('another-account-cannot-delete-the-note', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('notes-other').delete(ROUTE, { id: noteId });

    assertError(response, 403, 'only the owner deletes a note');
    const stillThere = await firestore.exists(`notes/${noteId}`);
    assert.ok(stillThere, 'and the note is still there');
  }));

  test('the-owner-deletes-the-note', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('notes-owner').delete(ROUTE, { id: noteId });

    assertSuccess(response, 'the owner deletes their note');
    assert.strictEqual(await firestore.exists(`notes/${noteId}`), false, 'and it is gone');
    assertError(await http.as('notes-owner').delete(ROUTE, { id: noteId }), 404, 'a second delete finds nothing');
  }));
});
