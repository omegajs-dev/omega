// Build-layer tests for lib/restart-manager/install.js: feed parsing, artifact
// picking, URL building, and the advisory install lock. Pure functions + real
// temp-dir filesystem; no network.

const fs = require('fs');
const path = require('path');
const install = require('../../../dist/lib/restart-manager/install.js');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');

// Realistic electron-builder feed fixtures (shapes match what @omega.js/desktop's release
// pipeline publishes to update-server).
const MAC_YML = [
  'version: 1.2.3',
  'files:',
  '  - url: Restart-Manager-1.2.3-universal-mac.zip',
  '    sha512: abc123==',
  '    size: 123456789',
  '  - url: Restart-Manager-1.2.3.dmg',
  '    sha512: def456==',
  '    size: 234567890',
  'path: Restart-Manager-1.2.3-universal-mac.zip',
  "releaseDate: '2026-07-01T00:00:00.000Z'",
].join('\n');

const WIN_YML = [
  'version: 1.2.3',
  'files:',
  '  - url: Restart-Manager-Setup-1.2.3.exe',
  '    sha512: aaa==',
  '  - url: Restart-Manager-1.2.3-win.zip',
  '    sha512: bbb==',
  'path: Restart-Manager-Setup-1.2.3.exe',
].join('\n');

const LINUX_YML = [
  'version: 1.2.3',
  'files:',
  '  - url: Restart-Manager-1.2.3-x64.AppImage',
  '    sha512: ccc==',
  '  - url: restart-manager_1.2.3_amd64.deb',
  '    sha512: ddd==',
].join('\n');

describe('restart-manager install machinery (build)', () => {
  const step = steps();

  test('parseFeed extracts version + files from all three platform feeds', step(() => {
    const mac = install.parseFeed(MAC_YML);
    assert.strictEqual(mac.version, '1.2.3');
    assert.strictEqual(mac.files.length, 2);
    assert.strictEqual(mac.files[0].url, 'Restart-Manager-1.2.3-universal-mac.zip');

    assert.strictEqual(install.parseFeed(WIN_YML).files.length, 2);
    assert.strictEqual(install.parseFeed(LINUX_YML).version, '1.2.3');
  }));

  test('parseFeed rejects garbage and version-less feeds', step(() => {
    assert.throws(() => install.parseFeed('[]'), /feed has no version/);
    assert.throws(() => install.parseFeed('files:\n  - url: x.zip'), /feed has no version/);
    assert.throws(() => install.parseFeed('just text'), /feed is not a YAML object/);
  }));

  test('pickArtifact darwin: arch-specific → universal → plain -mac.zip order', step(() => {
    const universalOnly = install.parseFeed(MAC_YML);
    // No arm64 zip in feed → falls through to universal.
    assert.strictEqual(install.pickArtifact(universalOnly, 'darwin', 'arm64'), 'Restart-Manager-1.2.3-universal-mac.zip');

    const archSplit = {
      version: '2.0.0',
      files: [
        { url: 'RM-2.0.0-arm64-mac.zip' },
        { url: 'RM-2.0.0-x64-mac.zip' },
      ],
    };
    assert.strictEqual(install.pickArtifact(archSplit, 'darwin', 'arm64'), 'RM-2.0.0-arm64-mac.zip');
    assert.strictEqual(install.pickArtifact(archSplit, 'darwin', 'x64'), 'RM-2.0.0-x64-mac.zip');

    const plain = { version: '3.0.0', files: [{ url: 'RM-3.0.0-mac.zip' }] };
    assert.strictEqual(install.pickArtifact(plain, 'darwin', 'arm64'), 'RM-3.0.0-mac.zip');

    // The versionless name @omega.js/desktop packages under:
    // an RM built by the current framework publishes THIS zip.
    const versionless = { version: '4.0.0', files: [{ url: 'Restart-Manager-mac-universal.zip' }] };
    assert.strictEqual(install.pickArtifact(versionless, 'darwin', 'arm64'), 'Restart-Manager-mac-universal.zip');
  }));

  test('pickArtifact win: the NSIS setup exe (run with /S; enables electron-updater self-updates)', step(() => {
    const feed = install.parseFeed(WIN_YML);
    assert.strictEqual(install.pickArtifact(feed, 'win32', 'x64'), 'Restart-Manager-Setup-1.2.3.exe');
  }));

  test('pickArtifact linux: the AppImage, never the deb', step(() => {
    const feed = install.parseFeed(LINUX_YML);
    assert.strictEqual(install.pickArtifact(feed, 'linux', 'x64'), 'Restart-Manager-1.2.3-x64.AppImage');
  }));

  test('pickArtifact: no match throws listing the candidates', step(() => {
    const feed = { version: '1.0.0', files: [{ url: 'Something-1.0.0.dmg' }] };
    let threw = null;
    try { install.pickArtifact(feed, 'darwin', 'arm64'); }
    catch (e) { threw = e; }
    assert.notStrictEqual(threw, null);
    assert.ok(threw.message.includes('Something-1.0.0.dmg'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('Something-1.0.0.dmg')}`);
  }));

  test('buildFeedUrl: default github form, url override, trailing-slash tolerance', step(() => {
    const github = install.buildFeedUrl({ owner: 'restart-manager', repo: 'update-server' }, 'darwin');
    assert.strictEqual(github, 'https://github.com/restart-manager/update-server/releases/latest/download/latest-mac.yml');

    assert.strictEqual(install.buildFeedUrl({ owner: 'o', repo: 'r' }, 'win32').endsWith('/latest.yml'), true);
    assert.strictEqual(install.buildFeedUrl({ owner: 'o', repo: 'r' }, 'linux').endsWith('/latest-linux.yml'), true);

    const mirrored = install.buildFeedUrl({ url: 'https://mirror.example.com/rm/' }, 'darwin');
    assert.strictEqual(mirrored, 'https://mirror.example.com/rm/latest-mac.yml');

    assert.throws(() => install.buildFeedUrl({ owner: 'o', repo: 'r' }, 'freebsd'));
  }));

  test('buildArtifactUrl URL-encodes artifact names (space survives as %20)', step(() => {
    const url = install.buildArtifactUrl({ owner: 'o', repo: 'r' }, 'Weird Name-1.0.0-mac.zip');
    assert.strictEqual(url, 'https://github.com/o/r/releases/latest/download/Weird%20Name-1.0.0-mac.zip');
  }));

  test('install lock: wx-create, live holder blocks, dead holder is taken over', step(() => {
    const root = mkTmp('desktop-rm-lock-');

    // Fresh acquire succeeds; a second acquire while OUR live pid holds it fails.
    assert.strictEqual(install.acquireInstallLock(root, { pid: process.pid, hostAppId: 'a' }), true);
    assert.strictEqual(install.acquireInstallLock(root, { pid: process.pid, hostAppId: 'b' }), false);

    // Dead holder → takeover (999999 is far above any real pid on the runner).
    fs.writeFileSync(path.join(root, 'install.lock'), JSON.stringify({ pid: 999999, hostAppId: 'ghost', acquiredAt: Date.now() }));
    assert.strictEqual(install.acquireInstallLock(root, { pid: process.pid, hostAppId: 'c' }), true);

    // Stale timestamp (even with a live pid) → takeover.
    fs.writeFileSync(path.join(root, 'install.lock'), JSON.stringify({ pid: process.pid, hostAppId: 'old', acquiredAt: Date.now() - 11 * 60 * 1000 }));
    assert.strictEqual(install.acquireInstallLock(root, { pid: process.pid, hostAppId: 'd' }), true);

    // Release then re-acquire.
    install.releaseInstallLock(root);
    assert.strictEqual(install.acquireInstallLock(root, { pid: process.pid, hostAppId: 'e' }), true);
  }));

  test('pidAlive: own pid true, absurd pid false, junk false', step(() => {
    assert.strictEqual(install.pidAlive(process.pid), true);
    assert.strictEqual(install.pidAlive(999999), false);
    assert.strictEqual(install.pidAlive(0), false);
    assert.strictEqual(install.pidAlive('12'), false);
  }));
});
