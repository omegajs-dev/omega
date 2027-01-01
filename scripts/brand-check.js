/**
 * After each commit of omega that workkit makes, every brand of this computer is checked for all
 * it changed. It ends with 1 while one is open, and changes no brand. docs/shared/local-dev.md
 * says how a red run is worked off. `--leave` ends with a later note that finds something in the
 * brand, and `--later` holds over every commit until `--now`.
 *
 *   node scripts/brand-check.js [<brand>]
 *   node scripts/brand-check.js --done <brand> "<what was done>"
 *   node scripts/brand-check.js --leave <brand> "<why it stays as it is>"
 *   node scripts/brand-check.js --later <brand> "<why it waits>"
 *   node scripts/brand-check.js --now <brand>
 */

// Libraries
const fs = require('node:fs');
const path = require('node:path');
const { targetType } = require('@omega.js/config');
const { isMonorepoRoot, resolveLinkedMonorepo } = require('@omega.js/devkit/local');
const { isInside } = require('@omega.js/devkit/typed-path');
const { replaceJson } = require('@omega.js/devkit/write-json');
const { registryFile, registryIn, brokenRegistry, liveRoot, resolveCompanyRoot, companyDir, companyCodeDir } = require('../packages/config/src/company.js');
const { discoverTargets, loadBrand } = require('../packages/manager/src/lib/brand.js');
const { registerNotes } = require('../packages/manager/src/lib/breaking-changes.js');
const { resolveFrameworkPackage } = require('../packages/manager/src/lib/framework-bin.js');
const { scanConsumerPages } = require('../packages/web/src/consumer-scan.js');
const { sharedPlaces, shownFrom, buildState, buildCommand } = require('./brand-build.js');
const { git, once, lastShipped, goneWords, goneIn, changedParts, mayChangeValues, changedValues, partsReader } = require('./changed-parts.js');

// Constants
const ROOT = path.join(__dirname, '..');
const NOTES_FILE = 'docs/shared/breaking-changes.md';
// By brand id: `commit`, where it was last done, `why`, the words of its last --done, `left`, the
// commit and the words of a --leave, and `later`, the words of a --later, which --now takes out
const RECORD_FILE = path.join('.omega', 'brand-check.json');

// The tag of omega's first release on npm. A brand with no record is compared with it, for the gone words alone
const FIRST_RELEASE = 'v0.50.0';
// The folders of a target that hold the brand's own code
const CODE_FOLDERS = ['src', 'hooks', 'test'];
// What the manager runs is no target's, so it uses only a part that reaches every kind of target
const NO_TARGET = 'none';

const LOOK_FOR = /^(?:- )?Look for:/;
// The four forms: texts, a look by hand, both, or nothing
const LOOK_LINE = /^- Look for: (?:nothing|by hand, [^`]+|(?:`[^`]{4,}`)(?:, `[^`]{4,}`)*(?:; by hand, [^`]+)?)\.$/;
// Whom the words behind "by hand," ask, by the target they name. Any other words ask every brand
const ASKED_TARGETS = { 'a backend': 'backend', 'a website': 'web', 'a desktop app': 'desktop', 'an extension': 'extension' };
const ONE_TARGET = `(?:${Object.keys(ASKED_TARGETS).join('|')})`;
const ASKED = new RegExp(`^every brand with (${ONE_TARGET}(?:(?:, | or )${ONE_TARGET})*)\\b(.*)$`);
const LONGEST_TEXT = 160;
// A route or a section can lie in many files of one folder
const MOST_FILES = 3;
// History may name an old name, and a line of an env file would print a key
const NEVER_SEARCHED = ['**/CHANGELOG.md', '**/.env', '**/.env.*'];

const COMMAND = 'node scripts/brand-check.js';
const DONE = '--done';
const LEAVE = '--leave';
const LATER = '--later';
const NOW = '--now';
// Each call with the words it takes, null for none
const CALLS = { [DONE]: '<what was done>', [LEAVE]: '<why it stays as it is>', [LATER]: '<why it waits>', [NOW]: null };
const LINK_IT = 'Link it with "npx omega i local", or leave it out.';
const VALUES = 'the defaults, the commands and the fields of the account';

/**
 * The first line of a text: a note's body, or an error's words, which can go on for a whole stack.
 * @param {string} text
 * @returns {string}
 */
function firstLine(text) {
  return text.trimStart().split('\n', 1)[0].trimEnd();
}

/**
 * What a note says to look for.
 * @param {{ heading: string, body: string }} note - One of registerNotes().
 * @returns {{ texts: string[], byHand: string|null }|null} null for a note with no such line;
 *   no text and no words for `Look for: nothing.`
 * @throws {Error} When the line is none of the four forms.
 */
function lookOf(note) {
  const line = firstLine(note.body);
  if (!LOOK_FOR.test(line)) return null;
  if (!LOOK_LINE.test(line)) {
    throw new Error(`"${line}" is none of the four forms the head of ${NOTES_FILE} lists. It stands under: ${note.heading}`);
  }

  const byHand = /[:;] by hand, ([^`]+)\.$/.exec(line);
  return { texts: [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]), byHand: byHand ? byHand[1] : null };
}

/**
 * The notes that are new since an older copy of the file: with a line, and with a heading or a
 * line that did not stand there.
 * @param {object[]} now - registerNotes() of the newer copy.
 * @param {object[]} before - registerNotes() of the older one; none is every note with a line.
 * @returns {object[]} In the order of `now`.
 */
function owedNotes(now, before) {
  const stood = (note) => before.some((old) => old.heading === note.heading && firstLine(old.body) === firstLine(note.body));
  return now.filter((note) => lookOf(note) !== null && !stood(note));
}

/**
 * The kinds of target whose brands the words behind "by hand," ask.
 * @param {string} words
 * @returns {string[]|null} null for every brand, as for `every brand with a backend, or with a
 *   script of its own`, since such a script can stand in any brand.
 */
function typesAsked(words) {
  const [, named, more] = ASKED.exec(words) ?? [];
  if (named === undefined || /,| or /.test(more)) return null;
  return Object.entries(ASKED_TARGETS).filter(([target]) => named.includes(target)).map(([, type]) => type);
}

/**
 * Whether a note asks a brand for a look by hand.
 * @param {object} note - A note with a line.
 * @param {Array<string|null>} types - The kinds of the brand's targets. null is one nobody knows, which can be any.
 * @returns {boolean}
 */
function asksByHand(note, types) {
  const { byHand } = lookOf(note);
  if (byHand === null) return false;

  const asked = typesAsked(byHand);
  return asked === null || types.some((type) => type === null || asked.includes(type));
}

/**
 * Whether a note asks a brand for anything: `Look for: nothing.` does not.
 * @param {object} note - A note with a line.
 * @param {Array<string|null>} types - As asksByHand() takes them.
 * @returns {boolean}
 */
function asks(note, types) {
  return lookOf(note).texts.length > 0 || asksByHand(note, types);
}

/**
 * A commit's id as it is printed.
 * @param {string} sha
 * @returns {string}
 */
function shortOf(sha) {
  return sha.slice(0, 7);
}

/**
 * Every line of a repo that holds one of the texts, in the files git tracks or would track.
 * @param {string} root - The repo's folder.
 * @param {string[]} texts - Each searched as it stands, its capitals too.
 * @param {object} env - Git's environment.
 * @param {string[]} [places] - The paths of the folder that are searched (default: all of it).
 * @returns {{ found: Array<{ file: string, line: number, text: string }>, failure: string|null }}
 *   `text` is the whole line. `failure` is git's own line when it could not search all of the
 *   repo; what it did find stands beside it.
 */
function linesWith(root, texts, env, places = []) {
  if (texts.length === 0) return { found: [], failure: null };

  // -z ends the file name and the line number with a NUL, so a name with a colon reads right. The
  // three --no words win over a person's own git settings
  const words = ['grep', '-n', '-I', '-F', '--untracked', '--no-recurse-submodules', '--no-color', '--no-column', '-z', ...texts.flatMap((text) => ['-e', text])];
  const { status, signal, stdout, fault } = git(root, [...words, '--', ...places, ...NEVER_SEARCHED.map((glob) => `:(exclude,glob)${glob}`)], env);
  // 1 is git's code for a search that found nothing
  const hasEndedWell = status === 0 || status === 1;

  return {
    found: [...stdout.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)].map(([, file, line, text]) => ({ file, line: Number(line), text })),
    failure: fault ?? (hasEndedWell ? null : `git grep ended with ${status ?? signal}`),
  };
}

/**
 * A place as it is printed: its line trimmed and cut.
 * @param {{ file: string, line: number, text: string }} place - One of linesWith().
 * @returns {{ file: string, line: number, text: string }}
 */
function cutPlace({ file, line, text }) {
  return { file, line, text: text.trim().slice(0, LONGEST_TEXT) };
}

/**
 * The brands the check asks: each of the computer's list whose folder is there, but for one
 * inside a copy of omega's repo, which changes in the same commit as omega.
 * @param {object} registry - The computer's list, by brand id.
 * @param {object} record - recordIn().
 * @param {object} env
 * @returns {Array<{ id: string, folder: string }>}
 */
function brandsOf(registry, record, env) {
  return Object.entries(registry)
    .map(([id, line]) => ({ id, folder: liveRoot(line) }))
    .filter(({ folder }) => folder !== null)
    .filter(({ id, folder }) => {
      // It was on this list when it began to wait, and nothing of it is read while it does
      if (isWaiting(record, id)) return true;

      const top = git(folder, ['rev-parse', '--show-toplevel'], env);
      return top.status !== 0 || !isMonorepoRoot(top.stdout.trim());
    });
}

/**
 * Why a call is refused, before anything is written.
 * @param {string[]} argv - The arguments, at least one.
 * @param {Array<{ id: string }>} brands - brandsOf().
 * @param {object} record - recordIn().
 * @returns {string|null} The line that says it, null for a right call.
 */
function refusalOf(argv, brands, record) {
  const ids = brands.map((brand) => brand.id);
  const unknown = (id) => `${id} is no brand this check asks on this computer. It asks ${ids.join(', ') || 'none'}.`;
  const [flag, id, words, ...more] = argv;
  if (!flag.startsWith('-')) {
    if (!ids.includes(flag)) return unknown(flag);
    return argv.length === 1 ? null : `A look at one brand takes its name alone: ${COMMAND} <brand>`;
  }
  if (!Object.hasOwn(CALLS, flag)) return `${flag} is no call of this script. It takes a brand, or one of ${Object.keys(CALLS).join(', ')} with a brand.`;

  const named = argv.filter((word) => ids.includes(word));
  const right = `${COMMAND} ${flag} <brand>${CALLS[flag] === null ? '' : ` "${CALLS[flag]}"`}`;
  if (named.length > 1) return `${flag} takes one brand, and this call names ${named.join(' and ')}: ${right}`;
  if (id === undefined) return `${flag} needs a brand: ${right}`;
  if (!ids.includes(id)) return unknown(id);
  if (flag === NOW) {
    if (words !== undefined) return `${flag} ${id} takes no words: ${right}`;
    return isWaiting(record, id) ? null : `${id} does not wait, so it is checked already.`;
  }
  if (!words || words.trim() === '') return `${flag} ${id} needs its words: ${right}`;
  if (more.length > 0) return `${flag} ${id} takes its words between one pair of quotes: ${right}`;
  return null;
}

/**
 * Which omega a brand runs, when it is not this checkout.
 * @param {string} folder - The brand's folder.
 * @param {string} root - This checkout.
 * @returns {string|null} Its version or its folder; null for this checkout, or no omega.
 */
function otherOmega(folder, root) {
  const linked = resolveLinkedMonorepo(folder);
  if (linked) return linked === fs.realpathSync(root) ? null : `omega from ${linked}`;

  const installed = resolveFrameworkPackage(folder, '@omega.js/manager');
  return installed && `omega ${installed.pkg.version} from npm`;
}

// madeOf() of a brand nothing is asked of
const NOTHING_MADE = { types: [], targets: [], code: [], homes: [], shared: null, unread: [] };

/**
 * What a brand is made of. A custom target runs the brand's own program, so it is in no answer,
 * and a type with no framework yet has nothing to build.
 * @param {string} folder - The brand's folder.
 * @param {object} env
 * @returns {object} `types`, the kinds of its targets, null for one nobody knows; `targets`, the
 *   entries of discoverTargets() that omega builds; `code`, the folders of its own code and its
 *   company's as they are printed, with the `type` each runs in; `homes`, the brand's folder and its
 *   company's; `shared`, the `folder` and `places` of a company in another repo, else null; and
 *   `unread`, a line for each target with no known type.
 */
function madeOf(folder, env) {
  const all = discoverTargets(folder, { env }).filter(({ custom }) => !custom);
  const unknown = all.filter(({ target }) => !targetType(target));
  // Discovery passes over a config it cannot read, and the load says what is wrong with it
  const fault = unknown.length > 0 ? loadBrand(folder, { record: false, env }).configError : null;
  const whyUnknown = (target) => {
    if (fault) return `has no known type: ${firstLine(fault)}`;
    return target ? `has the type "${target}" in config/omega.json5, which omega does not know` : 'has no type in config/omega.json5';
  };

  const targets = all.filter(({ target }) => targetType(target)?.framework);
  const company = resolveCompanyRoot(folder, { env }) ?? companyDir(folder);
  const isOwn = company !== null && isInside(folder, company);
  const homes = company === null ? [folder] : [folder, company];
  // The company's own brand answers for all it shares, any other for what its own targets run
  const codeNames = isOwn ? discoverTargets(company, { env }) : targets.filter(({ target }) => company !== null && target === 'backend');
  return {
    types: all.map(({ target }) => (targetType(target) ? target : null)),
    targets,
    code: [
      ...targets.map(({ dir, target }) => ({ type: target, folders: CODE_FOLDERS.map((name) => `${dir}/${name}`) })),
      ...homes.flatMap((home) => [
        { type: 'web', folders: [shownFrom(folder, path.join(home, 'themes'))] },
        { type: NO_TARGET, folders: [shownFrom(folder, path.join(home, 'config', 'hooks'))] },
      ]),
      // A company shares a backend's code, so that is what a name it has no target for stands for
      ...codeNames.map(({ name }) => ({
        type: all.find((entry) => entry.name === name)?.target ?? 'backend', folders: [shownFrom(folder, path.join(company, companyCodeDir(name)))],
      })),
    ],
    homes,
    shared: company === null || isOwn ? null : { folder: company, places: sharedPlaces(targets) },
    unread: unknown.map(({ dir, target }) => `${dir} ${whyUnknown(target)}`),
  };
}

/**
 * The record as it stands on disk.
 * @param {string} root - This checkout.
 * @returns {object} By brand id; empty when no brand has an entry yet.
 */
function recordIn(root) {
  const file = path.join(root, RECORD_FILE);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

/**
 * Whether a brand waits until somebody takes it back.
 * @param {object} record - recordIn().
 * @param {string} id - The brand's id.
 * @returns {boolean}
 */
function isWaiting(record, id) {
  return record[id]?.later !== undefined;
}

/**
 * Change one brand's entry in the record, the one way anything is written there. The file is
 * read right before the write, so what another call wrote for its brand since then stands.
 * @param {string} root - This checkout.
 * @param {string} id - The brand's id.
 * @param {function(object): object} change - Its entry in, empty for none, and the new one out.
 */
function changeEntry(root, id, change) {
  const record = recordIn(root);
  record[id] = change(record[id] ?? {});
  replaceJson(path.join(root, RECORD_FILE), record);
}

/**
 * The notes of omega at a commit, each commit read once.
 * @param {string} root - This checkout.
 * @param {object} env
 * @returns {function(string): object[]|null} registerNotes() of a commit, null when this repo does not hold it.
 */
function notesReader(root, env) {
  return once((commit) => {
    const { status, stdout } = git(root, ['show', `${commit}:${NOTES_FILE}`], env);
    return status === 0 ? registerNotes(stdout) : null;
  });
}

/**
 * Texts that find every line one of these stands in, with far fewer searches: the beginning of
 * each, up to its first dot, since a brand may write `omega?.auth`.
 * @param {string[]} texts
 * @returns {string[]}
 */
function anchorsOf(texts) {
  const starts = [...new Set(texts.map((text) => /^[^.]*?omega|^\W*\w+/.exec(text)[0]))];
  return starts.filter((start) => !starts.some((other) => other !== start && start.includes(other)));
}

/**
 * What omega changed for brands up to a commit, each start read once.
 * @param {string} root - This checkout.
 * @param {string} to - The checked commit.
 * @param {object} env
 * @returns {{ whole: function(string|null): object, unloaded: function(string|null): object }} Both take
 *   the commit a brand was last done at, null for no record, and answer `since`, of lastShipped(), the
 *   `gone` words, the changed `parts`, the `anchors` of both, `namedIn(type)`, the partsReader() for a
 *   kind of target or, with null, a `package.json`, and `uncompared`: why changedValues() is not among
 *   the parts, else null. `unloaded` never asks for them, so no older code has to load.
 */
function changesReader(root, to, env) {
  const hasRelease = () => git(root, ['rev-parse', '-q', '--verify', `refs/tags/${FIRST_RELEASE}^{commit}`], env).status === 0;
  const codeSince = once((from) => {
    const since = lastShipped(root, from, to, env);
    const start = from ?? (hasRelease() ? FIRST_RELEASE : null);
    return {
      since,
      gone: start === null ? [] : goneWords(root, start, to, env),
      parts: from === null || since === null ? [] : changedParts(root, from, to, env),
      hasValues: from !== null && since !== null && mayChangeValues(root, from, to, env),
    };
  });

  const changesOf = (from, parts, uncompared) => {
    const { since, gone } = codeSince(from);
    // A file and a page are found by their place, everything else by what a line says
    const written = parts.filter(({ kind }) => !['file', 'page'].includes(kind));
    return {
      since, gone: new Set(gone), parts, uncompared,
      anchors: anchorsOf([...gone, ...written.flatMap(({ texts }) => texts)]),
      namedIn: once((type) => partsReader(written.filter((part) => (type === null ? part.kind === 'command' : part.kind !== 'command' && reaches(part, type))))),
    };
  };

  return {
    whole: once((from) => {
      const { parts, hasValues } = codeSince(from);
      try {
        return changesOf(from, [...parts, ...(hasValues ? changedValues(root, from, to, env) : [])], null);
      } catch (error) {
        // Older code can need a package that is gone. Any other fault is one of this check or this commit
        if (error.unloaded !== from) throw error;
        return changesOf(from, parts, `${VALUES} were not compared: ${firstLine(error.message)}`);
      }
    }),
    unloaded: once((from) => {
      const { parts, hasValues } = codeSince(from);
      return changesOf(from, parts, hasValues ? `${VALUES} were not compared` : null);
    }),
  };
}

/**
 * Whether a part of omega reaches a kind of target.
 * @param {{ types: string[]|null }} part - Of changedParts().
 * @param {string} type
 * @returns {boolean}
 */
function reaches({ types }, type) {
  return types === null || types.includes(type);
}

/**
 * What one brand owes since the commit it was last done at: the notes that are new, all else omega
 * changed, and a build once something it receives did.
 * @param {{ id: string, folder: string }} brand
 * @param {{ commit?: string, left?: { commit: string, why: string }, later?: string }} [entry] - Its record.
 * @param {object} options - `now`, the notes of the checked commit, `notesAt`, notesReader(),
 *   `changes`, changesReader(), `env` and `write`.
 * @param {boolean} [isWhole] - false to load no older code of omega for it.
 * @returns {object} The brand with `owed`, its `left` and its `later`, `newer`: the notes that are new since
 *   its --leave, its `changes`, and what madeOf() answers, with nothing to build or to use when nothing shipped.
 */
function owing(brand, { commit, left, later } = {}, { now, notesAt, changes: { whole, unloaded }, env, write }, isWhole = true) {
  const lost = [...new Set([commit, left?.commit])].filter((at) => at && notesAt(at) === null);
  if (lost.length > 0) {
    write(`${brand.id}: its record names ${lost.map(shortOf).join(' and ')}, which this repo does not hold, so that counts as no record.`);
  }

  const changes = (isWhole ? whole : unloaded)(commit && !lost.includes(commit) ? commit : null);
  const newSince = (at) => owedNotes(now, (at && notesAt(at)) || []);
  const fresh = newSince(commit);
  const made = changes.since === null && fresh.length === 0 && changes.gone.size === 0 ? NOTHING_MADE : madeOf(brand.folder, env);
  const asked = (note) => asks(note, made.types);
  return {
    ...brand, ...(changes.since === null ? NOTHING_MADE : made), types: made.types, shared: made.shared, left, later, changes,
    owed: fresh.filter(asked), newer: left ? newSince(left.commit).filter(asked) : [],
  };
}

/**
 * Whether nothing omega changed asks anything of a brand.
 * @param {object} brand - owing().
 * @returns {boolean}
 */
function owesNothing({ owed, changes, targets, unread }) {
  return changes.uncompared === null && [owed, [...changes.gone], changes.parts, targets, unread].every((list) => list.length === 0);
}

/**
 * The notes that at least one of these brands owes, in the order of the file.
 * @param {object[]} now - The notes of the checked commit.
 * @param {Array<{ owed: object[] }>} brands
 * @returns {object[]}
 */
function owedByAny(now, brands) {
  return now.filter((note) => brands.some((brand) => brand.owed.includes(note)));
}

/**
 * Where a brand uses a changed part: in the code each kind of target runs, by a file or a page in
 * the place of omega's, or in a `package.json` for a command.
 * @param {object} brand - owing().
 * @param {Array<{ file: string, line: number, text: string }>} found - Of linesWith().
 * @returns {Array<{ file: string, line: number, part: object }>}
 */
function usesIn({ folder, changes: { parts, namedIn }, targets, code, homes }, found) {
  const read = (type, lines) => lines.flatMap(({ file, line, text }) => namedIn(type)(text).map((part) => ({ file, line, part })));
  const placed = (kind, type) => parts.filter((part) => part.kind === kind && reaches(part, type));
  // A theme of the target's own can stand in the brand and in its company too
  const placesOf = (root, place) => [path.join(root, place), ...(place.startsWith('src/themes/') ? homes.map((home) => path.join(home, place.slice('src/'.length))) : [])];

  return [
    ...read(null, found.filter(({ file }) => path.posix.basename(file) === 'package.json')),
    ...code.flatMap(({ type, folders }) => read(type, found.filter(({ file }) => folders.some((name) => file.startsWith(`${name}/`))))),
    ...targets.flatMap(({ path: root, target: type }) => {
      const pages = placed('page', type);
      return [
        ...placed('file', type).flatMap((part) => part.texts.flatMap((place) => placesOf(root, place)).filter((file) => fs.existsSync(file)).map((file) => ({ file, part }))),
        ...(pages.length === 0 ? [] : scanConsumerPages(path.join(root, 'src'))).flatMap(({ file, url }) => pages.filter(({ name }) => name === url).map((part) => ({ file, part }))),
      ].map(({ file, part }) => ({ file: shownFrom(folder, file), line: 1, part }));
    }),
  ];
}

/**
 * Search one brand for what it owes. One that was left out is open again once a later note finds
 * something in it, or asks for a look by hand. One that waits never is.
 * @param {{ folder: string, owed: object[], left?: object, later?: string, newer: object[] }} brand - owing().
 * @param {string} root - This checkout.
 * @param {object} env
 * @returns {object} The brand with its `places`, the folder and git's line as `failure` when it could
 *   not search one, its notes `byHand`, the `uses` of changed parts, the `lost` words, the changed `defaults`, the
 *   `omega` it runs when it is another one, buildState() as `build`, and its `state`: `done`, `open`, or `left`
 *   for one that waits too.
 */
function searched(brand, root, env) {
  const { folder, owed, newer, left, later, changes, types, targets, shared, unread } = brand;
  const byHand = owed.filter((note) => asksByHand(note, types));
  const texts = [...new Set(owed.flatMap((note) => lookOf(note).texts))];
  // A company's code runs in each of its brands, so each is searched for it, in the repo that holds it
  const searches = [{ folder }, ...(shared === null ? [] : [shared])]
    .map((search) => ({ ...search, ...linesWith(search.folder, [...texts, ...changes.anchors], env, search.places) }));
  const found = searches.flatMap((search) => search.found.map((place) => ({ ...place, file: shownFrom(folder, path.join(search.folder, place.file)) })));
  const failure = searches.find((search) => search.failure !== null) ?? null;

  const places = found.filter(({ text }) => texts.some((old) => text.includes(old)));
  const uses = usesIn(brand, found);
  const lost = found.flatMap(({ file, line, text }) => goneIn(text, changes.gone).map((word) => ({ file, line, word })));
  const defaults = changes.parts.filter((part) => part.kind === 'default' && targets.some(({ target }) => reaches(part, target)));
  const omega = otherOmega(folder, root);
  const build = targets.length === 0 || omega ? null : buildState(folder, { since: changes.since, targets, env });

  const isSettled = [places, byHand, uses, lost, defaults, unread].every((list) => list.length === 0)
    && failure === null && build === null && (targets.length === 0 || !omega) && changes.uncompared === null;
  const isAskedAgain = newer
    .some((note) => asksByHand(note, types) || lookOf(note).texts.some((text) => places.some((place) => place.text.includes(text))));
  const unsettled = later !== undefined || (left && !isAskedAgain) ? 'left' : 'open';
  return { ...brand, places: places.map(cutPlace), failure, byHand, uses, lost, defaults, omega, build, state: isSettled ? 'done' : unsettled };
}

/**
 * Whether a build of a brand would prove nothing, since it runs another omega.
 * @param {object} brand - searched().
 * @returns {boolean}
 */
function isElsewhere({ targets, omega }) {
  return targets.length > 0 && omega !== null;
}

/**
 * Why a brand cannot be closed, whatever else was looked at: it has no green build, or a target
 * that nobody could look at.
 * @param {object} brand - searched().
 * @returns {string|null} The line that says it and the way out.
 */
function unprovedLineOf(brand) {
  const { id, folder, targets, unread, omega, build } = brand;
  if (isElsewhere(brand)) return `${id} runs ${omega}, so a build proves nothing here. ${LINK_IT}`;
  if (unread.length > 0) return `${id} is not done: ${unread.join('; ')}. Say in the config what it is, or leave the brand out.`;
  return build && `${id} is not done: ${build}. Build it: ${buildCommand(folder, targets)}`;
}

/**
 * The line of a brand that waits or is left out, with git's line behind its reason when it could not search.
 * @param {object} brand - searched(), or owing() of one that is not searched.
 * @returns {string}
 */
function asideLineOf({ id, owed, left, later, failure = null }) {
  const [word, why] = later === undefined ? ['Left out', left.why] : ['Waiting', later];
  return `${word}: ${id}, ${owed.length} notes behind: ${failure === null ? why : `${why} (${unsearchedLineOf(failure)})`}`;
}

/** What stands for a search that git could not finish. */
function unsearchedLineOf({ folder, failure }) {
  return `git could not search ${folder}: ${failure}`;
}

/**
 * A brand and its folder as they are printed, with git's line when it could not search there.
 * @param {object} brand - searched().
 * @returns {string}
 */
function headOf({ id, folder, omega, failure }) {
  return failure === null ? `${id}: ${folder}${omega ? ` (${omega})` : ''}` : `${id}: ${unsearchedLineOf(failure)}`;
}

/**
 * Each use of a changed part once, however many files of omega the part lies in.
 * @param {object} brand - searched().
 * @returns {Map<string, string[]>} Those files by the line that names the use.
 */
function usesOf({ uses }) {
  const byUse = Map.groupBy(uses, ({ file, line, part }) => `${file}:${line}: uses ${part.kind} ${part.name}`);
  return new Map([...byUse].map(([use, same]) => [use, [...new Set(same.map(({ part }) => part.file))]]));
}

/**
 * One open brand in one line: how much of each kind it is asked for. One that was left out is
 * asked for its notes alone, a later one that opened it again too.
 * @param {object} brand - searched().
 * @returns {string}
 */
function shortLineOf(brand) {
  const { left, places, byHand, lost, defaults, unread, changes: { uncompared }, build } = brand;
  const many = (count, one, more = `${one}s`) => (count === 0 ? [] : [`${count} ${count === 1 ? one : more}`]);
  const changed = [
    ...many(usesOf(brand).size, 'use'), ...many(lost.length, 'gone word'), ...many(defaults.length, 'default'),
    ...unread, ...(uncompared === null ? [] : [uncompared]), ...(isElsewhere(brand) ? ['build: none on this omega'] : []), ...(build === null ? [] : [`build: ${build}`]),
  ];
  const counts = [...many(places.length, 'place'), ...many(byHand.length, 'note by hand', 'notes by hand'), ...(left ? [] : changed)];
  return [headOf(brand), ...(counts.length === 0 ? [] : [counts.join(', ')])].join(': ');
}

/**
 * One brand whole: its folder, each place and each note a person has to look at, each use of a
 * changed part, each word that is gone, each default with another value, what nobody could look
 * at, and its build.
 * @param {object} brand - searched().
 * @returns {string[]}
 */
function linesOf(brand) {
  const { places, byHand, lost, defaults, unread, changes: { uncompared }, build } = brand;
  const shown = (files) => files.slice(0, MOST_FILES).join(', ').concat(files.length > MOST_FILES ? ` and ${files.length - MOST_FILES} more` : '');
  return [
    headOf(brand),
    ...places.map(({ file, line, text }) => `  ${file}:${line}: ${text}`),
    ...byHand.map((note) => `  by hand, ${lookOf(note).byHand}: ${note.date}: ${note.title}`),
    ...[...usesOf(brand)].map(([use, files]) => `  ${use}, changed in ${shown(files)}`),
    ...lost.map(({ file, line, word }) => `  ${file}:${line}: ${word} is gone from omega`),
    ...defaults.map((part) => `  default ${part.name}: ${JSON.stringify(part.old)} is ${JSON.stringify(part.new)} now`),
    ...unread.map((line) => `  ${line}`),
    ...(uncompared === null ? [] : [`  ${uncompared}`]),
    ...(build === null ? [] : [`  build: ${build}`]),
  ];
}

/**
 * The lines of the notes that some brands owe, each once.
 * @param {object[]} now - The notes of the checked commit.
 * @param {object[]} brands
 * @returns {string[]}
 */
function noteLines(now, brands) {
  return owedByAny(now, brands).map((note) => `${note.date}: ${note.title}`);
}

/**
 * The lines that end a red run.
 * @param {object[]} open - The open brands, of searched(). A left-out one that a note opened again is asked for no build.
 * @param {string} root - This checkout.
 * @param {string} [id] - The one brand of a look, whose calls are written out for it.
 * @returns {string[]}
 */
function nextSteps(open, root, id) {
  const asked = open.filter(({ left }) => id !== undefined || !left);
  const unbuilt = asked.filter(({ build }) => build !== null);
  return [
    ...(id === undefined ? [`One brand, whole: ${COMMAND} <brand>`] : []),
    ...(unbuilt.length > 0 ? ['Build these, one after the other:', ...unbuilt.map(({ folder, targets }) => buildCommand(folder, targets))] : []),
    ...(asked.some(isElsewhere) ? [`A build proves nothing on another omega. ${LINK_IT}`] : []),
    `Next: change each place as its note says: ${path.join(root, NOTES_FILE)}`,
    `Then run it again: ${COMMAND}${id === undefined ? '' : ` ${id}`}`,
    `A step by hand that is done, or a place that is no old shape: ${COMMAND} ${DONE} ${id ?? '<brand>'} "${CALLS[DONE]}"`,
    `A brand that stays as it is: ${COMMAND} ${LEAVE} ${id ?? '<brand>'} "${CALLS[LEAVE]}"`,
  ];
}

/**
 * What a `--done` closes, as it is printed: everything that still stands in the brand.
 * @param {object} brand - searched().
 * @param {string} sha - The commit it is closed up to.
 * @returns {string[]}
 */
function closingLines(brand, sha) {
  const closed = `${brand.id} is done at ${shortOf(sha)}.`;
  return brand.state === 'done' ? [closed] : [`${closed} That closes:`, ...linesOf(brand)];
}

/**
 * A look at one brand, whole, one that was left out too. One that waits has its reason in the
 * first line, whatever is found.
 * @param {object} brand - owing().
 * @param {object[]} now - The notes of the checked commit.
 * @param {string} sha - The checked commit.
 * @param {string} root - This checkout.
 * @param {object} env
 * @returns {{ lines: string[], state: string }} What is printed, and `done`, `left`, `open`, or
 *   `quiet` for one that nothing is asked of.
 */
function lookAt(brand, now, sha, root, env) {
  const { id, later } = brand;
  const waits = later === undefined ? [] : [asideLineOf(brand)];
  if (owesNothing(brand)) return { lines: [...waits, `${id} has nothing to change for ${shortOf(sha)}.`], state: 'quiet' };

  const seen = searched(brand, root, env);
  if (seen.state === 'done') return { lines: [...waits, `${id} is up to ${shortOf(sha)}: nothing old is left of ${seen.owed.length} new notes.`], state: 'done' };
  // A look by hand names its note in its own line
  const named = seen.owed.filter((note) => !seen.byHand.includes(note));
  return {
    lines: [
      seen.state === 'left' ? asideLineOf(seen) :`${id} is open at ${shortOf(sha)}.`,
      ...noteLines(now, [{ owed: named }]), ...linesOf(seen), ...nextSteps([seen], root, id),
    ],
    state: seen.state,
  };
}

/**
 * The run: write down what a call says, then check every brand that does not wait, or the one that is
 * named, and write down each that is done.
 * @param {string[]} argv - The arguments: none, a brand, or one of CALLS.
 * @param {object} [options]
 * @param {string} [options.root] - omega's checkout, whose newest commit is checked.
 * @param {object} [options.env] - The environment with the computer's list and git.
 * @param {function(string): void} [options.write] - Writes one line.
 * @returns {number} The exit code: 0 with none of the checked brands open, else 1.
 */
function brandCheck(argv, { root = ROOT, env = process.env, write = console.log } = {}) {
  const registry = registryIn(registryFile({ env }));
  if (registry === null) {
    write(brokenRegistry(registryFile({ env }), 'no brand checked'));
    return 1;
  }

  const before = recordIn(root);
  const brands = brandsOf(registry, before, env);
  const refusal = argv.length > 0 ? refusalOf(argv, brands, before) : null;
  if (refusal !== null) {
    write(refusal);
    return 1;
  }

  const sha = git(root, ['rev-parse', 'HEAD'], env).stdout.trim();
  const notesAt = notesReader(root, env);
  const now = notesAt(sha);
  if (now === null) throw new Error(`${root} has no commit that holds ${NOTES_FILE}`);

  const asking = { now, notesAt, changes: changesReader(root, sha, env), env, write };
  const close = (id) => changeEntry(root, id, ({ left: _, ...entry }) => ({ ...entry, commit: sha }));
  const [flag, id, why] = argv;
  const alone = brands.find((brand) => brand.id === flag);
  if (alone !== undefined) {
    const { lines, state } = lookAt(owing(alone, before[flag], asking), now, sha, root, env);
    // Of one that waits, a --done alone is written down
    if (state === 'done' && !isWaiting(before, flag)) close(flag);
    lines.forEach((line) => write(line));
    return state === 'open' ? 1 : 0;
  }

  if (flag === DONE) {
    const brand = searched(owing(brands.find((each) => each.id === id), before[id], asking, false), root, env);
    const unproved = unprovedLineOf(brand);
    if (unproved !== null) {
      write(unproved);
      return 1;
    }
    changeEntry(root, id, ({ later }) => ({ commit: sha, why, later }));
    closingLines(brand, sha).forEach((line) => write(line));
  }
  if (flag === LEAVE) changeEntry(root, id, (entry) => ({ ...entry, left: { commit: sha, why } }));
  if (flag === LATER) {
    changeEntry(root, id, (entry) => ({ ...entry, later: why }));
    write(`${id} waits until it is taken back: ${COMMAND} ${NOW} ${id}`);
  }
  if (flag === NOW) {
    changeEntry(root, id, ({ later: _, ...entry }) => entry);
    write(`${id} is checked again.`);
  }

  const record = recordIn(root);
  const waiting = brands.filter((brand) => isWaiting(record, brand.id));
  const checked = brands.filter((brand) => !waiting.includes(brand));
  const end = (lines, code) => {
    [...lines, ...(waiting.length > 0 ? [`Waiting: ${waiting.map((brand) => brand.id).join(', ')}.`] : [])].forEach((line) => write(line));
    return code;
  };

  // One that was left out is asked for its notes alone, so no older code is loaded for it
  const asked = checked.map((brand) => owing(brand, record[brand.id], asking, !record[brand.id]?.left));
  if (asked.every(owesNothing)) return end([`No brand has to change for ${shortOf(sha)}.`], 0);

  const { open = [], left = [], done = [] } = Object.groupBy(asked.map((brand) => searched(brand, root, env)), (brand) => brand.state);
  done.forEach((brand) => close(brand.id));

  if (done.length === checked.length) {
    return end([`All ${checked.length} brands are up to ${shortOf(sha)}: nothing old is left of ${owedByAny(now, asked).length} new notes.`], 0);
  }

  return end([
    `${open.length} of ${checked.length} brands are open at ${shortOf(sha)}.`,
    ...open.map(shortLineOf),
    ...left.map(asideLineOf),
    ...noteLines(now, open),
    ...(open.length > 0 ? nextSteps(open, root) : []),
  ], open.length > 0 ? 1 : 0);
}

if (require.main === module) process.exitCode = brandCheck(process.argv.slice(2));

module.exports = { lookOf, linesWith, brandCheck };
