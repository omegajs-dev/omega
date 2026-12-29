/**
 * Test: POST /admin/backups outside production. The export runs through
 * Google's Firestore admin client, which reads no emulator variable, so a local
 * call would have the live project export into its live bucket. The handler runs
 * in this process over that real client, its one sending method replaced by one
 * that records the address it would have sent to.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');

const ROUTE = path.join(__dirname, '..', '..', '..', 'dist', 'omega', 'routes', 'admin', 'backups', 'post.js');

describe('Admin backup outside production', () => {
  test('exports nothing and says so in its answer', async () => {
    const { admin, omega, ctx, config } = await emulator();

    const exportedAt = [];
    class RecordingClient extends admin.firestore.v1.FirestoreAdminClient {
      exportDocuments() {
        exportedAt.push(this.apiEndpoint);
        return Promise.reject(new Error('recorded, never sent'));
      }
    }
    const firestore = Object.assign(() => admin.firestore(), { v1: { FirestoreAdminClient: RecordingClient } });
    const localOmega = Object.create(omega, {
      firebase: { value: { ...omega.firebase, admin: { firestore } } },
      project: { value: { projectId: config.cloud.config.projectId, resourceZone: 'us-central1' } },
    });
    const answers = [];
    const localCtx = Object.create(ctx, { omega: { value: localOmega }, respond: { value: (...answer) => { answers.push(answer); } } });

    await loadHandler(ROUTE)({ ctx: localCtx, omega: localOmega, user: { authenticated: true, roles: { admin: true } }, data: {}, analytics: { event() {} } });

    assert.deepStrictEqual(exportedAt, [], 'nothing was exported');
    assert.strictEqual(answers.length, 1);
    const [payload, options] = answers[0];
    assert.strictEqual(options, undefined, 'stepping aside is no error');
    assert.strictEqual(payload.skipped, true);
    assert.match(payload.reason, /live/);
  });

  test('the running emulator\'s own route answers the same', async () => {
    const response = await (await emulator()).http.as('admin').post('omega/admin/backups', {});

    assertSuccess(response);
    assert.strictEqual(response.data.skipped, true);
  });
});
