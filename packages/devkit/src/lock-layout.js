/**
 * lock-layout: where the packages of a lock stand, and the part of one a folder needs, laid
 * out as a tree of its own. Every key here is npm's own: a path from the lock's root.
 *
 * In that tree each package finds the one it finds in the lock, peers included. A folder holds
 * what its own package finds there, so the top holds what the folder itself finds; any other goes
 * under the package that asks for it, and a peer beside that one, never inside it.
 */

/** The lock key of `name` installed right in `folder`, itself a lock key ('' for the root). */
const slotIn = (folder, name) => `${folder ? `${folder}/` : ''}node_modules/${name}`;

/** The folder a package stands in: the package it is nested under, or '' for the top. */
const folderOf = (place) => place.slice(0, Math.max(0, place.lastIndexOf('/node_modules/')));

/** Whether a lock key is a folder with a manifest of the project's own, the root's ('') or a member's, and no installed package. */
const isManifest = (key) => !key.split('/').includes('node_modules');

/** A lock key and every folder above it up to the root: the order Node looks for a package in. */
function foldersUp(key) {
  const parts = key ? key.split('/') : [];
  return [...parts.map((part, index) => parts.slice(0, parts.length - index).join('/')), ''];
}

/**
 * The lock entry Node would find for `name`, asked for from `where`: the nearest one, from
 * that folder's own copy up to the hoisted one at the root.
 *
 * @param {object} packages - The lock's `packages` map.
 * @param {string} where - The asking folder's lock key: a manifest's dir, or a package's place ('' for the root).
 * @param {string} name - The dependency name.
 * @returns {string|null} The lock key, or null when no folder on the way up holds one.
 */
function lockKeyFor(packages, where, name) {
  return foldersUp(where).map((folder) => slotIn(folder, name)).find((key) => packages[key]) || null;
}

/** `lockKeyFor`, with null for a link too: it leads out of the lock. */
function packageFrom(packages, where, name) {
  const key = lockKeyFor(packages, where, name);
  return key && !packages[key].link ? key : null;
}

/**
 * What a manifest, or a lock entry, asks for: the packages it needs, and the peers it finds
 * beside or above it. npm installs an optional peer only where something else needs it.
 *
 * @param {object} pkg - The manifest or the lock entry.
 * @returns {{ needs: string[], peers: Array<{ name: string, optional: boolean }> }}
 */
function askedBy({ dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta }) {
  const needs = Object.keys({ ...dependencies, ...optionalDependencies });
  const peers = Object.keys(peerDependencies || {})
    .filter((name) => !needs.includes(name))
    .map((name) => ({ name, optional: Boolean(peerDependenciesMeta?.[name]?.optional) }));

  return { needs, peers };
}

/**
 * Lay the packages out once, with what is known so far about which go beside their asker.
 *
 * @param {object} options - `packages`, `at` and `needs`, as partOf takes them, and:
 * @param {Map<string, Array<{ name: string, key: string }>>} options.beside - By key, the packages one finds beside it as it does its peers.
 * @returns {{ placed: Map<string, string>, clash: { owner: string, need: object }|null }} Each place with its key in the lock, and the first package `beside` lacks.
 */
function layOut({ packages, at, needs, beside }) {
  const placed = new Map([['', at]]);
  const askers = new Map();
  // The key a free place waits for: a package standing in that folder looks for a peer there
  const kept = new Map();
  let grew = false;
  let clash = null;

  const isSame = (one, other) => one === other || Boolean(one && other && packages[one].version === packages[other].version);

  const peersOf = (key) => [
    ...askedBy(packages[key]).peers.map((peer) => ({ ...peer, key: packageFrom(packages, key, peer.name) })).filter((peer) => peer.key || peer.optional),
    ...(beside.get(key) || []),
  ];
  const peerOf = (folder, name) => folder && peersOf(placed.get(folder)).find((peer) => peer.name === name);

  // The package placed so far that a folder sees under a name
  const seenFrom = (folder, name) => foldersUp(folder).map((each) => placed.get(slotIn(each, name))).find(Boolean);

  // The package a folder holds under a name, or would hold
  const heldBy = (folder, name) => {
    const slot = slotIn(folder, name);
    if (placed.has(slot)) return placed.get(slot);
    return kept.has(slot) ? kept.get(slot) : packageFrom(packages, placed.get(folder), name);
  };

  // Whether a package finds its own peers from a folder, and they theirs
  const fits = (folder, key, seen = new Set()) => seen.has(key) || (seen.add(key) && peersOf(key).every((peer) => {
    const held = heldBy(folder, peer.name);
    return isSame(held, peer.key) ? peer.optional || fits(folder, held, seen) : peer.optional && !held;
  }));

  // Move a package whose peers cannot stand in its folder up beside that folder's own package:
  // false where that did not help, or from the top, which nothing stands above
  const lift = (place) => {
    const folder = folderOf(place);
    const owner = placed.get(folder);
    const need = { name: place.split('node_modules/').at(-1), key: placed.get(place) };
    if (!folder || beside.get(owner)?.some((each) => each.key === need.key)) return false;

    clash ||= { owner, need };
    return true;
  };

  const ask = ({ folder, name, key, asker }) => {
    const own = slotIn(folder, name);
    const isNeed = asker === folder;
    let place = null;

    for (const above of foldersUp(folder).filter((each) => placed.has(each))) {
      const held = placed.get(slotIn(above, name));
      // A need keeps a copy of its own where the lock has one; nowhere else do two of one version matter
      if (held && (isNeed && above !== folder ? held === key : isSame(held, key))) return;
      if (held) break;
      if (!peerOf(above, name) && heldBy(above, name) === key && fits(above, key)) place = slotIn(above, name);
    }

    // Where no tree can give both, a need stands with a peer it cannot have: npm keeps its version then
    if (!place && placed.has(own)) {
      // The folder's own package keeps the one it finds in the lock; the other came with its asker
      const isOwn = packageFrom(packages, placed.get(folder), name) === key;
      if (lift(isOwn ? askers.get(own) : asker) || !isNeed) return;
    } else if (!place && peerOf(folder, name)) {
      // npm refuses a peer inside the package it is a peer of, so it goes where that one's peers go
      if (isSame(peerOf(folder, name).key, key)) ask({ folder: folderOf(folder), name, key, asker: folder });
      else lift(asker);
      if (!isNeed || isSame(seenFrom(folder, name), key)) return;
    }
    // Two packages that need each other would nest under themselves without end
    if (foldersUp(folder).some((each) => placed.get(each) === key)) return;

    grew = true;
    placed.set(place || own, key);
    askers.set(place || own, asker);
    for (const peer of peersOf(key)) {
      const slot = slotIn(folderOf(place || own), peer.name);
      if (!kept.has(slot)) kept.set(slot, peer.key);
    }
  };

  const askNeeds = (place, names) => names.forEach((name) => {
    const key = packageFrom(packages, placed.get(place), name);
    if (key) ask({ folder: place, name, key, asker: place });
  });
  const askPeers = (place, key) => peersOf(key).forEach((peer) => {
    const folder = folderOf(place);
    if (peer.key && (!peer.optional || seenFrom(folder, peer.name))) ask({ folder, name: peer.name, key: peer.key, asker: place });
  });

  // The folder's own needs take the top first, then all their peers. A Map is walked in the order it
  // fills, new places included, and a late one can hide a package from another: until none is added.
  askNeeds('', needs);
  for (const [place, key] of placed) if (place) askPeers(place, key);
  while (grew) {
    grew = false;
    for (const [place, key] of placed) {
      if (place) askPeers(place, key);
      askNeeds(place, place ? askedBy(packages[key]).needs : needs);
    }
  }

  return { placed, clash };
}

/**
 * The part of a lock a folder needs, as the tree of a lock of its own.
 *
 * @param {object} options
 * @param {object} options.packages - The lock's `packages` map.
 * @param {string} options.at - The folder, as the lock spells it.
 * @param {string[]} options.needs - The packages it needs.
 * @returns {Map<string, string>} Each place in the new tree, '' first, with its key in the lock.
 */
function partOf({ packages, at, needs }) {
  const beside = new Map();

  // Each clash puts one package more beside another, and there are only so many of both
  for (;;) {
    const { placed, clash } = layOut({ packages, at, needs, beside });
    if (!clash) return placed;
    beside.set(clash.owner, [...(beside.get(clash.owner) || []), clash.need]);
  }
}

module.exports = { isManifest, lockKeyFor, packageFrom, askedBy, partOf };
