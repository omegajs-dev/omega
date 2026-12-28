/**
 * watch.js, the one file watcher of omega: every save is told, once, and nothing is told of a
 * file that did not change. The files are real, and an hour old before a case saves one. The
 * system is `silentWatch`'s: it tells nothing, or only the words a case has it tell.
 * The case moves the clock itself, so which look or quiet time ended a wait is its own to say.
 */
const assert = require('node:assert/strict');
const {
  describe, test, writeTree, writeLinkedTree, silentWatch, run, start, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate } = require('node:timers/promises');

const { watchFiles, LOOK_MS } = require('../../src/watch.js');

const WATCH = path.join(__dirname, '..', '..', 'src', 'watch.js');

// Several looks and a quiet time behind them: whatever will be told of a save is told by then.
const SETTLED_MS = 2000;
// The clock's one step, shorter than any quiet time but none.
const STEP_MS = 50;

const HOUR_MS = 3_600_000;

/** Give every file under a folder the time of an hour ago, as files nobody has just saved have. */
function age(dir) {
  const old = new Date(Date.now() - HOUR_MS);
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) fs.utimesSync(path.join(entry.parentPath, entry.name), old, old);
  }
  return dir;
}

/** A folder of files, each an hour old. */
const oldTree = (files) => age(writeTree(files, 'omega-watch-'));

/**
 * The case's own clock.
 * @param {object} t - The case's context.
 * @returns {function(number=): Promise<void>} `pass(ms)`: moves it on step by step, the event loop turning once after each.
 */
function ownClock(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: Date.now() });
  return async (ms = SETTLED_MS) => {
    for (let gone = 0; gone < ms; gone += STEP_MS) {
      t.mock.timers.tick(STEP_MS);
      await setImmediate();
    }
  };
}

/**
 * Watch for the case, and keep what is told: one list per batch, a line per file, `<event> <path from dir>`.
 * @param {object} t - The case's context.
 * @param {string} dir - The folder the lines spell a file from, and the watched one unless `options` names others.
 * @param {object} [options] - watchFiles' own; its `onChange` is called with each batch once that is kept.
 * @returns {{watch: object, batches: string[][]}}
 */
function watched(t, dir, { onChange = () => {}, ...options } = {}) {
  const batches = [];
  const watch = watchFiles({
    paths: dir,
    ...options,
    onChange: (changes) => {
      batches.push(changes.map(({ file, event }) => `${event} ${path.relative(dir, file).replaceAll(path.sep, '/')}`).sort());
      return onChange(changes);
    },
  });
  t.after(() => watch.close());
  return { watch, batches };
}

/** Each path `fs.statSync` reads from now on, in order: the watcher's looks. Every read is the real one. */
function looksFrom(t) {
  const looked = [];
  const { statSync } = fs;
  t.mock.method(fs, 'statSync', (file, ...rest) => {
    looked.push(String(file));
    return statSync(file, ...rest);
  });
  return looked;
}

const save = (dir, name, contents = 'saved') => fs.writeFileSync(path.join(dir, name), contents);

/** Save a file at the case's own time, which runs ahead of the disk's once `pass` has moved it on. */
function saveNow(dir, name) {
  save(dir, name);
  fs.utimesSync(path.join(dir, name), new Date(), new Date());
}

/**
 * A moment past every file written so far and ahead of each one from now on, as `since` takes one.
 * No case can set when a file's entry changed, so the disk's clock, a few ms off at times, has to go by it.
 */
async function momentNow(t) {
  const moment = Date.now() + 10;
  await t.waitFor(() => assert.ok(Date.now() > moment + 10), { timeout: SPAWN_TIMEOUT, interval: 1 });
  return moment;
}

describe('watchFiles: what is told', () => {
  test('a save the system tells nothing of is told, once', async (t) => {
    const dir = oldTree({ 'page.html': 'one', 'other.html': 'one' });
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    save(dir, 'page.html');
    await pass();
    save(dir, 'other.html');
    await pass();

    assert.deepStrictEqual(batches, [['change page.html'], ['change other.html']]);
  });

  test('a save the system tells of three times is told once', async (t) => {
    const dir = oldTree({ 'page.html': 'one' });
    const system = silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    save(dir, 'page.html');
    system.tell(path.join(dir, 'page.html'));
    system.tell(path.join(dir, 'page.html'));
    await pass();
    system.tell(path.join(dir, 'page.html'));
    await pass();

    assert.deepStrictEqual(batches, [['change page.html']]);
  });

  test('a late word about a file written before the call tells nothing', async (t) => {
    const dir = oldTree({ 'page.html': 'one' });
    const system = silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    system.tell(path.join(dir, 'page.html'));
    await pass();

    assert.deepStrictEqual(batches, []);
  });

  test('a file saved between `since` and the call is told, and one saved before `since` is not', async (t) => {
    const dir = oldTree({ 'before.html': 'one', 'after.html': 'one' });
    save(dir, 'before.html');
    const since = await momentNow(t);
    save(dir, 'after.html');
    silentWatch(t);
    const pass = ownClock(t);
    const told = [];
    watched(t, dir, { since, onChange: (changes) => { told.push(...changes.map(({ file }) => path.basename(file))); } });

    await pass();

    assert.deepStrictEqual(told, ['after.html']);
  });

  // A copy may carry the time of its source, as a build's output does
  test('a file put there after `since` is told though its own time is older', async (t) => {
    const source = oldTree({ 'copied.html': 'two' });
    const dir = oldTree({ 'copied.html': 'one', 'stays.html': 'one' });
    const since = await momentNow(t);
    fs.cpSync(path.join(source, 'copied.html'), path.join(dir, 'copied.html'), { preserveTimestamps: true });
    assert.ok(fs.statSync(path.join(dir, 'copied.html')).mtimeMs < since, 'the copy kept the time of its source');
    silentWatch(t);
    const pass = ownClock(t);
    const told = [];
    watched(t, dir, { since, onChange: (changes) => { told.push(...changes.map(({ file }) => path.basename(file))); } });

    await pass();

    assert.deepStrictEqual(told, ['copied.html']);
  });

  test('a file saved with the same content is told', async (t) => {
    const dir = oldTree({ 'page.html': 'one' });
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    save(dir, 'page.html', 'one');
    await pass();

    assert.deepStrictEqual(batches, [['change page.html']]);
  });
});

describe('watchFiles: how the changes go out', () => {
  test('what is saved while onChange runs is told together once that has ended, never beside it', async (t) => {
    const dir = oldTree({ 'page.html': 'one', 'other.html': 'one' });
    silentWatch(t);
    const pass = ownClock(t);
    const running = Promise.withResolvers();
    // Ahead of the watch's own close, which waits for a running onChange
    t.after(running.resolve);
    const { batches } = watched(t, dir, { onChange: () => running.promise });

    save(dir, 'page.html');
    await pass();
    save(dir, 'page.html', 'again');
    await pass();
    save(dir, 'other.html');
    await pass();
    assert.deepStrictEqual(batches, [['change page.html']], 'onChange is still running');

    running.resolve();
    await pass();
    assert.deepStrictEqual(batches, [['change page.html'], ['change other.html', 'change page.html']]);
  });

  test('five files saved together are one batch', async (t) => {
    const names = ['a.html', 'b.html', 'c.html', 'd.html', 'e.html'];
    const dir = oldTree(Object.fromEntries(names.map((name) => [name, 'one'])));
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    names.forEach((name) => save(dir, name));
    await pass();

    assert.deepStrictEqual(batches, [names.map((name) => `change ${name}`)]);
  });

  test('a file written in pieces for a second is told once, whole', async (t) => {
    const dir = oldTree({ 'page.html': '' });
    const file = path.join(dir, 'page.html');
    silentWatch(t);
    const pass = ownClock(t);
    const read = [];
    const { batches } = watched(t, dir, { onChange: () => { read.push(fs.readFileSync(file, 'utf8')); } });

    for (const piece of '0123456789') {
      fs.appendFileSync(file, piece);
      await pass(100);
    }
    await pass();

    assert.deepStrictEqual(batches, [['change page.html']]);
    assert.deepStrictEqual(read, ['0123456789']);
  });
});

describe('watchFiles: paths added while a batch is told', () => {
  /** A watch of `watched/` under `root` whose first batch is being told until `end()`, the lines spelled from `root`. */
  async function telling(t, root, pass) {
    const running = Promise.withResolvers();
    // Ahead of the watch's own close, which waits for a running onChange
    t.after(running.resolve);
    const { watch, batches } = watched(t, root, { paths: path.join(root, 'watched'), onChange: () => running.promise });
    save(root, 'watched/page.html');
    await pass();
    assert.deepStrictEqual(batches.splice(0), [['change watched/page.html']]);
    return { watch, batches, end: running.resolve };
  }

  // Eleventy adds what it finds at the end of each build, and mostly finds nothing new
  for (const [what, more] of Object.entries({ nothing: [], 'the files of its own folder': ['watched/*.html'], 'another folder': ['other'] })) {
    test(`a file that came meanwhile is told once, though the caller adds ${what} right then, and though its own time is old`, async (t) => {
      const root = oldTree({ 'watched/page.html': 'one', 'elsewhere/moved.html': 'one', 'other/old.html': 'one' });
      const system = silentWatch(t);
      const pass = ownClock(t);
      const { watch, batches, end } = await telling(t, root, pass);

      save(root, 'watched/new.html');
      fs.renameSync(path.join(root, 'elsewhere/moved.html'), path.join(root, 'watched/moved.html'));
      for (const name of ['new.html', 'moved.html']) system.tell(path.join(root, 'watched', name), 'rename');
      // In the same turn: the system has named both, and neither was looked at yet
      watch.add(more.map((name) => path.join(root, name)));
      end();
      await pass();

      assert.deepStrictEqual(batches, [['add watched/moved.html', 'add watched/new.html']]);
    });
  }

  test('a file of an added folder is a change when it was saved since the batch began, and none when it was saved before', async (t) => {
    const root = oldTree({ 'watched/page.html': 'one', 'added/before.html': 'one', 'added/meanwhile.html': 'one', 'later/idle.html': 'one' });
    silentWatch(t);
    const pass = ownClock(t);
    saveNow(root, 'added/before.html');
    const { watch, batches, end } = await telling(t, root, pass);

    saveNow(root, 'added/meanwhile.html');
    watch.add(path.join(root, 'added'));
    end();
    await pass();
    assert.deepStrictEqual(batches.splice(0), [['change added/meanwhile.html']]);

    // With no batch being told, what is on the disk is what the caller has
    saveNow(root, 'later/idle.html');
    watch.add(path.join(root, 'later'));
    await pass();
    assert.deepStrictEqual(batches, []);
  });
});

describe('watchFiles: files and folders that come and go', () => {
  test('a new file is an add, a removed one an unlink, one gone and back within the quiet time a change, and a removed folder an unlink of each file', async (t) => {
    const dir = oldTree({ 'old.html': 'one', 'page.html': 'one', 'folder/one.html': 'one', 'folder/deep/two.html': 'one' });
    const system = silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    save(dir, 'new.html');
    fs.rmSync(path.join(dir, 'old.html'));
    await pass();
    assert.deepStrictEqual(batches.splice(0), [['add new.html', 'unlink old.html']]);

    // The system's word makes sure the file is looked at while it is gone
    fs.rmSync(path.join(dir, 'page.html'));
    system.tell(path.join(dir, 'page.html'), 'rename');
    await pass(100);
    save(dir, 'page.html');
    await pass();
    assert.deepStrictEqual(batches.splice(0), [['change page.html']]);

    fs.rmSync(path.join(dir, 'folder'), { recursive: true });
    await pass();
    assert.deepStrictEqual(batches, [['unlink folder/deep/two.html', 'unlink folder/one.html']]);
  });

  // A disk that stamps a folder in steps of some ms gives two files of one step the same time there
  test('a new file the system names is told though its folder looks the same as before it came', async (t) => {
    const dir = oldTree({ 'one.html': 'one' });
    const stamped = new Date(Math.floor(Date.now() / 1000) * 1000 - HOUR_MS);
    const markOf = ({ mtimeMs, size, ino }) => ({ mtimeMs, size, ino });
    fs.utimesSync(dir, stamped, stamped);
    const before = markOf(fs.statSync(dir));
    const system = silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    fs.renameSync(path.join(dir, 'one.html'), path.join(dir, 'two.html'));
    fs.utimesSync(dir, stamped, stamped);
    assert.deepStrictEqual(markOf(fs.statSync(dir)), before, 'the folder looks the same');
    system.tell(path.join(dir, 'two.html'), 'rename');
    await pass();

    assert.deepStrictEqual(batches, [['add two.html', 'unlink one.html']]);
  });

  test('a watched folder that is deleted tells nothing until it is back, then what is different, and every later save', async (t) => {
    const dir = oldTree({ 'dist/kept.js': 'one', 'dist/gone.js': 'one', 'dist/deep/nested.js': 'one' });
    const dist = path.join(dir, 'dist');
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dist);

    fs.rmSync(dist, { recursive: true });
    await pass();
    assert.deepStrictEqual(batches, [], 'the folder is waited for');

    fs.mkdirSync(path.join(dist, 'deep'), { recursive: true });
    for (const name of ['kept.js', 'new.js', 'deep/nested.js']) save(dist, name);
    await pass();
    assert.deepStrictEqual(batches.splice(0), [['add new.js', 'change deep/nested.js', 'change kept.js', 'unlink gone.js']]);

    save(dist, 'kept.js', 'later');
    await pass();
    assert.deepStrictEqual(batches, [['change kept.js']]);
  });

  test('a watched folder that is deleted and made again empty tells each of its files gone, with no further change', async (t) => {
    const dir = oldTree({ 'dist/one.js': 'one', 'dist/deep/two.js': 'one' });
    const dist = path.join(dir, 'dist');
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dist);

    fs.rmSync(dist, { recursive: true });
    await pass();
    fs.mkdirSync(dist);
    await pass();

    assert.deepStrictEqual(batches, [['unlink deep/two.js', 'unlink one.js']]);
  });

  test('a folder that is not there at the call is watched from the moment it is made', async (t) => {
    const dir = oldTree({});
    const later = path.join(dir, 'later');
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, later);

    await pass();
    fs.mkdirSync(later);
    save(later, 'first.html');
    await pass();

    assert.deepStrictEqual(batches, [['add first.html']]);
  });
});

describe('watchFiles: what is watched, and looked at', () => {
  test('a single file is watched alone: one beside it is never told, nor looked at', async (t) => {
    const dir = oldTree({ '.env': 'A="1"', 'beside.txt': 'one' });
    const system = silentWatch(t);
    const pass = ownClock(t);
    const looked = looksFrom(t);
    const { batches } = watched(t, dir, { paths: path.join(dir, '.env') });

    save(dir, 'beside.txt');
    system.tell(path.join(dir, 'beside.txt'));
    await pass();
    save(dir, '.env', 'A="2"');
    await pass();

    assert.deepStrictEqual(batches, [['change .env']]);
    assert.ok(looked.includes(path.join(dir, '.env')), 'the looks were seen');
    assert.strictEqual(looked.includes(path.join(dir, 'beside.txt')), false);
  });

  test('a glob takes its files, one that starts with a dot too, but for the excluded and the ignored', async (t) => {
    const names = ['views/a.html', 'views/.b.html', 'views/deep/c.html', 'views/_partial.html', 'views/skip/d.html', 'views/e.css'];
    const dir = oldTree(Object.fromEntries(names.map((name) => [name, 'one'])));
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir, { paths: ['views/**/*.html', '!views/**/_*.html'], cwd: dir, ignore: ['**/skip/**'] });

    names.forEach((name) => save(dir, name));
    await pass();

    assert.deepStrictEqual(batches, [['change views/.b.html', 'change views/a.html', 'change views/deep/c.html']]);
  });

  test('a node_modules or a .git inside a watched folder is never told, nor looked at', async (t) => {
    const dir = oldTree({ 'page.html': 'one', 'node_modules/pkg/index.js': 'one', '.git/index': 'one' });
    const system = silentWatch(t);
    const pass = ownClock(t);
    const looked = looksFrom(t);
    const { batches } = watched(t, dir);

    for (const name of ['page.html', 'node_modules/pkg/index.js', '.git/index']) {
      save(dir, name);
      system.tell(path.join(dir, name));
    }
    await pass();

    assert.deepStrictEqual(batches, [['change page.html']]);
    assert.ok(looked.includes(path.join(dir, 'page.html')), 'the looks were seen');
    assert.deepStrictEqual(looked.filter((file) => ['node_modules', '.git'].some((name) => file.startsWith(path.join(dir, name, path.sep)))), []);
  });

  // An installed omega does not change; a linked checkout does, and it is reached through a node_modules too
  test('a folder whose real place is inside a node_modules gets no look, only the system\'s word, and one linked from there is looked at', async (t) => {
    const checkout = oldTree({ 'theme/main.scss': 'one' });
    const dir = age(writeLinkedTree({ 'node_modules/installed/theme/main.scss': 'one' }, 'omega-watch-installed-', { linked: checkout }));
    const [installed, linked] = ['installed', 'linked'].map((name) => path.join(dir, 'node_modules', name, 'theme'));
    const system = silentWatch(t);
    const pass = ownClock(t);
    const told = [];
    watched(t, dir, {
      paths: [installed, linked],
      onChange: (changes) => { told.push(...changes.map(({ file }) => fs.realpathSync(file))); },
    });
    const looked = looksFrom(t);

    save(installed, 'main.scss');
    save(linked, 'main.scss');
    await pass();
    assert.deepStrictEqual(told.splice(0), [path.join(checkout, 'theme', 'main.scss')]);
    assert.deepStrictEqual(looked.filter((file) => file.startsWith(installed)), []);

    system.tell(path.join(installed, 'main.scss'));
    await pass();
    assert.deepStrictEqual(told, [path.join(installed, 'main.scss')]);
  });

  test('of 5,000 files no look goes through more than 2,000: a save is told within three looks, and the next one of that file at the next look', async (t) => {
    const names = Array.from({ length: 5000 }, (_, at) => `${at % 50}/${at}.txt`);
    const dir = oldTree(Object.fromEntries(names.map((name) => [name, 'one'])));
    silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir, { quietMs: 0 });
    const looked = looksFrom(t);
    const look = async () => {
      await pass(LOOK_MS);
      const paths = [...new Set(looked.splice(0))];
      assert.ok(paths.length > 0 && paths.length <= 2000, `one look went through ${paths.length} files and folders`);
      return paths;
    };

    // Just looked at, so the other files' turns all come first
    const saved = path.relative(dir, (await look()).findLast((file) => file.endsWith('.txt'))).replaceAll(path.sep, '/');
    save(dir, saved);
    for (let looks = 0; looks < 3; looks += 1) await look();
    // With no quiet time the batch is out one step later at most
    await pass(STEP_MS);
    assert.deepStrictEqual(batches.splice(0), [[`change ${saved}`]]);

    save(dir, saved, 'again');
    await pass(LOOK_MS);
    assert.deepStrictEqual(batches, [[`change ${saved}`]]);
  });

  test('of 3,000 files one the system names is told ahead of the next look, whatever the last look went through', async (t) => {
    const names = Array.from({ length: 3000 }, (_, at) => `${at % 50}/${at}.txt`);
    const dir = oldTree(Object.fromEntries(names.map((name) => [name, 'one'])));
    const system = silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir, { quietMs: 0 });

    // One full look, and the next is LOOK_MS away
    await pass(LOOK_MS);
    save(dir, names[0]);
    system.tell(path.join(dir, names[0]));
    await pass(2 * STEP_MS);

    assert.deepStrictEqual(batches, [[`change ${names[0]}`]]);
  });

  test('two watches of one folder are both told, and one look reads each file once', async (t) => {
    const names = ['page.html', 'other.html'];
    const dir = oldTree(Object.fromEntries(names.map((name) => [name, 'one'])));
    silentWatch(t);
    const pass = ownClock(t);
    const [first, second] = [watched(t, dir), watched(t, dir)];
    const looked = looksFrom(t);

    await pass(LOOK_MS);
    assert.deepStrictEqual(looked.filter((file) => file.endsWith('.html')).sort(), names.map((name) => path.join(dir, name)).sort());

    save(dir, 'page.html');
    await pass();
    assert.deepStrictEqual([first.batches, second.batches], [[['change page.html']], [['change page.html']]]);
  });

  // The one that names the path looks at it first, and the other finds it in its folder after that
  for (const [when, opensThird] of Object.entries({ 'once it is there': false, 'though a third watch opens on the folder in between': true })) {
    test(`what one watch names and another finds in its folder is told to both ${when}: a file, and a folder with one`, async (t) => {
      const src = oldTree({ 'page.html': 'one' });
      const system = silentWatch(t);
      const pass = ownClock(t);
      const [folder, file, outer] = [path.join(src, 'later'), path.join(src, 'one.html'), src].map((paths) => watched(t, src, { paths }));

      fs.mkdirSync(path.join(src, 'later'));
      save(src, 'later/two.html');
      save(src, 'one.html');
      // The system names the two alone, so the folder they stand in still waits for its look
      for (const name of ['later', 'one.html']) system.tell(path.join(src, name), 'rename');
      await setImmediate();
      const third = opensThird ? watched(t, src) : undefined;
      await pass();

      assert.deepStrictEqual([folder.batches, file.batches, outer.batches], [[['add later/two.html']], [['add one.html']], [['add later/two.html', 'add one.html']]]);
      assert.deepStrictEqual(third?.batches ?? [], []);
    });
  }
});

describe('watchFiles: how it stops', () => {
  test('close() drops what was not told yet', async (t) => {
    const dir = oldTree({ 'page.html': 'one' });
    const system = silentWatch(t);
    const pass = ownClock(t);
    const { watch, batches } = watched(t, dir);

    save(dir, 'page.html');
    system.tell(path.join(dir, 'page.html'));
    await pass(STEP_MS);
    await watch.close();
    await pass();

    assert.deepStrictEqual(batches, []);
  });

  test('close() answers once a running onChange has ended, and nothing is told after it', async (t) => {
    const dir = oldTree({ 'page.html': 'one', 'other.html': 'one' });
    silentWatch(t);
    const pass = ownClock(t);
    const running = Promise.withResolvers();
    t.after(running.resolve);
    const { watch, batches } = watched(t, dir, { onChange: () => running.promise });
    save(dir, 'page.html');
    await pass();
    save(dir, 'other.html');
    await pass();

    let answered = false;
    const closed = watch.close().then(() => { answered = true; });
    await pass();
    assert.strictEqual(answered, false, 'onChange is still running');

    running.resolve();
    await closed;
    await pass();
    assert.deepStrictEqual(batches, [['change page.html']]);
  });

  /** A program whose only work is one open watch: it says `open` once that is, and `told` for each batch. */
  const program = (dir, holds) => ['-e', `
    require(${JSON.stringify(WATCH)}).watchFiles({ paths: ${JSON.stringify(dir)}, ${holds ? 'holds: true, ' : ''}onChange: () => console.log('told') });
    console.log('open');
  `];

  test('a process with nothing but an open watch ends by itself', () => {
    const { status, timedOut, output } = run(process.execPath, program(oldTree({ 'page.html': 'one' }), false));

    assert.deepStrictEqual({ status, timedOut, output }, { status: 0, timedOut: false, output: 'open\n' });
  });

  test('a watch that `holds` keeps its process running, and telling', async (t) => {
    const dir = oldTree({ 'page.html': 'one' });
    const child = start(process.execPath, program(dir, true));
    t.after(() => child.end('SIGKILL'));
    await t.waitFor(() => assert.strictEqual(child.output(), 'open\n'), { timeout: SPAWN_TIMEOUT });

    save(dir, 'page.html');
    await t.waitFor(() => assert.strictEqual(child.output(), 'open\ntold\n'), { timeout: SPAWN_TIMEOUT });
  });
});

describe('watchFiles: a system that gives no watch', () => {
  test('a save is told though the system\'s watch cannot start', async (t) => {
    const dir = oldTree({ 'page.html': 'one' });
    t.mock.method(fs, 'watch', () => {
      throw Object.assign(new Error('EMFILE: too many open files, watch'), { code: 'EMFILE' });
    });
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    save(dir, 'page.html');
    await pass();

    assert.deepStrictEqual(batches, [['change page.html']]);
  });

  test('a save is told though the system\'s watch broke off', async (t) => {
    const dir = oldTree({ 'page.html': 'one' });
    const system = silentWatch(t);
    const pass = ownClock(t);
    const { batches } = watched(t, dir);

    system.breakOff();
    save(dir, 'page.html');
    await pass();

    assert.deepStrictEqual(batches, [['change page.html']]);
  });
});
