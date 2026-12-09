/**
 * The count_notes MCP handler tool (src/mcp.js) end to end: `tools/call
 * count_notes` on /omega/mcp, with a persona's `privateKey` as its Bearer,
 * answers THAT caller's `notes.created` off their own user document, 0 when
 * they have none, and a note POSTed over the real HTTP surface moves the owner's
 * answer alone (the counter src/events/notes/on-create.js keeps).
 *
 * The suite writes notes, so it runs as the two personas test/_init.js declares
 * for the notes suites (`notes-owner`, `notes-other`) and never as a shared one.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

// How long the notesOnCreate trigger gets to count a note.
const TRIGGER_MS = 20000;

// The streamable HTTP transport answers as SSE: the last `data:` line is the reply
function parseSSE(text) {
  const data = text.split('\n').filter((line) => line.startsWith('data: ')).pop();

  return JSON.parse(data ? data.slice(6) : text);
}

// count_notes as one persona: the JSON-RPC tools/call on this run's /omega/mcp
async function countNotes(config, account) {
  const response = await fetch(`${config.apiUrl}/omega/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Authorization': `Bearer ${account.privateKey}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'count_notes', arguments: {} },
    }),
  });

  const result = parseSSE(await response.text()).result;

  // An error result is text, not a count: say what it was instead of a parse error
  if (!result || result.isError) {
    throw new Error(`count_notes failed: ${JSON.stringify(result)}`);
  }

  return JSON.parse(result.content[0].text).count;
}

// The auth hook seeds each persona's welcome note on its own schedule; waiting
// for it to be counted keeps a later trigger from moving a value a case set
function welcomeCounted(t, firestore, account) {
  return t.waitFor(async () => {
    const user = await firestore.get(`users/${account.uid}`);
    assert.ok(user?.notes?.created >= 1, `${account.uid}'s welcome note is counted`);
  }, { timeout: TRIGGER_MS, interval: 500 });
}

describe('MCP: count_notes answers the calling user\'s own note count', () => {
  const step = steps();

  test('answers-the-callers-own-counter', step(async (t) => {
    const { accounts, config, firestore } = await emulator();
    const owner = accounts['notes-owner'];

    assert.ok(owner.privateKey, 'the persona carries an API key');

    await welcomeCounted(t, firestore, owner);
    await firestore.set(`users/${owner.uid}`, { notes: { created: 7 } }, { merge: true });

    assert.strictEqual(await countNotes(config, owner), 7, 'the count is the caller\'s notes.created');
  }));

  test('answers-zero-for-a-user-with-none', step(async (t) => {
    const { accounts, config, firestore, admin } = await emulator();
    const other = accounts['notes-other'];

    assert.ok(other.privateKey, 'the persona carries an API key');

    await welcomeCounted(t, firestore, other);
    await firestore.set(`users/${other.uid}`, { notes: admin.firestore.FieldValue.delete() }, { merge: true });

    assert.strictEqual(await countNotes(config, other), 0, 'no notes counter reads as zero');
  }));

  test('a-new-note-counts-for-its-owner-only', step(async (t) => {
    const { http, accounts, config } = await emulator();
    const owner = accounts['notes-owner'];
    const other = accounts['notes-other'];

    assertSuccess(await http.as('notes-owner').post('notes', { text: 'Counted over MCP' }), 'the owner creates a note');

    // The counter is bumped by the notesOnCreate trigger, after the write
    await t.waitFor(async () => {
      assert.strictEqual(await countNotes(config, owner), 8, 'the owner counts the new note on top of the 7');
    }, { timeout: TRIGGER_MS, interval: 500 });

    assert.strictEqual(await countNotes(config, other), 0, 'the other persona\'s count is unchanged');
  }));
});
