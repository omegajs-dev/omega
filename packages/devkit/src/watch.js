/**
 * The one file watcher of omega. A file changed when its own time, size or number on the
 * disk differs from the one last told. The system's word (`fs.watch`) is only a reason to
 * look sooner: a busy machine drops some words and brings others late, so every watched
 * file is also looked at about twice a second, by one timer, once for all open watches.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Minimatch } = require('minimatch');
const { isGlob, isInside, realPath } = require('./typed-path.js');

const LOOK_MS = 500;
// The files and folders one look goes through; a bigger tree is gone through in turns
const LOOK_MAX = 2000;
// How long what changed is looked at first, ahead of the turns
const RECENT_MS = 60000;
// Never entered inside a watched folder
const CLOSED = new Set(['node_modules', '.git']);

// Every file and folder some open watch holds, by its absolute path
const nodes = new Map();
const open = new Set();
// What the next look takes first: named by the system, or just found
const named = new Set();
const recent = new Map();
let turn = nodes.values();
let ticking = null;
let soon = null;
let round = 0;
// What the look, the word or the flush at work has looked at: each starts its own count
let spent = 0;
let taking = false;

// A file that cannot be read now, one being replaced on Windows say, reads as gone until the next look
function statOf(file) {
  try {
    return fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function entriesOf(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

const same = (a, b) => a?.mtimeMs === b?.mtimeMs && a?.size === b?.size && a?.ino === b?.ino;
const isRoot = (node) => [...node.watches.values()].includes(true);

/**
 * One path or glob of a watch: the folder it starts from, and what it asks of a name below it.
 * @param {string} pattern - A file, a folder or a glob, relative to `cwd` or absolute.
 * @param {string} cwd - The folder a relative one starts from.
 * @returns {{ base: string, rest: Minimatch|null, anywhere: boolean }} `rest` is null for a plain path,
 *   which stands for itself and all below it; `anywhere` for a glob that names no folder.
 */
function readPattern(pattern, cwd) {
  const parts = pattern.replaceAll(path.sep, '/').split('/');
  const pathTo = (end) => path.resolve(cwd, `${parts.slice(0, end).join('/')}${end < parts.length ? '/' : ''}`);
  // A folder on the disk whose own name holds a glob character is that folder
  const at = parts.findIndex((part, i) => isGlob(part) && !fs.existsSync(pathTo(i + 1)));
  if (at < 0) return { base: path.resolve(cwd, pattern), rest: null, anywhere: false };

  const base = at === 0 ? path.resolve(cwd) : pathTo(at);
  return { base, rest: new Minimatch(parts.slice(at).join('/'), { dot: true }), anywhere: parts[at] === '**' && base === path.resolve(cwd) };
}

// Whether a pattern takes a file, or for `partial` a folder that may hold one it takes
function covers({ base, rest, anywhere }, file, partial = false) {
  const inside = isInside(base, file);
  if (!rest) return inside;
  if (!inside && !anywhere) return false;
  const name = inside ? path.relative(base, file) : file.slice(path.parse(file).root.length);
  return rest.match(name.replaceAll(path.sep, '/'), partial);
}

/**
 * Hold a file or folder for some watches, and look at it next when one of them asks for more or is new to it.
 * @param {string} file - Its absolute path.
 * @param {{ isFolder: boolean, asleep: boolean }} kind - `asleep`: installed from npm, so only the system's word leads there.
 * @param {object[]} watches - Who holds it.
 * @param {boolean} [root] - Whether they named it themselves, so it stays held while it is gone.
 * @returns {object} The node.
 */
function hold(file, { isFolder, asleep }, watches, root = false) {
  if (!nodes.has(file)) nodes.set(file, { file, isFolder, asleep, mark: undefined, fresh: true, round: 0, watches: new Map(), children: new Set(), system: null });
  const node = nodes.get(file);
  for (const watch of watches) {
    const isNew = !node.watches.has(watch);
    if (taking || isNew) {
      node.fresh = true;
      named.add(node);
    }
    node.watches.set(watch, root || node.watches.get(watch) || false);
    // Another watch looked at the file before, so no look will find it changed for this one
    if (isNew && node.mark && !node.isFolder) watch.changed(file);
  }
  return node;
}

// Let go of a node no watch holds, and of the system's handle no watch asked for
function release(node) {
  if (node.system && !isRoot(node)) {
    node.system.close();
    node.system = null;
  }
  if (node.watches.size > 0) return;
  nodes.delete(node.file);
  named.delete(node);
  recent.delete(node);
}

// A file or folder its own folder lists no more: every watch hears of each file, and keeps what it named itself
function drop(node) {
  for (const [watch, root] of node.watches) {
    if (root) continue;
    node.watches.delete(watch);
    if (!node.isFolder) watch.changed(node.file);
  }
  if (node.watches.size > 0) {
    named.add(node);
    return;
  }
  release(node);
  for (const file of node.children) if (nodes.has(file)) drop(nodes.get(file));
}

// Whether a folder stands in the one a link leads to, which would be walked without end
function standsIn(folder, ino) {
  const up = nodes.get(path.dirname(folder.file));
  return folder.mark?.ino === ino || Boolean(up && up !== folder && standsIn(up, ino));
}

// Read what a folder holds now: the new is held and looked at, the missing dropped
function list(folder) {
  const found = new Set();
  for (const entry of entriesOf(folder.file)) {
    const file = path.join(folder.file, entry.name);
    const linked = entry.isSymbolicLink() ? statOf(file) : undefined;
    const isFolder = (linked || entry).isDirectory();
    if (isFolder && (CLOSED.has(entry.name) || (linked && standsIn(folder, linked.ino)))) continue;
    const watches = [...folder.watches.keys()].filter((watch) => watch.wants(file, isFolder));
    if (watches.length === 0) continue;
    found.add(file);
    hold(file, { isFolder, asleep: folder.asleep }, watches);
  }
  for (const file of folder.children) if (!found.has(file) && nodes.has(file)) drop(nodes.get(file));
  folder.children = found;
}

/**
 * Hear the system on a path a watch named: a folder with all below it, or, for a file and for what is
 * not there, the folder it stands in, where a replaced file is heard too. Where the system's watch
 * cannot start or breaks off, the looks go on alone.
 * @param {object} node - The node of that path.
 */
function listen(node) {
  node.system?.close();
  node.system = null;
  const recursive = node.isFolder && Boolean(node.mark);
  const dir = recursive ? node.file : path.dirname(node.file);
  try {
    const system = fs.watch(dir, { recursive, persistent: false }, (event, name) => {
      if (name && (recursive || name === path.basename(node.file))) heard(path.join(dir, name));
    });
    system.on('error', () => system.close());
    node.system = system;
  } catch {
    node.system = null;
  }
}

// The node of a path, or of the nearest folder above it that is held
function nearest(file) {
  if (nodes.has(file)) return nodes.get(file);
  const up = path.dirname(file);
  return up === file ? undefined : nearest(up);
}

function heard(file) {
  const node = nearest(file);
  if (!node) return;
  // A name nobody holds: its folder is listed again whatever its mark says, since some disks
  // stamp a folder in steps of some ms, and a second file of one step leaves the mark as it was
  if (node.file !== file) node.fresh = true;
  named.add(node);
  soon ??= setImmediate(() => {
    soon = null;
    spent = 0;
    drain();
  });
}

/**
 * Look at one file or folder. A folder's own time moves when an entry comes, goes or is replaced,
 * and not when one is written, so it is listed again only then, or when it is `fresh`.
 * @param {object} node - What to look at.
 */
function check(node) {
  spent += 1;
  node.round = round;
  const stat = statOf(node.file);
  // A watch new to it has not listed the folder that another one looked at before
  const unlisted = node.fresh && node.isFolder;
  node.fresh = false;
  if (same(stat, node.mark) && !unlisted) return;

  const mark = stat && { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, ctimeMs: stat.ctimeMs, birthtimeMs: stat.birthtimeMs };
  const was = node.mark;
  const wasFolder = node.isFolder;
  node.mark = mark;
  // A gone folder stays one: its return is a folder's
  if (stat) node.isFolder = stat.isDirectory();
  if (!taking) recent.set(node, Date.now());
  if (was?.ino !== mark?.ino && (node.isFolder || !node.system) && isRoot(node)) listen(node);
  if (wasFolder || node.isFolder) list(node);
  // A file, a file that became a folder, or a named folder that is back, for the files that waited for it
  const told = !node.isFolder || (was ? !wasFolder : wasFolder && isRoot(node));
  if (told) for (const watch of node.watches.keys()) watch.changed(node.file);
}

// Look at what was named, and at what that finds
function drain(max = LOOK_MAX) {
  for (const node of named) {
    if (spent >= max) return;
    named.delete(node);
    check(node);
  }
}

function look() {
  round += 1;
  spent = 0;
  const visit = (node) => {
    if (node.round !== round && !node.asleep) check(node);
  };

  drain();
  // Half the look at most, so a whole folder copied in leaves the others their turn
  for (const [node, at] of recent) {
    if (Date.now() - at > RECENT_MS) recent.delete(node);
    else if (spent < LOOK_MAX / 2) visit(node);
  }
  for (let left = nodes.size; left > 0 && spent < LOOK_MAX; left -= 1) {
    let next = turn.next();
    if (next.done) {
      turn = nodes.values();
      next = turn.next();
    }
    if (!next.done) visit(next.value);
  }
  drain();
}

// One timer for the process, while a watch is open; it holds the process only for a watch that asks to
function keepLooking() {
  if (open.size === 0) {
    clearInterval(ticking);
    ticking = null;
    return;
  }
  ticking ??= setInterval(look, LOOK_MS);
  if ([...open].some((watch) => watch.holds)) ticking.ref();
  else ticking.unref();
}

/**
 * Watch files, and tell what changed in batches. What is on the disk at the call is what the caller has.
 * @param {object} options - Beside the keys below, `holds`: whether an open watch keeps the process running (default: no).
 * @param {string|string[]} options.paths - Files, whole folders and globs, there or not yet. One with `!` in front takes files out.
 *   A relative one starts from `cwd` (default: the process's).
 * @param {string|string[]} [options.ignore] - More globs to leave out.
 * @param {number} [options.since] - When the caller began to read what it has now, in ms: a file saved from then on is told.
 * @param {number} [options.quietMs] - How long the files must stand still before a batch goes out.
 * @param {function} options.onChange - `(changes) => void|Promise`, `[{ file, event }]` with `add`, `change` or `unlink`; one batch at a time.
 * @returns {{ add: function, poke: function, close: function }} `add(paths)` watches more, read since the running `onChange` began, else at the call;
 *   `poke(file, event)` tells a change with no look; `close()` drops what was not told and answers once a running `onChange` has ended.
 */
function watchFiles({ paths, cwd = process.cwd(), ignore = [], since = Infinity, quietMs = 250, holds = false, onChange }) {
  const asked = new Set();
  const wanted = [];
  const unwanted = [].concat(ignore).map((pattern) => readPattern(pattern, cwd));
  // The mark of each file as last told, and the files to tell, each with the event it was poked with
  const told = new Map();
  const pending = new Map();
  let timer = null;
  let running = null;
  let began = Infinity;
  let closed = false;

  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, quietMs);
    timer.unref();
  };
  const watch = {
    holds,
    wants: (file, isFolder) => !unwanted.some((pattern) => covers(pattern, file)) && wanted.some((pattern) => covers(pattern, file, isFolder)),
    changed(file) {
      if (!pending.has(file)) pending.set(file, null);
      arm();
    },
  };

  // Whether the watched folder a file stood in is itself gone: it is waited for, and nothing is told meanwhile
  const isAway = (file) => {
    const folders = wanted.map(({ base }) => nodes.get(base)).filter((node) => node.isFolder && isInside(node.file, file));
    return folders.length > 0 && folders.every((node) => !node.mark);
  };

  function flush() {
    timer = null;
    if (running) return;
    if (quietMs > 0) {
      const stirred = [...pending].filter(([, poked]) => !poked).map(([file]) => nearest(file));
      for (const node of new Set(stirred)) if (node) check(node);
      spent = 0;
      drain();
      // One of them moved again, or more was just found than one look takes
      if (named.size > 0) arm();
      if (timer) return;
    }

    const changes = [];
    for (const [file, poked] of pending) {
      const node = nodes.get(file);
      const now = node?.isFolder ? undefined : node?.mark;
      const was = told.get(file);
      if (was && !now && !poked && isAway(file)) continue;
      pending.delete(file);
      if (now) told.set(file, now);
      else told.delete(file);
      if (poked || !same(was, now)) changes.push({ file, event: poked || (!was ? 'add' : now ? 'change' : 'unlink') });
    }
    if (changes.length > 0) running = tell(changes);
  }

  // An error of `onChange` is the caller's own: nothing here catches it
  async function tell(changes) {
    began = Date.now();
    try {
      await onChange(changes);
    } finally {
      began = Infinity;
      running = null;
      if (pending.size > 0) arm();
    }
  }

  // Hold more paths. A file only they take is the caller's own, unless it was saved or put there from
  // `from` on; one an earlier path takes as well is told as every new file is.
  function take(more, from) {
    const patterns = [].concat(more).filter((pattern) => !asked.has(pattern));
    if (patterns.length === 0) return;
    for (const pattern of patterns) asked.add(pattern);
    unwanted.push(...patterns.filter((pattern) => pattern.startsWith('!')).map((pattern) => readPattern(pattern.slice(1), cwd)));
    const found = patterns.filter((pattern) => !pattern.startsWith('!')).map((pattern) => readPattern(pattern, cwd));
    const earlier = [...wanted];
    wanted.push(...found);

    taking = true;
    const roots = found.map(({ base }) => hold(base, { isFolder: false, asleep: realPath(base).split(path.sep).includes('node_modules') }, [watch], true));
    drain(Infinity);
    taking = false;
    for (const node of roots) if (!node.system) listen(node);

    for (const { file, mark, isFolder, watches } of nodes.values()) {
      if (!watches.has(watch) || isFolder || !mark || told.has(file) || pending.get(file)) continue;
      const isNew = earlier.some((pattern) => covers(pattern, file));
      // The entry's own time too: a copy may carry the time of its source
      if (!isNew && Math.max(mark.mtimeMs, mark.ctimeMs) < from) {
        told.set(file, mark);
        pending.delete(file);
        continue;
      }
      // Written since, and there before: an empty mark differs from every one, so it is told as a change
      if (!isNew && mark.mtimeMs >= from && mark.birthtimeMs < from) told.set(file, {});
      watch.changed(file);
    }
  }

  open.add(watch);
  take(paths, since);
  keepLooking();

  return {
    add(more) {
      if (!closed) take(more, began);
    },
    poke(file, event) {
      if (closed) return;
      pending.set(path.resolve(cwd, file), event);
      arm();
    },
    async close() {
      closed = true;
      clearTimeout(timer);
      pending.clear();
      open.delete(watch);
      for (const node of nodes.values()) if (node.watches.delete(watch)) release(node);
      keepLooking();
      await running;
    },
  };
}

module.exports = { watchFiles, LOOK_MS, LOOK_MAX };
