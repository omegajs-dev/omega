/**
 * FirebaseAPI long-operation tests — the poller's two endings: a terminal
 * failure (the operation reported an error, or the caller has no notion of
 * "still running") and a KNOWN-PENDING state (a hosting custom-domain claim
 * runs until DNS verification lands, which is normal, #56).
 *
 * Every test drives the real class with a stubbed `request` (the one seam
 * that would touch the network).
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { FirebaseAPI } = require('../src/services/cloud/lib/firebase-api.js');

const OP_NAME = 'projects/fixture-proj/sites/fixture-proj/operations/op-1';

/** A client whose every request is answered from `responses` (a queue or fn). */
function stubbedApi(responder) {
  const api = new FirebaseAPI({ clientId: 'x', clientSecret: 'y' });
  api.calls = [];
  api.request = async (url, options = {}) => {
    api.calls.push({ url, method: options.method || 'GET' });
    return responder(url, options);
  };
  return api;
}

describe('firebase-api', () => {
  test('waitForOperation: a finished operation returns its response', async () => {
    const api = stubbedApi(() => ({ done: true, response: { name: 'built' } }));

    const result = await api.waitForOperation(OP_NAME, 'https://api.test/v1');

    expect(result).toStrictEqual({ name: 'built' });
  });

  test('waitForOperation: an operation that reports an error throws it', async () => {
    const api = stubbedApi(() => ({ done: true, error: { message: 'domain already claimed' } }));

    await expect(api.waitForOperation(OP_NAME, 'https://api.test/v1')).rejects.toThrow(/Operation failed: domain already claimed/);
  });

  test('waitForOperation: a spent poll budget is a timeout by default', async () => {
    const api = stubbedApi(() => ({ done: false }));

    await expect(api.waitForOperation(OP_NAME, 'https://api.test/v1', { maxAttempts: 2, delayMs: 0 })).rejects.toThrow(/Operation timed out/);
    expect(api.calls.length).toBe(2);
  });

  test('waitForOperation: pendingOk reports still-running instead of throwing (#56)', async () => {
    const api = stubbedApi(() => ({ done: false }));

    const result = await api.waitForOperation(OP_NAME, 'https://api.test/v1', {
      maxAttempts: 2,
      delayMs: 0,
      pendingOk: true,
    });

    expect(result).toStrictEqual({ pending: true, operationName: OP_NAME });
    expect(api.calls.length).toBe(2);
  });

  test('waitForOperation: pendingOk still throws on a terminal operation error', async () => {
    const api = stubbedApi(() => ({ done: true, error: { message: 'invalid domain' } }));

    await expect(api.waitForOperation(OP_NAME, 'https://api.test/v1', { pendingOk: true })).rejects.toThrow(/Operation failed: invalid domain/);
  });

  test('createCustomDomain: a claim pending DNS verification resolves as pending, not a timeout (#56)', async () => {
    // The claim's operation never finishes while DNS verification is outstanding.
    const api = stubbedApi((url, options) => (options.method === 'POST'
      ? { name: OP_NAME }
      : { done: false }));

    const result = await api.createCustomDomain('fixture-proj', 'fixture-proj', 'api.fixture.test');

    expect(result.pending, 'pending-OK, so the ensure step keeps going').toBe(true);
    expect(api.calls.length > 1, 'the operation was polled before concluding pending').toBeTruthy();
  });

  test('createCustomDomain: a claim that completes carries no pending flag', async () => {
    const api = stubbedApi((url, options) => (options.method === 'POST'
      ? { name: OP_NAME }
      : { done: true, response: {} }));

    const result = await api.createCustomDomain('fixture-proj', 'fixture-proj', 'api.fixture.test');

    expect(result.pending).toBe(undefined);
  });

  test('undeleteCustomDomain: a restored claim pending verification is pending too (#56)', async () => {
    const api = stubbedApi((url, options) => (options.method === 'POST'
      ? { name: OP_NAME }
      : { done: false }));

    const result = await api.undeleteCustomDomain('fixture-proj', 'fixture-proj', 'api.fixture.test');

    expect(result.pending).toBe(true);
  });

  test('enableFirestorePITR: a done-on-arrival operation is never polled (#164)', async () => {
    // Recorded live (2026-08-03, omegajs-playground): the PITR PATCH answers
    // with a FINISHED operation (done: true, the updated Database embedded) and
    // Firestore purges the operation record immediately — a GET on its name
    // 404s "Operation does not exist" from the very first poll, both for real
    // state changes and no-op updates.
    const api = stubbedApi((url, options) => {
      if (options.method === 'PATCH') {
        return {
          name: 'projects/fixture-proj/databases/(default)/operations/BhADso3t2BAG08XIuQgMChAa',
          metadata: { '@type': 'type.googleapis.com/google.firestore.admin.v1.UpdateDatabaseMetadata' },
          done: true,
          response: { '@type': 'type.googleapis.com/google.firestore.admin.v1.Database', name: 'projects/fixture-proj/databases/(default)' },
        };
      }
      const error = new Error('Google API Error: Operation does not exist');
      error.status = 'NOT_FOUND';
      throw error;
    });

    const result = await api.enableFirestorePITR('fixture-proj');

    expect(result.done).toBe(true);
    expect(api.calls.length, 'the PATCH is the only request — nothing polls a purged operation').toBe(1);
  });

  test('enableFirestorePITR: a done-on-arrival operation carrying an error still throws it', async () => {
    const api = stubbedApi(() => ({
      name: 'projects/fixture-proj/databases/(default)/operations/BhADso3t2BAG08XIuQgMChAa',
      done: true,
      error: { message: 'update rejected' },
    }));

    await expect(api.enableFirestorePITR('fixture-proj')).rejects.toThrow(/Operation failed: update rejected/);
    expect(api.calls.length, 'the failure comes from the PATCH response itself, never a poll').toBe(1);
  });
});
