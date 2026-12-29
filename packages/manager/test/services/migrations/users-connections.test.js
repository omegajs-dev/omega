/**
 * The users migration's connections on real Firestore and Auth emulators: the old
 * `oauth2` map moves to `connections`, each record gains its kind and the identity
 * id the connections route matches on, and a provider's one record moves under
 * that id. The suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, before, after, captureConsole, needs } = require('@omega.js/devkit/test');
const { stamp } = require('@omega.js/account/stamp');

const { startProjects } = require('../../lib/emulator-projects.js');
const { brandConfig, runService, projectWith, convergedUser, noticesOf } = require('../../lib/migrations-fixtures.js');

const USER = 'users/uid-1';

const GOOGLE_RECORD = () => ({ type: 'oauth2', token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', sub: 'google-sub-1', email: 'g@example.com' } });
const KICK_RECORD = () => ({ type: 'oauth2', token: { refresh_token: 'r-2' }, identity: { user_id: 8675309, name: 'ianwieds' } });

/** A converged user holding `connections`, or the older `oauth2` map, or both. */
function userWith({ connections, oauth2 }) {
  const data = convergedUser();
  delete data.connections;
  return { ...data, ...(connections && { connections }), ...(oauth2 && { oauth2 }) };
}

describe('migrations-users-connections', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('connections'); });
  after(() => google?.stop());

  /** Run the migration on a project, and read the user it leaves. */
  async function migrate(project, { execute = true } = {}) {
    const result = await runService(brandConfig(), { project, options: { migration: 'users', execute } });
    return { result, left: await project.read(USER) };
  }

  const projectFor = (data) => projectWith(google, { [USER]: data }, ['uid-1']);

  // ─── oauth2 → connections ────────────────────────────────────────────────────
  test('users: oauth2 moves to connections, each record stamped with its kind', async () => {
    const project = await projectFor(userWith({
      oauth2: {
        google: { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', email: 'g@example.com' } },
        discord: { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' } },
      },
    }));

    const { result, left } = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER]);
    assert.deepStrictEqual(left, userWith({
      connections: {
        google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', email: 'g@example.com' }, type: 'oauth2' } },
        discord: { 'discord-1': { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' }, type: 'oauth2' } },
      },
    }));
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: a used sign-in code goes, and the service holds its account alone', async () => {
    const { result, left } = await migrate(await projectFor(userWith({
      oauth2: { google: { code: 'used-sign-in-code', token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', email: 'g@example.com' } } },
    })));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left.connections, {
      google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', email: 'g@example.com' }, type: 'oauth2' } },
    });
  });

  // The route matches a connection on its `identity.id`, and a legacy record has
  // whatever its provider answered: Google's `sub`, Kick's numeric `user_id`. The
  // id is filled in beside them and nothing is deleted
  const UNKEYED = {
    google: { token: { refresh_token: 'r-1' }, identity: { sub: 'google-sub-1', email: 'g@example.com' } },
    kick: { token: { refresh_token: 'r-2' }, identity: { user_id: 8675309, name: 'ianwieds' } },
    twitch: { token: { refresh_token: 'r-3' }, identity: { id: 'twitch-1', login: 'ianwieds' } },
  };
  const KEYED = {
    google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { sub: 'google-sub-1', email: 'g@example.com', id: 'google-sub-1' }, type: 'oauth2' } },
    kick: { 8675309: { token: { refresh_token: 'r-2' }, identity: { user_id: 8675309, name: 'ianwieds', id: '8675309' }, type: 'oauth2' } },
    twitch: { 'twitch-1': { token: { refresh_token: 'r-3' }, identity: { id: 'twitch-1', login: 'ianwieds' }, type: 'oauth2' } },
  };

  test('users: a moved record gets the identity.id the connections route matches on', async () => {
    const { result, left } = await migrate(await projectFor(userWith({ oauth2: UNKEYED })));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left, userWith({ connections: KEYED }));
  });

  test('users: a document already at connections still gains the identity.id it lacks', async () => {
    // It has no `oauth2` left to trigger a move: the backfill runs over the existing map too
    const stamped = Object.fromEntries(Object.entries(UNKEYED).map(([provider, record]) => [provider, { ...record, type: 'oauth2' }]));

    const { result, left } = await migrate(await projectFor(userWith({ connections: stamped })));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left, userWith({ connections: KEYED }));
  });

  test('users: a document whose connections need nothing is a zero-mutation no-op', async () => {
    const project = await projectFor(userWith({ connections: KEYED }));

    const { result } = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [], 'a complete record is never rewritten');
  });

  test('users: both keys present keeps connections and deletes oauth2 only', async () => {
    const current = { google: { 'google-sub-1': { token: { refresh_token: 'current' }, identity: { id: 'google-sub-1' }, type: 'oauth2' } } };
    const project = await projectFor(userWith({
      connections: current,
      oauth2: {
        google: { token: { refresh_token: 'stale' }, identity: { id: 'google-sub-1' } },
        discord: { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' } },
      },
    }));

    const { result, left } = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left, userWith({
      connections: { ...current, discord: { 'discord-1': { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' }, type: 'oauth2' } } },
    }));
  });

  test('users: an empty service beside an old one with a token still wins, and one line says that its person has to connect it again', async (t) => {
    const lines = captureConsole(t);
    const project = await projectFor(userWith({
      connections: { google: {} },
      oauth2: { google: { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1' } } },
    }));

    const { left } = await migrate(project);

    assert.strictEqual('oauth2' in left, false);
    assert.deepStrictEqual(left.connections.google ?? {}, {});
    assert.strictEqual(noticesOf(lines, 'uid-1').filter((line) => /google.*connect/i.test(line)).length, 1, lines.join('\n'));
  });

  test('users: an old service that holds its date alone is no connection', async () => {
    const { left } = await migrate(await projectFor(userWith({ oauth2: { google: { updated: stamp('2024-06-01T00:00:00.000Z') } } })));

    assert.deepStrictEqual(left, userWith({ connections: {} }));
  });

  // ─── One record per provider → keyed by identity id ──────────────────────────
  test('users: an old one-level connection record moves under its identity id, and a second run changes nothing', async () => {
    // Kick's record predates `identity.id`: the earlier backfill fills it in, and
    // the move keys the record by it in the same run
    const project = await projectFor(userWith({ connections: { google: GOOGLE_RECORD(), kick: KICK_RECORD() } }));

    const { result, left } = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER], 'one write for the document');
    assert.deepStrictEqual(left.connections, {
      google: { 'google-sub-1': GOOGLE_RECORD() },
      kick: { 8675309: { ...KICK_RECORD(), identity: { user_id: 8675309, name: 'ianwieds', id: '8675309' } } },
    }, 'each record sits one level down, under its identity id, its shape unchanged');

    const again = await migrate(project);

    assert.strictEqual(again.result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER], 'a document in the keyed shape is never rewritten');
    assert.deepStrictEqual(again.left, left);
  });

  test('users: a record already keyed by its identity id is left alone', async () => {
    const keyed = { 'google-sub-1': GOOGLE_RECORD(), 'google-sub-2': { ...GOOGLE_RECORD(), identity: { id: 'google-sub-2' } } };
    const discord = { type: 'oauth2', token: { refresh_token: 'r-3' }, identity: { id: 'discord-1', username: 'ian' } };
    const project = await projectFor(userWith({ connections: { google: keyed, discord } }));

    const { result, left } = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left.connections.google, keyed, 'the keyed accounts are untouched');
    assert.deepStrictEqual(left.connections.discord, { 'discord-1': discord }, 'while the old record beside them moves');
  });

  test('users: an old record with no identity id is dropped, and the log names the user and the provider', async (t) => {
    const printed = captureConsole(t);
    const nameless = { type: 'oauth2', token: { refresh_token: 'r-3' } };
    const project = await projectFor(userWith({ connections: { google: GOOGLE_RECORD(), discord: nameless } }));

    const { result, left } = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [USER], 'one write for the document');
    assert.deepStrictEqual(left.connections, {
      google: { 'google-sub-1': GOOGLE_RECORD() },
    }, 'the record no route could address is gone, never keyed and never left one level up');

    const lines = () => printed.map((line) => stripVTControlCharacters(line));
    const dropLines = () => lines().filter((line) => line.includes('uid-1') && line.includes('discord'));

    assert.strictEqual(dropLines().length, 1, `one log line names the user and the provider: ${lines().join(' | ')}`);
    assert.ok(dropLines()[0].includes('Dropped connections.discord'), `with --execute it says the record was dropped: ${dropLines()[0]}`);
    assert.match(dropLines()[0], /connect discord again/, 'and what its person has to do');
    assert.ok(lines().some((line) => line.trim() === 'Settle by hand: --ids=uid-1'), `the run ends on whom to look at: ${lines().join(' | ')}`);

    // The audit computes the same drop and says it only would
    printed.length = 0;
    const audited = await projectFor(userWith({ connections: { discord: nameless } }));
    await migrate(audited, { execute: false });

    assert.deepStrictEqual(audited.writes(), [], 'the audit writes nothing');
    assert.strictEqual(dropLines().length, 1, `the audit names the user and the provider too: ${lines().join(' | ')}`);
    assert.ok(dropLines()[0].includes('Would drop connections.discord'), `in the audit's own words: ${dropLines()[0]}`);
  });

  test('users: a ghost entry with no token beside a keyed account keeps the account', async () => {
    const ghost = { refreshing: { instance: 'gone-instance', timestampUNIX: 1 } };
    const project = await projectFor(userWith({ connections: { google: { 'google-sub-1': GOOGLE_RECORD(), 'google-sub-2': ghost } } }));

    const { result, left } = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left.connections.google['google-sub-1'], GOOGLE_RECORD(), 'the valid account is kept where it is');
  });

  test('users: an account connected beside the old fields before the migration ends as a sibling', async () => {
    // A user still in the old shape can connect again before the migration runs:
    // the new account lands keyed, beside the old record's own top-level fields
    const fresh = { type: 'oauth2', token: { refresh_token: 'fresh-2' }, identity: { id: 'google-sub-2' } };
    const { result, left } = await migrate(await projectFor(userWith({ connections: { google: { ...GOOGLE_RECORD(), 'google-sub-2': fresh } } })));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left.connections, {
      google: { 'google-sub-1': GOOGLE_RECORD(), 'google-sub-2': fresh },
    }, 'the old record moves under its id, and the fresh account stays its sibling');
  });

  test('users: the same identity reconnected before the migration keeps only the fresh record', async (t) => {
    const printed = captureConsole(t);
    const fresh = { type: 'oauth2', token: { refresh_token: 'fresh-1' }, identity: { id: 'google-sub-1' } };
    const { result, left } = await migrate(await projectFor(userWith({ connections: { google: { ...GOOGLE_RECORD(), 'google-sub-1': fresh } } })));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(left.connections, {
      google: { 'google-sub-1': fresh },
    }, 'the reconnect wins, and none of the stale fields survive');

    const lines = printed.map((line) => stripVTControlCharacters(line));
    assert.ok(lines.some((line) => line.includes('Dropped connections.google') && line.includes('uid-1')), `the stale record's drop is logged: ${lines.join(' | ')}`);
  });
});
