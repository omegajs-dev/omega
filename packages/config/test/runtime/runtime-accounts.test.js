// src/runtime-accounts.js is the one home of Google's own accounts in a brand's
// project, and of the list a functions deploy acts as: the manage walk grants by it
// and the deploy checks by it.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { deployActsAs, pubsubServiceAgent, eventarcServiceAgent } = require('@omega.js/config/runtime-accounts');

const DEPLOY_ACCOUNT = 'firebase-adminsdk-x1@acme-prod.iam.gserviceaccount.com';

describe('the Google accounts of a project', () => {
  test('deployActsAs: a deploy acts as the App Engine account where there is one, as the compute one, and as itself', () => {
    assert.deepStrictEqual(deployActsAs({ projectId: 'acme-prod', projectNumber: '123456789', deployAccount: DEPLOY_ACCOUNT }), [
      { account: 'acme-prod@appspot.gserviceaccount.com', optional: true },
      { account: '123456789-compute@developer.gserviceaccount.com', optional: false },
      { account: DEPLOY_ACCOUNT, optional: false },
    ]);
  });

  test('pubsubServiceAgent: Pub/Sub\'s own account is named by the project\'s number', () => {
    assert.strictEqual(pubsubServiceAgent('123456789'), 'service-123456789@gcp-sa-pubsub.iam.gserviceaccount.com');
  });

  test('eventarcServiceAgent: Eventarc\'s own account is named by the project\'s number', () => {
    assert.strictEqual(eventarcServiceAgent('123456789'), 'service-123456789@gcp-sa-eventarc.iam.gserviceaccount.com');
  });
});
