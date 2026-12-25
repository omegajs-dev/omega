/**
 * The notifications migration on a real Firestore emulator: each case stores the
 * document as the old client wrote it and reads what the server holds after, a
 * document Google refuses included. The suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, captureConsole, needs } = require('@omega.js/devkit/test');
const { stamp } = require('@omega.js/account/stamp');

const { assertRefusedAlone } = require('../../lib/changes.js');
const { startProjects, DENIED } = require('../../lib/emulator-projects.js');
const {
  brandConfig, runService, projectWith, repeatedIds, convergedNotification, legacyAttribution, foldedTouch, foldedAttribution,
} = require('../../lib/migrations-fixtures.js');
const { reversedKeys } = require('../../lib/reversed-keys.js');

const DOC = 'notifications/notif-1';

describe('migrations-notifications', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('notifications'); });
  after(() => google?.stop());

  const migrate = (project) => runService(brandConfig(), { project, options: { migration: 'notifications', execute: true } });

  test('notifications: a legacy doc converges in one write', async () => {
    const created = stamp('2023-05-01T00:00:00.000Z');
    const updated = stamp('2023-06-01T00:00:00.000Z');
    const project = await projectWith(google, {
      [DOC]: { token: 'tok-1', uid: 'uid-1', tags: ['news'], created, updated, url: 'https://fixture-brand.test/page' },
    });

    const result = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [DOC]);
    assert.deepStrictEqual(await project.read(DOC), {
      token: 'tok-1',
      owner: 'uid-1',
      tags: ['news'],
      metadata: { created, updated },
      context: {
        client: {
          language: null, mobile: null, device: null, platform: null, browser: null,
          vendor: null, runtime: null, userAgent: null, url: 'https://fixture-brand.test/page',
        },
      },
      attribution: {},
    });
    const { totalDocs, validDocs, invalidDocs, docsFixed } = result.output.notifications;
    assert.deepStrictEqual({ totalDocs, validDocs, invalidDocs, docsFixed }, { totalDocs: 1, validDocs: 1, invalidDocs: 0, docsFixed: 1 });
  });

  test('notifications: converged doc is a zero-mutation no-op', async () => {
    const project = await projectWith(google, { [DOC]: convergedNotification() });

    const result = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(result.output.notifications.docsFixed, 0);
    assert.strictEqual(result.output.notifications.validDocs, 1);
  });

  test('notifications: a converged doc whose context keys are stored in another order is not written', async () => {
    const converged = convergedNotification();
    const project = await projectWith(google, { [DOC]: { ...converged, context: reversedKeys(converged.context) } });

    const result = await migrate(project);

    assert.deepStrictEqual(project.writes(), []);
    assert.strictEqual(result.output.notifications.docsFixed, 0);
  });

  test('notifications: schema-invalid doc downgrades the service to warned', async () => {
    const { token, ...rest } = convergedNotification();
    const project = await projectWith(google, { 'notifications/notif-bad': rest });

    const result = await migrate(project);

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.notifications.invalidDocs, 1);
    assert.deepStrictEqual(result.output.notifications.invalidDocIds, ['notif-bad']);
  });

  test('notifications: one refused document of three fails the step, named with the --ids line that repeats it; the other two are written and the next migrations run', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const { owner, ...rest } = convergedNotification();
    const legacy = { ...rest, uid: owner };
    const refused = 'notifications/notif-2';
    const project = await projectWith(google, { [DOC]: legacy, [refused]: legacy, 'notifications/notif-3': legacy });
    project.refuse = ({ write, path }) => write && path === refused && DENIED;

    const result = await runService(brandConfig(), { project, options: { migration: true, execute: true } });

    assert.deepStrictEqual(await project.read(DOC), convergedNotification());
    assert.deepStrictEqual(await project.read(refused), legacy);
    assert.deepStrictEqual(await project.read('notifications/notif-3'), convergedNotification());

    assertRefusedAlone(result, 'notifications', /Missing or insufficient permissions/);
    assert.match(result.failed[0].reason, /notif-2/);
    assert.ok(project.reads().includes('payments-disputes'), 'the last migration ran');
    assert.strictEqual(repeatedIds(lines), 'notif-2', 'the line repeats the refused one alone');
  });

  test('notifications: the legacy utm blob folds into first/last, and the affiliate is untouched', async () => {
    const project = await projectWith(google, { [DOC]: { ...convergedNotification(), attribution: legacyAttribution() } });

    const result = await migrate(project);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(project.writes(), [DOC]);
    assert.deepStrictEqual(await project.read(DOC), { ...convergedNotification(), attribution: foldedAttribution() });
    assert.strictEqual(result.output.notifications.validDocs, 1);
  });

  test('notifications: fold and backfill never synthesize husks: a blob folds, a bare doc gets {}', async () => {
    // A doc with the blob keeps its folded touches; a doc with no attribution at
    // all gets the empty object, never a synthesized touch.
    const { attribution, ...bare } = convergedNotification();
    const project = await projectWith(google, {
      'notifications/notif-blob': { ...bare, attribution: { utm: legacyAttribution().utm } },
      'notifications/notif-bare': bare,
    });

    await migrate(project);

    assert.deepStrictEqual((await project.read('notifications/notif-blob')).attribution, { first: foldedTouch(), last: foldedTouch() });
    assert.deepStrictEqual((await project.read('notifications/notif-bare')).attribution, {});
  });
});
