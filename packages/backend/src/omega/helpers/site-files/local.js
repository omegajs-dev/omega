/**
 * A website's files on this computer: the maker of `files` (index.js) of every backend that
 * is not deployed. It never asks GitHub.
 *
 * It reads the website's own folder and writes to none of it: what a local run writes is a
 * COPY in the folder git ignores (`localContentDir()`), at the same path, and a copy is read
 * in the place of the file it copies. `omega dev` shows it.
 */
const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const { createHash } = require('node:crypto');
const jetpack = require('fs-jetpack');
const { findBrandRoot, localContentDir } = require('@omega.js/config');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { isInside, realPath } = require('@omega.js/devkit/typed-path');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { assertUnchanged } = require('./changed-meanwhile.js');

// What a website's folder holds and its repo never does: the secrets of a `.env`, and omega's
// own two folders, `.temp/` with the key of the local HTTPS certificate in it. A deployed
// backend could not read them, so a local one does not. The name comes in small letters
const isOutOfRepo = (name) => ['.omega', '.temp', ENV_FILE].includes(name) || name.startsWith(`${ENV_FILE}.`);

// The sha git gives a file, as GitHub answers it
function shaOf(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

// Whether a link stands at a place, one that leads nowhere too
function isLink(place) {
  try {
    return fs.lstatSync(place).isSymbolicLink();
  } catch {
    return false;
  }
}

// Whether a place stands in a folder once its links are followed. One that is not there yet is
// told by the nearest folder above it that is, and a link that leads nowhere stands in none
function staysIn(folder, place) {
  let at = place;

  while (at !== folder && !fs.existsSync(at)) {
    if (isLink(at)) return false;
    at = path.dirname(at);
  }

  return isInside(realPath(folder), realPath(at));
}

/**
 * The website's files on this computer.
 *
 * @param {object} ctx - The request's context.
 * @param {{ target: { path: string } }} request - The web target, as resolveWebTarget() answers it.
 * @returns {object} `files`, as index.js describes it.
 * @throws {Error} A `code: 500` error for a backend with no brand folder above it.
 */
function localFiles(ctx, { target }) {
  const brandRoot = findBrandRoot(ctx.omega.cwd);

  if (!brandRoot) {
    throw errorWithCode('No brand folder above this backend: a local run keeps a website\'s files in it', 500);
  }

  const site = path.join(brandRoot, target.path);
  const copies = localContentDir(site);
  // Keeps the copies out of git, so it is itself no copy of the website's file of that name,
  // however its letters are spelled: a Mac's disk takes `.GITIGNORE` for the same file
  const ignoreFile = path.join(copies, '.gitignore');
  const isIgnoreFile = (copy) => copy.toLowerCase() === ignoreFile.toLowerCase();

  // Where a path of the repo lies: the website's own file, and the copy a local run made of it
  const placesOf = (repoPath) => {
    const own = path.resolve(brandRoot, repoPath);
    const copy = path.resolve(copies, path.relative(site, own));

    // A `..` gets here from one caller alone: the public read of a post, which looks for its
    // picture in a folder named by the `id` the post's own front matter holds
    if (repoPath.split('/').includes('..') || !staysIn(site, own) || !staysIn(site, copy)) {
      throw errorWithCode(`Invalid path: it must stay inside ${target.path}`, 400);
    }

    return { own, copy };
  };

  // The place a path is read from, the copy first. Undefined for one that is not there
  const foundAt = (repoPath) => {
    const { own, copy } = placesOf(repoPath);
    const isInRepo = !path.relative(site, own).toLowerCase().split(path.sep).some(isOutOfRepo);

    return [!isIgnoreFile(copy) && copy, isInRepo && own].find((place) => place && fs.existsSync(place));
  };

  // The path in the repo of each file one place of a folder holds. A link is left out
  const pathsIn = (folder, place, nested) => {
    if (!fs.existsSync(place) || !fs.statSync(place).isDirectory()) {
      return [];
    }

    return fs.readdirSync(place, { recursive: nested, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(place, path.join(entry.parentPath, entry.name)))
      .map((file) => `${folder}/${file.replaceAll(path.sep, '/')}`);
  };

  const list = async (folder, { nested = true } = {}) => {
    const { own, copy } = placesOf(folder);
    const paths = new Set([own, copy].flatMap((place) => pathsIn(folder, place, nested)));
    const files = [];

    for (const file of [...paths].sort()) {
      const place = foundAt(file);
      if (place) files.push({ path: file, sha: shaOf(fs.readFileSync(place)) });
    }

    return { files, truncated: false };
  };

  const read = async (repoPath) => {
    const place = foundAt(repoPath);

    if (!place) {
      return null;
    }

    if (!fs.statSync(place).isFile()) {
      return { sha: null, size: null, bytes: null };
    }

    const bytes = fs.readFileSync(place);

    return { sha: shaOf(bytes), size: bytes.length, bytes };
  };

  const texts = async (files) => {
    const found = new Map();

    for (const { path: repoPath, sha } of files) {
      const file = await read(repoPath);

      // A missing file must never read as one with nothing in it
      if (!file) throw new Error(`No file at ${repoPath}`);

      found.set(sha, isUtf8(file.bytes) ? file.bytes.toString() : '');
    }

    return found;
  };

  // The one place a `pick` is asked of
  const here = { name: 'this computer', list, texts };

  // Take the copies of these files away, and each folder that leaves empty
  const removeCopies = (paths) => {
    for (const { copy } of paths.map(placesOf)) {
      jetpack.remove(copy);

      const folder = path.dirname(copy);
      if (jetpack.list(folder)?.length === 0) jetpack.remove(folder);
    }
  };

  const write = async (files, message, { pick = () => [] } = {}) => {
    // Everything is checked before the first file is written. One with no bytes is here already
    const fresh = files.filter((file) => file.bytes);
    const writes = fresh.map(({ path: repoPath, bytes }) => ({ copy: placesOf(repoPath).copy, bytes }));

    if (writes.some(({ copy }) => isIgnoreFile(copy))) {
      throw errorWithCode('Not written: a local run needs the .gitignore of its copies to stay as it is', 400);
    }

    const gone = await pick(here);

    for (const { path: repoPath, sha } of fresh.filter((file) => file.sha)) {
      assertUnchanged(sha, (await read(repoPath))?.sha);
    }

    if (gone === null) {
      return { local: true };
    }

    jetpack.write(ignoreFile, '*\n');
    writes.forEach(({ copy, bytes }) => jetpack.write(copy, bytes));
    removeCopies(gone);
    ctx.log(`siteFiles(): ${files.at(-1).path} written on this computer, in ${copies}, and ${gone.length} copies removed`);

    return { local: true };
  };

  const remove = async ({ pick }) => {
    const [named, ...beside] = await pick(here);

    if (!named) {
      return false;
    }

    if (fs.existsSync(placesOf(named).own)) {
      throw new Error(`Not deleted: only a deployed backend changes a website's own files, and ${named} is one`);
    }

    jetpack.remove(placesOf(named).copy);
    removeCopies(beside);
    ctx.log(`siteFiles(): ${named} and ${beside.length} files beside it removed from ${copies}`);

    return true;
  };

  // Nothing is built: `omega dev` shows a copy by itself
  return { local: true, list, texts, read, write, remove, publish: async () => ({}) };
}

module.exports = localFiles;
