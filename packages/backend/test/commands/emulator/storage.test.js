/**
 * The data services a boot starts are the ones the run's clients are pointed
 * at, Storage among them: the plain `@google-cloud/storage` client and
 * firebase-admin's both stand at the local emulator, and a file written there reads back.
 * Each client's address is checked before anything is sent to it.
 */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Storage } = require('@google-cloud/storage');
const { isPortFree } = require('@omega.js/backend/config');
const { describe, test, emulator, freePorts, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { EMULATED_SERVICES, emulatorHostsEnv } = require('../../../dist/cli/utils/emulator-hosts.js');
const { EMULATORS, backendTarget, runVerb, MARK_SUITE } = require('../../lib/_backend-target.js');

const STORED = 'kept on this machine';

/**
 * The brand's default bucket as a suite reaches it, once its client is seen to
 * stand at the local emulator and something listens there.
 * @returns {Promise<object>} The bucket
 */
async function localBucket() {
  const { admin, config } = await emulator();

  const bucket = admin.storage().bucket();
  assert.strictEqual(bucket.name, config.cloud.config.storageBucket);
  assert.strictEqual(bucket.storage.apiEndpoint, `http://127.0.0.1:${config.emulatorPorts.storage}`);
  assert.strictEqual(await isPortFree(config.emulatorPorts.storage), false, 'the Storage emulator listens there');
  return bucket;
}

/** Write one new file to the bucket. */
async function stored(bucket) {
  const file = bucket.file(`storage-suite/${randomUUID()}.txt`);
  await file.save(STORED, { resumable: false });
  return file;
}

const read = async (file) => String((await file.download())[0]);

describe('the Storage emulator', () => {
  // First, since firebase-admin's own client sets the plain one's variable as it is made.
  test('a plain @google-cloud/storage client stands at the local emulator', async () => {
    const { config } = await emulator();

    assert.strictEqual(new Storage({ projectId: config.cloud.config.projectId }).apiEndpoint, `http://127.0.0.1:${config.emulatorPorts.storage}`);
  });

  test('every service the run has an address for was started', async () => {
    const { config } = await emulator();

    const silent = [];
    for (const name of EMULATED_SERVICES) {
      if (await isPortFree(config.emulatorPorts[name])) silent.push(name);
    }
    assert.ok(EMULATED_SERVICES.includes('storage'));
    assert.deepStrictEqual(silent, [], `nothing listens for these, of ${JSON.stringify(emulatorHostsEnv(config.emulatorPorts))}`);
  });

  test('a file written through firebase-admin\'s default bucket reads back from the local emulator', async () => {
    assert.strictEqual(await read(await stored(await localBucket())), STORED);
  });

  test('another stack that stops leaves this one\'s files, and its Storage working', { timeout: SPAWN_TIMEOUT * 6 }, async () => {
    const bucket = await localBucket();
    const file = await stored(bucket);
    const other = await runVerb(backendTarget({ 'test/mark.test.js': MARK_SUITE }, { ports: await freePorts(EMULATORS) }), [], { timeout: SPAWN_TIMEOUT * 5 });
    assert.strictEqual(other.status, 0, other.output);

    assert.strictEqual(await read(file), STORED);
    assert.strictEqual(await read(await stored(bucket)), STORED);
  });
});
