/**
 * The owner of an old feedback and of an old push token, on a real Firestore emulator:
 * `owner: { uid }` becomes the id itself. The suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('@omega.js/devkit/test');

const { startProjects } = require('../../lib/emulator-projects.js');
const { brandConfig, runService, projectWith, convergedNotification } = require('../../lib/migrations-fixtures.js');

/** A feedback as either backend stores it, with <owner>. */
const feedbackOf = (owner) => ({ feedback: { rating: 'love', comments: 'All of it' }, decision: { promptReview: false, reviewURL: null }, owner });

describe('migrations-feedback', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('feedback'); });
  after(() => google?.stop());

  const migrate = (project, migration) => runService(brandConfig(), { project, options: { migration, execute: true } });

  test('feedback: a person stored as a map is their id, nobody is null, and all else of the record stays', async () => {
    const project = await projectWith(google, { 'feedback/of-a-person': feedbackOf({ uid: 'a' }), 'feedback/of-nobody': feedbackOf({ uid: null }) });

    const result = await migrate(project, 'feedback');

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(await project.read('feedback/of-a-person'), feedbackOf('a'));
    assert.deepStrictEqual(await project.read('feedback/of-nobody'), feedbackOf(null));
  });

  test('feedback: a record whose owner is an id already is not written', async () => {
    const project = await projectWith(google, { 'feedback/of-a-person': feedbackOf('a') });

    await migrate(project, 'feedback');

    assert.deepStrictEqual(project.writes(), []);
    assert.deepStrictEqual(await project.read('feedback/of-a-person'), feedbackOf('a'));
  });

  test('notifications: a push token whose owner is a map gets the id', async () => {
    const project = await projectWith(google, { 'notifications/token-1': { ...convergedNotification(), owner: { uid: 'uid-1' } } });

    await migrate(project, 'notifications');

    assert.deepStrictEqual(await project.read('notifications/token-1'), convergedNotification());
  });
});
