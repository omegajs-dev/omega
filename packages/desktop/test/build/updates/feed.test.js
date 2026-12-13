// Build-layer tests for lib/sign-helpers/update-info.js: Windows latest.yml generation.

const path    = require('path');
const fs      = require('fs');
const os      = require('os');
const crypto  = require('crypto');
const yaml    = require('js-yaml');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const MOD_PATH = path.join(__dirname, '..', '..', '..', 'dist', 'lib','sign-helpers', 'update-info.js');

function freshTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-update-info-test-'));
}

function writeBytes(filePath, bytes) {
  fs.writeFileSync(filePath, Buffer.from(bytes));
}

describe('update-info: Windows auto-updater feed (latest.yml) generation', () => {
  const step = steps();

  test('module exposes writeUpdateInfo + internal helpers for testing', step(() => {
    const mod = require(MOD_PATH);
    assert.strictEqual(typeof mod.writeUpdateInfo, 'function');
    assert.strictEqual(typeof mod._internals.sha512Base64, 'function');
    assert.strictEqual(typeof mod._internals.buildUpdateInfo, 'function');
  }));

  test('sha512Base64: matches known-good base64 of raw 64-byte digest', step(async () => {
    const { _internals } = require(MOD_PATH);
    const tmp = freshTmpDir();
    try {
      const filePath = path.join(tmp, 'sample.bin');
      writeBytes(filePath, [0x00, 0x01, 0x02, 0x03]);
      // Reference: sha512 of [0,1,2,3] computed via openssl, base64-encoded
      const expected = crypto.createHash('sha512')
        .update(Buffer.from([0x00, 0x01, 0x02, 0x03]))
        .digest('base64');
      const actual = await _internals.sha512Base64(filePath);
      assert.strictEqual(actual, expected);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('buildUpdateInfo: emits canonical schema with files[], path, sha512, releaseDate', step(() => {
    const { _internals } = require(MOD_PATH);
    const info = _internals.buildUpdateInfo({
      version: '1.2.3',
      releaseDate: '2026-05-04T00:00:00.000Z',
      files: [
        { url: 'MyApp-Setup-1.2.3.exe', sha512: 'abc==', size: 12345 },
      ],
    });
    assert.strictEqual(info.version, '1.2.3');
    assert.strictEqual(info.files.length, 1);
    assert.strictEqual(info.files[0].url, 'MyApp-Setup-1.2.3.exe');
    assert.strictEqual(info.files[0].sha512, 'abc==');
    assert.strictEqual(info.files[0].size, 12345);
    // Deprecated top-level fields kept for backward compat.
    assert.strictEqual(info.path, 'MyApp-Setup-1.2.3.exe');
    assert.strictEqual(info.sha512, 'abc==');
    assert.strictEqual(info.releaseDate, '2026-05-04T00:00:00.000Z');
  }));

  test('buildUpdateInfo: includes blockMapSize when provided', step(() => {
    const { _internals } = require(MOD_PATH);
    const info = _internals.buildUpdateInfo({
      version: '1.0.0',
      releaseDate: '2026-05-04T00:00:00.000Z',
      files: [
        { url: 'a.exe', sha512: 'x==', size: 100, blockMapSize: 50 },
      ],
    });
    assert.strictEqual(info.files[0].blockMapSize, 50);
  }));

  test('buildUpdateInfo: omits blockMapSize when undefined', step(() => {
    const { _internals } = require(MOD_PATH);
    const info = _internals.buildUpdateInfo({
      version: '1.0.0',
      releaseDate: '2026-05-04T00:00:00.000Z',
      files: [
        { url: 'a.exe', sha512: 'x==', size: 100 },
      ],
    });
    assert.strictEqual('blockMapSize' in info.files[0], false);
  }));

  test('buildUpdateInfo: throws on empty files', step(() => {
    const { _internals } = require(MOD_PATH);
    assert.throws(() => _internals.buildUpdateInfo({
      version: '1.0.0',
      releaseDate: '2026-05-04T00:00:00.000Z',
      files: [],
    }));
  }));

  test('buildUpdateInfo: path/sha512 deprecated fields point at primary (first) file', step(() => {
    const { _internals } = require(MOD_PATH);
    const info = _internals.buildUpdateInfo({
      version: '1.0.0',
      releaseDate: '2026-05-04T00:00:00.000Z',
      files: [
        { url: 'primary.exe', sha512: 'AAA==', size: 100 },
        { url: 'secondary.exe', sha512: 'BBB==', size: 200 },
      ],
    });
    assert.strictEqual(info.path, 'primary.exe');
    assert.strictEqual(info.sha512, 'AAA==');
  }));

  test('writeUpdateInfo: end-to-end writes parseable yml referencing the signed exe', step(async () => {
    const { writeUpdateInfo } = require(MOD_PATH);
    const tmp = freshTmpDir();
    try {
      const exe = path.join(tmp, 'MyApp-Setup-1.0.0.exe');
      // Random bytes so the sha512 isn't trivially predictable.
      writeBytes(exe, Array.from(crypto.randomBytes(2048)));

      const ymlPath = await writeUpdateInfo({
        signedExes: [{ filePath: exe, urlName: path.basename(exe) }],
        outDir: tmp,
        version: '1.0.0',
        releaseDate: '2026-05-04T12:00:00.000Z',
      });

      assert.strictEqual(ymlPath, path.join(tmp, 'latest.yml'));
      assert.strictEqual(fs.existsSync(ymlPath), true);

      const parsed = yaml.load(fs.readFileSync(ymlPath, 'utf8'));
      assert.strictEqual(parsed.version, '1.0.0');
      assert.strictEqual(parsed.files.length, 1);
      assert.strictEqual(parsed.files[0].url, 'MyApp-Setup-1.0.0.exe');
      assert.strictEqual(parsed.files[0].size, 2048);
      // Recompute sha512 ourselves and confirm yml's value matches.
      const expectedSha = crypto.createHash('sha512')
        .update(fs.readFileSync(exe))
        .digest('base64');
      assert.strictEqual(parsed.files[0].sha512, expectedSha);
      assert.strictEqual(parsed.path, 'MyApp-Setup-1.0.0.exe');
      assert.strictEqual(parsed.releaseDate, '2026-05-04T12:00:00.000Z');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('writeUpdateInfo: defaults releaseDate to now() when omitted', step(async () => {
    const { writeUpdateInfo } = require(MOD_PATH);
    const tmp = freshTmpDir();
    try {
      const exe = path.join(tmp, 'a.exe');
      writeBytes(exe, [0x01, 0x02]);

      const before = Date.now();
      await writeUpdateInfo({
        signedExes: [{ filePath: exe, urlName: 'a.exe' }],
        outDir: tmp,
        version: '0.0.1',
      });
      const after = Date.now();

      const parsed = yaml.load(fs.readFileSync(path.join(tmp, 'latest.yml'), 'utf8'));
      const releaseTs = Date.parse(parsed.releaseDate);
      assert.strictEqual(releaseTs >= before && releaseTs <= after, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('writeUpdateInfo: throws on empty signedExes', step(async () => {
    const { writeUpdateInfo } = require(MOD_PATH);
    let threw = null;
    try {
      await writeUpdateInfo({ signedExes: [], outDir: '/tmp', version: '1.0.0' });
    } catch (e) {
      threw = e;
    }
    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /empty/);
  }));

  test('writeUpdateInfo: throws on missing version', step(async () => {
    const { writeUpdateInfo } = require(MOD_PATH);
    let threw = null;
    try {
      await writeUpdateInfo({
        signedExes: [{ filePath: '/dev/null', urlName: 'x.exe' }],
        outDir: '/tmp',
      });
    } catch (e) {
      threw = e;
    }
    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /version/);
  }));
});
