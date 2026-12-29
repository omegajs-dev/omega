/**
 * GitHub's side of one repo, in memory, for the routes that list, read, write and take away files.
 *
 * The case gives each branch its files. The repo answers heads, lists, files and texts from them,
 * and a commit moves its branch, so a second call reads what the first one left. As GitHub
 * does, it refuses a commit that deletes a file that is not there, a move of a branch
 * somebody else moved, and a file written over one the caller did not read. It answers the
 * picture host too. One call may fail, or meet another writer on its way: `repo.on()`.
 * `_`-prefixed, so the runner never discovers it as a suite.
 */
const { isUtf8 } = require('node:buffer');
const { createHash } = require('node:crypto');
const { PICTURE_HOST, callOf, folderReply, jsonResponse, pictureReply } = require('./_cms-target-harness.js');
const { SNAPSHOT_REF } = require('../../dist/vendor/devkit/deploy.js');

/** The path a call asks for, as a person reads it. */
const pathOf = (call) => decodeURIComponent(new URL(call.url).pathname);

/** A call to the picture host, of the picture at `<PICTURE_HOST><name>` when a name is given. */
const isPicture = (call) => call.url.startsWith(PICTURE_HOST);
const pictureOf = (name) => (call) => isPicture(call) && pathOf(call) === `/${name}`;

// The calls a case names, each a question about one entry of the call log
/** The repo itself, whose answer names its default branch. */
const isRepo = (call) => call.method === 'GET' && /^\/repos\/[^/]+\/[^/]+$/.test(pathOf(call));
const headOf = (branch) => (call) => call.method === 'GET' && pathOf(call).endsWith(`/git/ref/heads/${branch}`);
const moveOf = (branch) => (call) => call.method === 'PATCH' && pathOf(call).endsWith(`/git/refs/heads/${branch}`);
/** The list of a folder, at any commit unless one is named. */
const listOf = (folder, commit = '') => (call) => call.method === 'GET' && pathOf(call).endsWith(`${commit}:${folder}`);
const isTexts = (call) => pathOf(call) === '/graphql';
const isBuild = (call) => pathOf(call).endsWith('/dispatches');
/** A request for texts is a read, though it is sent as a POST. */
const isWrite = (call) => call.method !== 'GET' && !isTexts(call);

/** The value a `/graphql` request gives an argument of its query through a variable. */
function argumentOf({ query, variables }, name) {
  const [, variable] = new RegExp(`\\b${name}\\s*:\\s*\\$(\\w+)`).exec(query) || [];

  return variables?.[variable];
}

/** The `<owner>/<name>` a call is made on: a `/graphql` one names it in its variables alone. */
function repoOf(call) {
  return isTexts(call)
    ? `${argumentOf(call.body, 'owner')}/${argumentOf(call.body, 'name')}`
    : pathOf(call).split('/').slice(2, 4).join('/');
}

/** The files a `/graphql` request asks the text of, as `[{ key, sha }]`, `key` where the answer holds each. */
function objectsOf({ query, variables }) {
  return [...query.matchAll(/(?:(\w+)\s*:\s*)?\bobject\(\s*oid\s*:\s*(?:"(\w+)"|\$(\w+))\s*\)/g)]
    .map(([, key = 'object', sha, variable]) => ({ key, sha: sha || variables[variable] }));
}

/** The sha of each file whose text a call asks for. */
const textsOf = (call) => objectsOf(call.body).map(({ sha }) => sha);

/**
 * GitHub's answer to a `/graphql` request for texts: of each file the fields the query names.
 * A file with a NUL in its bytes is binary, and has no text.
 *
 * @param {object} body - The request's `{ query, variables }`.
 * @param {Map<string, string|Buffer>} texts - Every file of the repo, by its sha.
 * @returns {Response} The reply.
 */
function textsReply(body, texts) {
  // `text` is a field of a Blob alone, so GitHub refuses a query that asks any object for it
  if (!/\bon Blob\b/.test(body.query)) {
    return jsonResponse(200, { errors: [{ message: "Field 'text' doesn't exist on type 'GitObject'" }] });
  }

  const blobOf = (text) => {
    const isBinary = Buffer.from(text).includes(0);

    return Object.fromEntries(Object.entries({
      text: isBinary ? null : String(text),
      byteSize: Buffer.byteLength(text),
      isBinary,
      isTruncated: false,
    }).filter(([field]) => new RegExp(`\\b${field}\\b`).test(body.query)));
  };

  return jsonResponse(200, {
    data: { repository: Object.fromEntries(objectsOf(body).map(({ key, sha }) => [key, texts.has(sha) ? blobOf(texts.get(sha)) : null])) },
  });
}

/** GitHub's answer for one file by its path: its bytes in lines of base64, or none of them for a file over 1 MB. */
function fileReply(path, sha, text) {
  const bytes = Buffer.from(text);
  const isLarge = bytes.length > 1024 * 1024;

  return jsonResponse(200, {
    type: 'file',
    name: path.split('/').pop(),
    path,
    sha,
    size: bytes.length,
    encoding: isLarge ? 'none' : 'base64',
    content: isLarge ? '' : bytes.toString('base64').replace(/.{1,60}/g, '$&\n'),
  });
}

/** An answer for `repo.on()`: GitHub refuses the call. */
const refuse = (status, message) => () => jsonResponse(status, { message });

/** An answer for `repo.on()`: GitHub's list with its last entry left out, and marked as cut short. */
async function cutShort(answer) {
  const { tree, ...list } = await (await answer()).json();

  return jsonResponse(200, { ...list, tree: tree.slice(0, -1), truncated: true });
}

/** An answer for `repo.on()`: GitHub's texts with the first half of each alone, which it says where it is asked whether it did. */
async function halfTexts(answer) {
  const { data: { repository } } = await (await answer()).json();
  const half = ({ text, ...blob }) => ({ ...blob, text: text.slice(0, text.length / 2), ...('isTruncated' in blob && { isTruncated: true }) });

  return jsonResponse(200, { data: { repository: Object.fromEntries(Object.entries(repository).map(([key, blob]) => [key, half(blob)])) } });
}

/**
 * A repo on GitHub holding these files.
 *
 * @param {Object<string, Object<string, string|Buffer>>} branches - Each branch's files, as `{ path: text }`. The first one that is not the deploy branch is the default, whatever its name.
 * @param {string} [slug] - The repo, `<owner>/<name>`: that of the CMS harness's own brand unless given. GitHub knows no other.
 * @returns {{ fetch: Function, calls: Array<object>, pictures: string[], on: Function, push: Function, head: Function, tip: Function, files: Function, shaOf: Function }}
 *   `fetch` and `calls` are what the CMS harness takes, `pictures` the address of each picture asked for,
 *   which is no call of the log, and the rest are each described below.
 */
function githubRepo(branches, slug = 'Acme-Org/acme-omega') {
  // What git keeps, each by its sha: the texts, the trees (`{ path: sha }`) and the commits
  const texts = new Map();
  const trees = new Map();
  const commits = new Map();
  const heads = new Map();
  const calls = [];
  const pictures = [];
  const rules = [];

  const store = (kept, value) => {
    const sha = createHash('sha1').update(JSON.stringify(value)).digest('hex');
    kept.set(sha, value);

    return sha;
  };
  /** Keep a file as a route sent it, in base64: a text as text, so the same text has one sha however it came. */
  const storeSent = (content) => {
    const bytes = Buffer.from(content, 'base64');

    return store(texts, isUtf8(bytes) ? bytes.toString() : bytes);
  };
  const treeAt = (commit) => trees.get(commits.get(commit).tree);
  const defaultBranch = () => Object.keys(branches).find((branch) => branch !== SNAPSHOT_REF);
  /** The commit a call names by its sha, by its branch or as `HEAD`, the default branch's. */
  const commitOf = (rev) => (commits.has(rev) ? rev : heads.get(rev === 'HEAD' ? defaultBranch() : rev));

  /** What a folder holds at a commit GitHub knows, else a 404. */
  const listAt = (commit, folder, options) => folderReply(
    Object.fromEntries(Object.entries(commit ? treeAt(commit) : {}).map(([file, sha]) => [file, { sha, size: Buffer.byteLength(texts.get(sha)) }])),
    folder,
    options,
  );

  /** Another writer's commit on a branch, or its first one: these files over what it holds. */
  const push = (branch, files) => {
    const parent = heads.get(branch);
    const written = Object.fromEntries(Object.entries(files).map(([file, text]) => [file, store(texts, text)]));
    const tree = store(trees, { ...(parent && treeAt(parent)), ...written });

    heads.set(branch, store(commits, { message: `Somebody else, on ${branch}`, tree, parents: parent ? [parent] : [] }));
  };

  const answers = {
    'GET git/ref': ({ name }) => {
      const sha = heads.get(name.replace('heads/', ''));

      return sha ? jsonResponse(200, { ref: `refs/${name}`, object: { sha, type: 'commit' } }) : jsonResponse(404, { message: 'Not Found' });
    },
    'GET git/trees': ({ name, query }) => {
      const [, rev, folder] = /^([^:]+):(.+)$/.exec(name) || [];

      return listAt(commitOf(rev), folder, { recursive: query.has('recursive') });
    },
    // One file, or the list of a folder: what stands in it, and nothing from a folder below
    'GET contents': async ({ name, query }) => {
      const commit = commitOf(query.get('ref') || 'HEAD');
      const sha = commit && treeAt(commit)[name];
      if (sha) return fileReply(name, sha, texts.get(sha));

      const list = await listAt(commit, name, { recursive: false });
      if (!list.ok) return list;

      const { tree } = await list.json();

      return jsonResponse(200, tree.map((entry) => ({ size: 0, ...entry, type: entry.type === 'blob' ? 'file' : 'dir', name: entry.path, path: `${name}/${entry.path}` })));
    },
    // One file in a commit of its own. The caller names the sha it read, none for a new file
    'PUT contents': ({ name, body: { message, content, sha, branch = defaultBranch() } }) => {
      const parent = heads.get(branch);
      if (!parent) return jsonResponse(404, { message: `Branch ${branch} not found` });

      const files = treeAt(parent);
      if (files[name] && !sha) return jsonResponse(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' });
      if (files[name] !== sha) return jsonResponse(409, { message: `${name} does not match ${sha}` });

      const written = storeSent(content);
      heads.set(branch, store(commits, { message, tree: store(trees, { ...files, [name]: written }), parents: [parent] }));

      return jsonResponse(sha ? 200 : 201, { content: { path: name, sha: written }, commit: { sha: heads.get(branch) } });
    },
    'GET git/commits': ({ name }) => {
      const { message, tree, parents } = commits.get(name);

      return jsonResponse(200, { sha: name, message, tree: { sha: tree }, parents: parents.map((sha) => ({ sha })) });
    },
    'POST git/blobs': ({ body: { content } }) => jsonResponse(201, { sha: storeSent(content) }),
    // A tree with no base holds what it is given alone
    'POST git/trees': ({ body }) => {
      const files = { ...trees.get(body.base_tree) };

      for (const { path, sha } of body.tree) {
        if (sha === null && !Object.hasOwn(files, path)) return jsonResponse(422, { message: 'GitRPC::BadObjectState' });
        if (sha !== null && !texts.has(sha)) return jsonResponse(422, { message: `tree.sha ${sha} is not a valid blob` });

        if (sha === null) delete files[path];
        else files[path] = sha;
      }

      return jsonResponse(201, { sha: store(trees, files) });
    },
    'POST git/commits': ({ body: { message, tree, parents } }) => jsonResponse(201, { sha: store(commits, { message, tree, parents }) }),
    'PATCH git/refs': ({ name, body: { sha, force } }) => {
      const branch = name.replace('heads/', '');
      if (!force && !commits.get(sha).parents.includes(heads.get(branch))) return jsonResponse(422, { message: 'Update is not a fast forward' });

      heads.set(branch, sha);

      return jsonResponse(200, { ref: `refs/${name}`, object: { sha, type: 'commit' } });
    },
    'POST actions/workflows': () => jsonResponse(204, null),
  };

  const answer = (call) => {
    if (isPicture(call)) return pictureReply(call.url);
    if (repoOf(call) !== slug) return jsonResponse(404, { message: 'Not Found' });
    if (isTexts(call)) return textsReply(call.body, texts);
    if (isRepo(call)) return jsonResponse(200, { full_name: slug, default_branch: defaultBranch() });

    const [, what, name] = /^\/repos\/[^/]+\/[^/]+\/(contents|\w+\/\w+)(?:\/(.+))?$/.exec(pathOf(call)) || [];
    const reply = answers[`${call.method} ${what}`];

    return reply
      ? reply({ name, query: new URL(call.url).searchParams, body: call.body })
      : jsonResponse(501, { message: `The stand-in has no answer for ${call.method} ${call.url}` });
  };

  for (const [branch, files] of Object.entries(branches)) push(branch, files);

  return {
    calls,
    pictures,
    fetch: async (url, init) => {
      const call = callOf(url, init);
      if (isPicture(call)) pictures.push(call.url);
      else calls.push(call);
      const rule = rules.find(({ matches }) => matches(call));

      return rule ? rule.act(() => answer(call)) : answer(call);
    },
    /** Answer the calls that match through `act(answer)`, where `answer()` is the repo's own, until the function this returns is called. */
    on: (matches, act) => {
      const rule = { matches, act };
      rules.push(rule);

      return () => rules.splice(rules.indexOf(rule), 1);
    },
    push,
    /** The sha a branch is at. */
    head: (branch) => heads.get(branch),
    /** The commit a branch is at, as `{ message, tree, parents }`. */
    tip: (branch) => commits.get(heads.get(branch)),
    /** What a branch holds, as `{ path: text }`. */
    files: (branch) => Object.fromEntries(Object.entries(treeAt(heads.get(branch))).map(([file, sha]) => [file, texts.get(sha)])),
    /** The sha of a file on a branch. */
    shaOf: (branch, file) => treeAt(heads.get(branch))[file],
  };
}

module.exports = {
  isRepo,
  headOf,
  moveOf,
  listOf,
  pictureOf,
  isTexts,
  isBuild,
  isWrite,
  repoOf,
  textsOf,
  refuse,
  cutShort,
  halfTexts,
  githubRepo,
};
