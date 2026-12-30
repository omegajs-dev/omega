/**
 * `omega shrink`, the verb the pre-commit hook of a brand starts: it makes the photos of a
 * commit light, and stops a commit with too large a file. Real commits in a brand's own repo,
 * through the hook omega writes there and the real CLI in a process of its own, on pictures
 * sharp makes. When the hook starts it at all is services/workspace/commit-hook.test.js's.
 */
require('../../lib/machine-floor.js');

const assert = require('node:assert/strict');
const { before, describe, test, machineEnv, mkTmp, run, runOk } = require('@omega.js/devkit/test');
const { makePhoto, readPicture } = require('@omega.js/devkit/test/photos');
const { recordTools } = require('@omega.js/devkit/test/recorded-tools');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');
const sharp = require('sharp');

const { ensureCommitHook } = require('../../../src/lib/commit-hook.js');
const { gitBrand } = require('../../lib/git-brand.js');

const CLI_RUN = require.resolve('../../../src/cli-run.js');

const PICTURES = 'targets/web/src/assets/images';
const OFFICE = `${PICTURES}/team/office.jpg`;
const SOUND = 'targets/web/src/assets/audio/theme.mp3';

const STOPPED = '✗ Nothing was committed: git is no place for a file this large. The limit is 1 MB.';

// A photo of 9 MB and 4000 by 3000 pixels, which every case puts in a brand of its own
let camera;
before(async () => {
  camera = await makePhoto(4000, 3000).jpeg({ quality: 97 }).toBuffer();
});

/**
 * A brand with the hook, whose omega is the CLI of this checkout.
 * @param {{ hooked?: boolean, machine?: object }} [shape] - Whether it has the hook, more of its machine's env, and the rest as gitBrand() takes it
 * @returns {{ root: string, git: function(...string): string, put: function(string, Buffer|string): void, commit: function(...string): object, shrink: function(...string): object }}
 *   The brand and git run in it, a file put there, `git commit` with these words, and the verb typed by hand with them, each
 *   answering its exit code and what it printed
 */
function brandWorld({ hooked = true, machine = {}, ...shape } = {}) {
  const { base, root, repo, git } = gitBrand(shape);
  // Its machine: no company, no Claude, no registry, and the git settings gitBrand() gave this process
  const env = machineEnv(path.join(base, 'home'), { OMEGA_SKIP_FRESHNESS: '1', ...machine });
  const bin = path.join(root, 'node_modules', '.bin', 'omega');
  jetpack.write(bin, `#!/bin/sh\nexec "${process.execPath}" "${CLI_RUN}" "$@"\n`);
  fs.chmodSync(bin, 0o755);
  if (hooked) ensureCommitHook(root, { env });

  const started = (cmd, args) => {
    const { status, timedOut, output } = run(cmd, args, { cwd: root, env });
    assert.strictEqual(timedOut, false, `${cmd} ${args.join(' ')} never ended: ${output}`);
    assert.deepStrictEqual(fs.readdirSync(path.join(repo, '.git')).filter((name) => name.startsWith('omega')), [], 'a file of omega\'s is left in the git folder');
    return { status, output: stripVTControlCharacters(output) };
  };
  return {
    root,
    git,
    put: (file, bytes) => jetpack.write(path.join(root, file), bytes),
    commit: (...args) => started('git', ['commit', '-qm', 'a commit', ...args]),
    shrink: (...args) => started(process.execPath, [CLI_RUN, 'shrink', ...args]),
  };
}

/** The bytes git holds under a name, such as `HEAD:<file>`, or `:<file>` for what is staged. */
const heldBy = ({ root }, name) => execFileSync('git', ['cat-file', 'blob', name], { cwd: root, maxBuffer: Infinity });

/** The bytes of a file in the folder. */
const inFolder = ({ root }, file) => fs.readFileSync(path.join(root, file));

/** Assert that git holds the camera's photo at 2048 pixels under this name. */
async function assertSmall(world, name) {
  const bytes = heldBy(world, name);
  assert.deepStrictEqual(await readPicture(bytes), { format: 'jpeg', width: 2048, height: 1536, orientation: undefined }, name);
  assert.ok(bytes.length <= camera.length / 2, `${bytes.length} bytes`);
}

/** Assert that a file in the folder has the very bytes git holds under this name. */
function assertSame(world, file, name) {
  assert.ok(inFolder(world, file).equals(heldBy(world, name)), `${file} is not ${name}`);
}

/**
 * Assert that a commit went through once omega had looked at it: one omega could not check goes through as well.
 * @returns {string} What it printed
 */
function assertChecked({ status, output }) {
  assert.strictEqual(status, 0, output);
  assert.ok(!output.includes('unchecked'), output);
  return output;
}

/** A file of the brand is locked against any write until the case ends: by its own flag on a Mac, elsewhere by its folder. */
function lock(t, { root }, file) {
  const at = path.join(root, file);
  const [on, off] = process.platform === 'darwin'
    ? [['chflags', 'uchg', at], ['chflags', 'nouchg', at]]
    : [['chmod', '555', path.dirname(at)], ['chmod', '755', path.dirname(at)]];
  t.after(() => runOk(off[0], off.slice(1)));
  runOk(on[0], on.slice(1));
}

/**
 * A `git` ahead of the machine's own, which notes each command that reads its input off a socket and goes on as that one.
 * Typed by hand alone: git puts its own folder first in the PATH of a hook.
 * @returns {{ PATH: string, fed: function(): string[] }} The PATH that finds it, and the commands it noted
 */
function socketNotes() {
  const bin = mkTmp('omega-socket-notes-');
  const notes = path.join(bin, 'notes');
  const real = runOk('sh', ['-c', 'command -v git']).trim();
  jetpack.write(path.join(bin, 'git'), [
    '#!/bin/sh',
    'case "$*" in',
    `  *--stdin*|*--batch*|*--index-info*) [ -S /dev/fd/0 ] && echo "$1" >> "${notes}" ;;`,
    'esac',
    `exec "${real}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });

  return { PATH: `${bin}${path.delimiter}${process.env.PATH}`, fed: () => (jetpack.read(notes) ?? '').split('\n').filter(Boolean) };
}

/** Put the photo and 249 small files that are no text in the brand, and stage them all. */
function stageMany(world) {
  for (let at = 1; at < 250; at += 1) world.put(`targets/web/src/assets/downloads/part-${at}.bin`, randomBytes(64));
  world.put(OFFICE, camera);
  world.git('add', '-A');
}

/** Commit a link to a file elsewhere on the computer under this name. */
function commitLink(world, file) {
  jetpack.dir(path.dirname(path.join(world.root, file)));
  fs.symlinkSync('/somewhere/else', path.join(world.root, file));
  world.git('add', file);
  assertChecked(world.commit());
}

/** The one line of an output about a file. */
function lineOf(output, file) {
  const lines = output.split('\n').filter((line) => line.includes(file));
  assert.strictEqual(lines.length, 1, output);
  return lines[0].trim();
}

describe('omega shrink', { skip: process.platform === 'win32' && 'the brand\'s omega is a shell script here' }, () => {
  test('a photo of 9 MB is committed at 2048 pixels, the folder has the same one, and the line brings the first one back', async () => {
    const world = brandWorld();
    world.put(OFFICE, camera);
    world.git('add', OFFICE);

    const output = assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assertSame(world, OFFICE, `HEAD:${OFFICE}`);
    assert.strictEqual(world.git('status', '--porcelain'), '');

    const said = /^(.+): ([\d.]+) MB, now (\d+) kB\. The first one, kept two weeks: (git cat-file blob [0-9a-f]{7,40} > office\.jpg)$/.exec(lineOf(output, OFFICE));
    assert.ok(said, output);
    const [, file, large, small, command] = said;
    assert.strictEqual(file, OFFICE);
    assert.ok(Math.abs(large * 1e6 - camera.length) < 1e5, `${large} MB for ${camera.length} bytes`);
    assert.ok(Math.abs(small * 1e3 - inFolder(world, OFFICE).length) < 1e3, `${small} kB for ${inFolder(world, OFFICE).length} bytes`);
    runOk('sh', ['-c', command], { cwd: world.root });
    assert.ok(inFolder(world, 'office.jpg').equals(camera), 'the command brings another file back');
  });

  test('what a commit was told is in logs/shrink.log too, which goes into no commit', () => {
    const world = brandWorld();
    world.put(OFFICE, camera);
    world.git('add', OFFICE);
    const { output } = world.commit();

    assert.strictEqual(lineOf(jetpack.read(path.join(world.root, 'logs', 'shrink.log')) ?? '', OFFICE), lineOf(output, OFFICE));

    world.git('add', '-A');
    assert.strictEqual(world.git('status', '--porcelain'), '');
  });

  test('a brand whose logs folder cannot be made has its commit all the same, the photo small', async () => {
    const world = brandWorld();
    world.put('logs', 'a file where the folder goes');
    world.put(OFFICE, camera);
    world.git('add', OFFICE);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
  });

  test('git commit -a takes the small photo of a file that changed, and leaves nothing over', async () => {
    const world = brandWorld();
    world.put(OFFICE, 'an earlier picture');
    world.git('add', OFFICE);
    world.commit();
    world.put(OFFICE, camera);

    assertChecked(world.commit('-a'));

    await assertSmall(world, `HEAD:${OFFICE}`);
    assertSame(world, OFFICE, `HEAD:${OFFICE}`);
    assert.strictEqual(world.git('status', '--porcelain'), '');
  });

  test('git commit <file> takes the small photo alone, leaves nothing of it over, and another file is still staged', async () => {
    const world = brandWorld();
    world.put(OFFICE, camera);
    world.put('notes.md', 'A note.\n');
    world.git('add', OFFICE, 'notes.md');

    assertChecked(world.commit('--', OFFICE));

    assert.strictEqual(world.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), OFFICE);
    await assertSmall(world, `HEAD:${OFFICE}`);
    assertSame(world, OFFICE, `HEAD:${OFFICE}`);
    assert.strictEqual(world.git('status', '--porcelain'), 'A  notes.md');
  });

  test('a photo that changed in the folder after git add is committed small, and the file in the folder is not touched', async () => {
    const world = brandWorld();
    const later = Buffer.from('another picture, saved since');
    world.put(OFFICE, camera);
    world.git('add', OFFICE);
    world.put(OFFICE, later);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assert.ok(inFolder(world, OFFICE).equals(later), 'the file in the folder changed');
  });

  // The machine's own `gh` is signed in, and the omega commands a person types ask it for the repo's address
  test('a commit waits for nothing but its photos: GitHub is not asked, and origin stays, though the repo has another name there', async () => {
    const { env: { PATH }, ran } = recordTools({ gh: { 'api repos/acme/fixture-brand-omega': { stdout: '{"full_name":"acme/renamed-omega"}' } } });
    const world = brandWorld({ machine: { PATH } });
    const origin = 'https://github.com/acme/fixture-brand-omega.git';
    world.git('remote', 'add', 'origin', origin);
    world.put(OFFICE, camera);
    world.git('add', OFFICE);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assert.deepStrictEqual(ran(), []);
    assert.strictEqual(world.git('remote', 'get-url', 'origin'), origin);
  });

  for (const mode of ['444', '755']) {
    test(`a photo of mode ${mode} is small in the commit and in the folder, and keeps its mode`, async () => {
      const world = brandWorld();
      const at = path.join(world.root, OFFICE);
      world.put(OFFICE, camera);
      fs.chmodSync(at, parseInt(mode, 8));
      world.git('add', OFFICE);

      assertChecked(world.commit());

      await assertSmall(world, `HEAD:${OFFICE}`);
      assertSame(world, OFFICE, `HEAD:${OFFICE}`);
      assert.strictEqual((fs.statSync(at).mode & 0o777).toString(8), mode);
      assert.strictEqual(world.git('status', '--porcelain'), '');
    });
  }

  test('a photo that cannot be written stays as it is in the folder and in the index, and every other file is looked at', async (t) => {
    const world = brandWorld();
    const locked = `${PICTURES}/locked/lobby.jpg`;
    const lobby = await makePhoto(1400, 1050).jpeg({ quality: 94 }).toBuffer();
    world.put(locked, lobby);
    world.put(OFFICE, camera);
    world.put(SOUND, randomBytes(3_100_000));
    world.git('add', '-A');
    lock(t, world, locked);

    const { status, output } = world.commit();

    assert.notStrictEqual(status, 0, output);
    assert.match(lineOf(output, locked), /^\S+lobby\.jpg: it could not be written \(.+\), so it stays as it is\. Unlock it, and commit again\.$/);
    assert.ok(heldBy(world, `:${locked}`).equals(lobby), 'the index has another photo');
    assert.ok(inFolder(world, locked).equals(lobby), 'the folder has another photo');
    assert.deepStrictEqual(fs.readdirSync(path.join(world.root, PICTURES, 'locked')), ['lobby.jpg']);
    await assertSmall(world, `:${OFFICE}`);
    assertSame(world, OFFICE, `:${OFFICE}`);
    assert.match(lineOf(output, SOUND), /^\S+theme\.mp3 \(3\.1 MB\): sound and video go into the brand's storage\./);
  });

  test('a locked photo past the limit stops the commit with one advice, to unlock it, and no way around the limit', (t) => {
    const world = brandWorld();
    world.put(OFFICE, camera);
    world.git('add', OFFICE);
    lock(t, world, OFFICE);

    const { status, output } = world.commit();

    assert.notStrictEqual(status, 0, output);
    assert.ok(output.includes(STOPPED), output);
    const about = output.split('\n').filter((line) => line.includes(OFFICE)).map((line) => line.replace(/^.*[:.] (?=\S+ it, and )/, ''));
    assert.deepStrictEqual(about, ['Unlock it, and commit again.', 'unlock it, and commit again.'], output);
    assert.doesNotMatch(output, /storage|maxFileMb/);
  });

  test('a locked photo beside a file that is too large leaves the way around the limit to that file alone', (t) => {
    const world = brandWorld();
    world.put(OFFICE, camera);
    world.put(SOUND, randomBytes(3_100_000));
    world.git('add', '-A');
    lock(t, world, OFFICE);

    const { output } = world.commit();

    assert.match(lineOf(output, SOUND), /^\S+theme\.mp3 \(3\.1 MB\): sound and video go into the brand's storage\./);
    assert.ok(output.includes('A brand that needs larger files sets git: { maxFileMb: 4 } in config/omega.json5.'), output);
  });

  test('a file of the person\'s own named like the photo with .__new__ behind it stays as it is', async () => {
    const world = brandWorld();
    const own = `${OFFICE}.__new__`;
    world.put(own, 'a file of my own');
    world.put(OFFICE, camera);
    world.git('add', OFFICE);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assert.strictEqual(jetpack.read(path.join(world.root, own)), 'a file of my own');
  });

  // No second disk is at hand, so omega's process is told of one: a rename into the pictures fails as it would there
  test('a repo whose git folder is on another disk has the small photo in the commit and in the folder', async () => {
    const twoDisks = path.join(mkTmp('omega-two-disks-'), 'two-disks.js');
    jetpack.write(twoDisks, `const fs = require('node:fs');
const { renameSync } = fs;
fs.renameSync = (from, to) => {
  if (to.endsWith('office.jpg')) throw Object.assign(new Error('EXDEV: cross-device link not permitted, rename'), { code: 'EXDEV' });
  renameSync(from, to);
};
`);
    const world = brandWorld({ machine: { NODE_OPTIONS: `--require=${twoDisks}` } });
    world.put(OFFICE, camera);
    world.git('add', OFFICE);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assertSame(world, OFFICE, `HEAD:${OFFICE}`);
    assert.strictEqual(world.git('status', '--porcelain'), '');
  });

  test('a photo that is one file with another outside the brand is small in the brand alone', async () => {
    const world = brandWorld();
    const original = path.join(world.root, '..', 'original.jpg');
    world.put(OFFICE, camera);
    fs.linkSync(path.join(world.root, OFFICE), original);
    world.git('add', OFFICE);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assertSame(world, OFFICE, `HEAD:${OFFICE}`);
    assert.ok(fs.readFileSync(original).equals(camera), 'the file outside the brand changed');
  });

  test('a link put in the photo\'s place after git add stays a link, the file it leads to is not touched, and the commit is small', async () => {
    const world = brandWorld();
    const at = path.join(world.root, OFFICE);
    const target = path.join(world.root, '..', 'original.jpg');
    world.put(OFFICE, camera);
    world.git('add', OFFICE);
    fs.renameSync(at, target);
    fs.symlinkSync(target, at);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assert.strictEqual(fs.readlinkSync(at), target);
    assert.ok(fs.readFileSync(target).equals(camera), 'the file the link leads to changed');
  });

  test('a photo made small, copied under a second name in a later commit, stays byte for byte', async () => {
    const world = brandWorld();
    const copy = `${PICTURES}/blog/office-again.jpg`;
    world.put(OFFICE, camera);
    world.git('add', OFFICE);
    world.commit();
    world.put(copy, inFolder(world, OFFICE));
    world.git('add', copy);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${copy}`);
    assert.strictEqual(world.git('rev-parse', `HEAD:${copy}`), world.git('rev-parse', `HEAD:${OFFICE}`));
  });

  // Each would lose two thirds of its weight in any other folder of the pictures
  test('a photo below the limit goes in as it is as an icon of the site, as a download and as a test\'s file', async () => {
    const world = brandWorld();
    const bytes = await makePhoto(1400, 1050).jpeg({ quality: 94 }).toBuffer();
    const files = [`${PICTURES}/favicon/photo.jpg`, 'targets/web/src/assets/downloads/photo.jpg', 'targets/backend/test/fixtures/photo.jpg'];
    for (const file of files) world.put(file, bytes);
    world.git('add', '-A');

    assertChecked(world.commit());

    assert.deepStrictEqual(files.filter((file) => !heldBy(world, `HEAD:${file}`).equals(bytes)), []);
  });

  test('a .jpg that is no picture goes in as it is, and one line names it', () => {
    const world = brandWorld();
    const bytes = randomBytes(300_000);
    world.put(OFFICE, bytes);
    world.git('add', OFFICE);

    const output = assertChecked(world.commit());

    lineOf(output, OFFICE);
    assert.ok(heldBy(world, `HEAD:${OFFICE}`).equals(bytes), 'its bytes changed');
  });

  test('a sound file of 5 MB stops the commit, with its name, its size and where it goes instead', () => {
    const world = brandWorld();
    const head = world.git('rev-parse', 'HEAD');
    world.put(SOUND, randomBytes(5_200_000));
    world.git('add', SOUND);

    const { status, output } = world.commit();

    assert.notStrictEqual(status, 0, output);
    assert.strictEqual(world.git('rev-parse', 'HEAD'), head);
    assert.ok(output.includes(STOPPED), output);
    assert.strictEqual(lineOf(output, SOUND), `${SOUND} (5.2 MB): sound and video go into the brand's storage. Upload it in the Firebase console, and link its download address.`);
    assert.ok(output.includes('A brand that needs larger files sets git: { maxFileMb: 6 } in config/omega.json5.'), output);
  });

  test('a GIF and a PNG past the limit are each told what to do, and a photo beside them is small for the next try', async () => {
    const world = brandWorld();
    const [tour, beach] = [`${PICTURES}/tour.gif`, `${PICTURES}/beach.png`];
    const frames = await Promise.all([1, 2].map(() => makePhoto(800, 600).png().toBuffer()));
    world.put(tour, await sharp(frames, { join: { animated: true } }).gif({ effort: 1 }).toBuffer());
    world.put(beach, await makePhoto(900, 700).png().toBuffer());
    world.put(OFFICE, camera);
    world.git('add', '-A');

    const { status, output } = world.commit();

    assert.notStrictEqual(status, 0, output);
    assert.ok(output.includes(STOPPED), output);
    const sizeless = (file) => lineOf(output, file).replace(/\(1\.\d MB\)/, '(a size)');
    assert.strictEqual(sizeless(tour), `${tour} (a size): make it a video, about a tenth as heavy, and show it with omega_video: ffmpeg -i tour.gif -pix_fmt yuv420p -vf "crop=trunc(iw/2)*2:trunc(ih/2)*2" tour.mp4`);
    assert.strictEqual(sizeless(beach), `${beach} (a size): save a photo as .jpg, about a tenth as heavy.`);
    await assertSmall(world, `:${OFFICE}`);
    assertSame(world, OFFICE, `:${OFFICE}`);

    world.git('rm', '-qf', tour, beach);
    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assert.strictEqual(world.git('status', '--porcelain'), '');
  });

  test('a link that became a sound file of 3 MB stops the commit', () => {
    const world = brandWorld();
    commitLink(world, SOUND);
    fs.rmSync(path.join(world.root, SOUND));
    world.put(SOUND, randomBytes(3_100_000));
    world.git('add', SOUND);

    const { status, output } = world.commit();

    assert.notStrictEqual(status, 0, output);
    assert.ok(output.includes(STOPPED), output);
    assert.match(lineOf(output, SOUND), /^\S+theme\.mp3 \(3\.1 MB\): sound and video go into the brand's storage\./);
  });

  test('a link that became a heavy photo is made small', async () => {
    const world = brandWorld();
    commitLink(world, OFFICE);
    fs.rmSync(path.join(world.root, OFFICE));
    world.put(OFFICE, camera);
    world.git('add', OFFICE);

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
    assertSame(world, OFFICE, `HEAD:${OFFICE}`);
  });

  test('a file that became a link goes in as the link it is, beside a photo that is made small', async () => {
    const world = brandWorld();
    const intro = `${PICTURES}/intro.jpg`;
    world.put(intro, randomBytes(300_000));
    world.git('add', intro);
    assertChecked(world.commit());
    fs.rmSync(path.join(world.root, intro));
    fs.symlinkSync('team/office.jpg', path.join(world.root, intro));
    world.put(OFFICE, camera);
    world.git('add', '-A');

    assertChecked(world.commit());

    assert.match(world.git('ls-tree', 'HEAD', intro), /^120000 /);
    assert.strictEqual(fs.readlinkSync(path.join(world.root, intro)), 'team/office.jpg');
    await assertSmall(world, `HEAD:${OFFICE}`);
  });

  test('a brand that sets git.maxFileMb to 6 commits a sound file of 5 MB', () => {
    const world = brandWorld({ config: { git: { maxFileMb: 6 } } });
    world.put(SOUND, randomBytes(5_200_000));
    world.git('add', SOUND);

    assertChecked(world.commit());

    assert.strictEqual(world.git('cat-file', '-s', `HEAD:${SOUND}`), '5200000');
  });

  test('a photo beside a large text is made small', async () => {
    const world = brandWorld();
    world.put('package-lock.json', 'a line of a lock file\n'.repeat(20_000));
    world.put(OFFICE, camera);
    world.git('add', '-A');

    assertChecked(world.commit());

    await assertSmall(world, `HEAD:${OFFICE}`);
  });

  test('a text of 3 MB and a Photoshop template of 2.4 MB go in', () => {
    const world = brandWorld();
    const [text, template] = ['targets/web/src/_data/words.txt', 'assets/templates/og-image.psd'];
    world.put(text, 'a line of text\n'.repeat(200_000));
    world.put(template, randomBytes(2_400_000));
    world.git('add', '-A');

    assertChecked(world.commit());

    assert.deepStrictEqual([text, template].map((file) => world.git('cat-file', '-s', `HEAD:${file}`)), ['3000000', '2400000']);
  });

  test('typed by hand after git add, with no hook, it puts the small photo in the index and in the folder', async () => {
    const world = brandWorld({ hooked: false });
    world.put(OFFICE, camera);
    world.git('add', OFFICE);

    const { status, output } = world.shrink();

    assert.strictEqual(status, 0, output);
    await assertSmall(world, `:${OFFICE}`);
    assertSame(world, OFFICE, `:${OFFICE}`);
  });

  test('a commit of 250 files goes through, the photo among them small', async () => {
    const world = brandWorld();
    stageMany(world);

    assertChecked(world.commit());

    assert.strictEqual(world.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').split('\n').length, 250);
    await assertSmall(world, `HEAD:${OFFICE}`);
  });

  // Node feeds a program through a socket, and now and then the rest never comes: both sides wait for good
  test('git reads nothing of omega\'s off a socket, neither a photo nor the list of a commit', async () => {
    const { PATH, fed } = socketNotes();
    const world = brandWorld({ hooked: false, machine: { PATH } });
    stageMany(world);

    const { status, output } = world.shrink();

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(fed(), []);
    await assertSmall(world, `:${OFFICE}`);
  });

  for (const [label, shape, args, says] of [
    ['--dry-run says what it would do to a photo', {}, ['--dry-run'], new RegExp(`${OFFICE}.* MB.* kB`)],
    ['in a brand inside another repo it says so in one line', { nested: true }, [], /This brand sits inside another repo, whose commits are not its own: nothing to shrink\./],
  ]) {
    test(`${label}, exits 0 and changes nothing`, () => {
      const world = brandWorld({ hooked: false, ...shape });
      world.put(OFFICE, camera);
      world.git('add', OFFICE);
      const staged = world.git('ls-files', '-s');

      const { status, output } = world.shrink(...args);

      assert.strictEqual(status, 0, output);
      assert.match(output, says);
      assert.strictEqual(world.git('ls-files', '-s'), staged);
      assert.ok(inFolder(world, OFFICE).equals(camera), 'the file in the folder changed');
    });
  }
});
