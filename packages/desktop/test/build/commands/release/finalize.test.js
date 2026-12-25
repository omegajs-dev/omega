// finalize-release's release lookup and asset replacement. `repos.getReleaseByTag`
// cannot see a DRAFT (a draft carries no tag ref), so a by-tag lookup misses the
// draft electron-builder just created and a run makes ANOTHER draft for the same
// version. The lookup lists instead, drafts included, and both call sites (the
// signed-Windows upload and the `--publish` flip) read through the one helper.
//
// The ids here are hard-coded on purpose: an expectation computed from the
// fixture would pass against any ordering rule at all.

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv, captureConsole } = require('@omega.js/desktop/test');

const { findRelease } = require('../../../../dist/commands/finalize-release.js');
const { inProject } = require('../../../lib/_in-project.js');

// The releases repo as GitHub returns it: drafts and published releases across
// several tags, in the API's own order (newest created first is NOT guaranteed).
const RELEASES = [
  { id: 384000001, tag_name: 'v0.0.2', draft: false, created_at: '2026-09-06T10:00:00Z' },
  { id: 384501732, tag_name: 'v0.0.1', draft: true,  created_at: '2026-09-07T23:54:00Z' },
  { id: 383900007, tag_name: 'v0.0.1', draft: false, created_at: '2026-09-05T08:00:00Z' },
  { id: 384558163, tag_name: 'v0.0.1', draft: true,  created_at: '2026-09-08T01:31:00Z' },
];

// A fake octokit whose paginate answers with the fixture above.
function stubOctokit() {
  return {
    paginate: async () => RELEASES,
    rest: { repos: { listReleases: () => {} } },
  };
}

// Helper: stage a brand monorepo with one desktop target, so the seed-mode walk
// (config/omega.json5 at the root, the target under targets/) sees a real brand.
// Returns the target's folder.
function stageBrand(config) {
  const brandRoot = mkTmp('desktop-finalize-');
  const targetDir = path.join(brandRoot, 'targets', 'desktop');
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify(config));
  return targetDir;
}

describe('finalize-release: the release lookup sees drafts, and same-name assets are replaced', () => {
  const step = steps();

  test('findRelease: the NEWEST draft with the matching tag wins over an older draft and a published one', step(async () => {
    const release = await findRelease({
      octokit: stubOctokit(), owner: 'omegajs-dev', repo: 'omega-playground-releases', tag: 'v0.0.1',
    });

    assert.strictEqual(release.id, 384558163);
  }));

  test('findRelease: a tag with only a PUBLISHED release resolves to it', step(async () => {
    const release = await findRelease({
      octokit: stubOctokit(), owner: 'omegajs-dev', repo: 'omega-playground-releases', tag: 'v0.0.2',
    });

    assert.strictEqual(release.id, 384000001);
  }));

  test('findRelease: no release for the tag is null, not a throw (the upload step creates the draft)', step(async () => {
    const release = await findRelease({
      octokit: stubOctokit(), owner: 'omegajs-dev', repo: 'omega-playground-releases', tag: 'v9.9.9',
    });

    assert.strictEqual(release, null);
  }));

  test('upload: every colliding asset, installer and feed alike, is deleted BEFORE its re-upload', step(async () => {
    const finalizeRelease = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'finalize-release.js'));
    const targetDir = stageBrand({
      brand: { id: 'acme', name: 'Acme' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases: {} } },
    });
    fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-desktop', version: '1.2.3' }));

    // The installer AND the auto-updater feed: the metadata loop uploads the
    // yml separately, so a fixture holding only the exe never reaches it.
    const signedDir = path.join(targetDir, 'signed');
    fs.mkdirSync(signedDir, { recursive: true });
    fs.writeFileSync(path.join(signedDir, 'Acme-Setup-1.2.3.exe'), 'signed-installer-bytes');
    fs.writeFileSync(path.join(signedDir, 'latest.yml'), 'version: 1.2.3\n');

    // ONE ordered log of both calls: a delete landing AFTER its upload would
    // remove the asset the run had just written, so the SEQUENCE is what is
    // under test, not the presence of a delete.
    const calls    = [];
    const uploadTo = [];
    const created  = [];
    const octokit = {
      paginate: async () => [
        { id: 384558163, tag_name: 'v1.2.3', draft: true, created_at: '2026-09-08T01:31:00Z' },
      ],
      rest: {
        repos: {
          listReleases: () => {},
          createRelease: async (args) => { created.push(args.tag_name); return { data: { id: 1 } }; },
          listReleaseAssets: async () => ({ data: [
            { id: 990001, name: 'Acme-Setup-1.2.3.exe' },
            { id: 990002, name: 'latest.yml' },
          ] }),
          deleteReleaseAsset: async (args) => calls.push(`delete:${args.asset_id}`),
          uploadReleaseAsset: async (args) => { calls.push(`upload:${args.name}`); uploadTo.push(args.release_id); },
        },
      },
    };

    // finalize-release reads the cwd, with no seam to hand it a target.
    const cwd = process.cwd();
    process.chdir(targetDir);
    try {
      await finalizeRelease({ signedDir: 'signed', octokit, env: ownEnv({ GH_TOKEN: 'ghp_test_fake_token_for_unit_test' }) });
    } finally {
      process.chdir(cwd);
    }

    // The draft was found, so nothing new was created, each colliding asset
    // went before the upload that replaced it, and both landed on that draft.
    assert.deepStrictEqual(created, []);
    assert.deepStrictEqual(calls, [
      'delete:990001',
      'upload:Acme-Setup-1.2.3.exe',
      'delete:990002',
      'upload:latest.yml',
    ]);
    assert.deepStrictEqual(uploadTo, [384558163, 384558163]);
  }));
});

describe('finalize-release with releases off', () => {
  for (const [call, options] of [['--signed-dir release/signed', { signedDir: 'release/signed' }], ['--publish', { publish: true }]]) {
    test(`${call} ends with no version and no token, asks GitHub nothing, and says releases are off`, async (t) => {
      const targetDir = stageBrand({
        brand: { id: 'acme', name: 'Acme' },
        repo: { provider: 'github', owner: 'Acme-Org' },
        targets: { desktop: { type: 'desktop', releases: false } },
      });
      fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-desktop' }));
      // A signed installer is there to upload, as on the signing job
      fs.mkdirSync(path.join(targetDir, 'release', 'signed'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'release', 'signed', 'Acme-windows-nsis.exe'), 'signed-installer-bytes');

      const asked = [];
      const note = (name) => async () => { asked.push(name); return { data: [] }; };
      const octokit = { paginate: note('paginate'), rest: { repos: new Proxy({}, { get: (repos, name) => note(name) }) } };
      const env = ownEnv(['GH_TOKEN', 'GITHUB_TOKEN']);
      const lines = captureConsole(t, ['log', 'info', 'warn']);

      await inProject(targetDir, (finalizeRelease) => finalizeRelease({ ...options, octokit, env }), 'commands/finalize-release.js', { env });

      assert.deepStrictEqual(asked, []);
      assert.match(lines.join('\n'), /Releases are off/);
    });
  }
});
