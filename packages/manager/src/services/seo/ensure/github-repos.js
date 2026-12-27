/**
 * Ensure the brand's parasite SEO repos exist and match their template:
 * create when missing, push template files (content-compared), delete stale
 * files, reconcile description/homepage/topics, and star as the author.
 *
 * Collision guardrail: a parasite repo holds only template files, so more than
 * MAX_STALE_FILES non-template files means the name collides with a REAL repo,
 * and the item errors before ANY write. Never reuse a real repo's name.
 *
 * Per-item author identity: author.tokenEnv names the .env variable whose token
 * overrides the gh auth for the item; author.git is its commit identity.
 */
const chalk = require('chalk').default;

const { repoBlock } = require('@omega.js/config');
const { pollUntil } = require('@omega.js/devkit/poll');
const { change } = require('../../../lib/change.js');
const { loadTemplate } = require('../templates/index.js');

/**
 * Maximum non-template ("stale") files tolerated before the handler
 * refuses to manage the repo: the cap that stops a name collision from
 * overwriting or wiping a real project. Legit parasite repos sit at 0–2
 * stale files after a template change.
 */
const MAX_STALE_FILES = 10;

/**
 * The `.env` key that holds the item's own GitHub token, which its
 * `author.tokenEnv` names, or null for the default gh auth when that is absent.
 * Any other value, the empty string included, is a name: unset, it fails the
 * item before any API call.
 */
function ownKeyOf(item, { env }) {
  const keyName = item.author?.tokenEnv;
  if (keyName === undefined) {
    return null;
  }

  if (!env[keyName]) {
    throw new Error(`seo item ${item.name}: author.tokenEnv names ${keyName}, which is not set in .env`);
  }

  return keyName;
}

/**
 * Poll for the repo after creation. `gh repo create` can silently create under
 * the authenticated user when the owner is a user account the token doesn't
 * control, so a repo that never appears fails naming the owner.
 */
function waitForRepo(api, slug, owner, keyName) {
  return pollUntil({
    attempts: 3,
    delayMs: 1500,
    check: () => api.getRepo(slug, keyName),
    failure: () => `repo not created at ${slug}: is "${owner}" an org (or user) this token can create repos in? `
      + `it may have been created under the authenticated account instead`,
  });
}

/**
 * What a repo holds of the things an item manages, all of it read before the first write.
 *
 * @param {object} api - The seo client
 * @param {string} slug - `owner/name`
 * @param {string|null} keyName - The key of the item's own token
 * @param {object} repo - GitHub's record of the repo
 * @param {{ files: object[], topics: boolean }} managed - The template's files, and whether the item names topics
 * @returns {Promise<{ stale: string[], contents: Map<string, object|null>, topics: string[], starred: boolean }>}
 * @throws {Error} A list that cannot be read, or one with more files of its own than a parasite repo has
 */
async function readRepo(api, slug, keyName, repo, { files, topics }) {
  const templatePaths = new Set(files.map((file) => file.path));

  const tree = await api.getTree(slug, keyName, repo.default_branch);
  const stale = tree.filter((entry) => entry.type === 'blob' && !templatePaths.has(entry.path)).map((entry) => entry.path);
  if (stale.length > MAX_STALE_FILES) {
    throw new Error(
      `refusing to manage: ${stale.length} non-template files exceed cap of ${MAX_STALE_FILES}: `
      + `this looks like a real repo with a name collision, not a parasite repo we created`,
    );
  }

  const contents = new Map();
  for (const path of templatePaths) {
    contents.set(path, await api.getContents(slug, path, keyName));
  }

  return {
    stale,
    contents,
    topics: topics ? await api.getTopics(slug, keyName) : [],
    starred: await api.isStarred(slug, keyName),
  };
}

/**
 * Reconcile one content item to its repo.
 *
 * @param {object} context - Handler context
 * @param {string} owner - The repo's owner
 * @param {object} item - The content item
 * @throws {Error} A read that failed: nothing is written in the repo after it
 */
async function reconcileItem(context, owner, item) {
  const { seoApi: api, brandConfig, options = {} } = context;
  const { env = process.env } = options;

  const slug = `${owner}/${item.name}`;
  const keyName = ownKeyOf(item, { env });
  const description = item.description || '';

  // Every file's content first, so a template that breaks does so before anything is written
  const data = { ...item, owner, brand: brandConfig.brand };
  const files = loadTemplate(item.template || 'developer-tool').files
    .map((file) => ({ path: file.path, content: file.generate ? file.generate(data) : file.content }));

  let repo = await api.getRepo(slug, keyName);
  if (!repo) {
    const made = await change(context, {
      what: `create the repo ${slug}`,
      write: async () => {
        await api.createRepo(slug, description, keyName);
        return waitForRepo(api, slug, owner, keyName);
      },
    });
    if (!made && !options.dryRun) return;
    repo = made?.answer ?? null;
  }

  // Null on a dry run alone: a repo that would be made holds its description and nothing else
  const held = repo
    ? await readRepo(api, slug, keyName, repo, { files, topics: Boolean(item.topics?.length) })
    : { stale: [], contents: new Map(), topics: [], starred: false };

  const commit = (fields) => ({
    ...fields,
    ...(item.author?.git ? { author: item.author.git, committer: item.author.git } : {}),
  });

  // Template files (content-compared; unchanged files skipped)
  let refused = false;
  for (const { path, content } of files) {
    const current = held.contents.get(path);
    if (current && Buffer.from(current.content, 'base64').toString() === content) continue;

    const made = await change(context, {
      what: `${current ? 'update' : 'add'} ${path} in ${slug}`,
      write: () => api.putContents(slug, path, commit({
        message: `${current ? 'Update' : 'Add'} ${path}`,
        content: Buffer.from(content).toString('base64'),
        ...(current ? { sha: current.sha } : {}),
      }), keyName),
    });
    if (!made && !options.dryRun) refused = true;
  }

  // The (few, guardrail-capped) stale files, once each file that takes their place is in
  if (refused && held.stale.length > 0) {
    console.log(`      ${chalk.dim(`⊘ Its old files stay until every new one is in: ${held.stale.join(', ')}`)}`);
  }
  for (const path of refused ? [] : held.stale) {
    await change(context, {
      what: `remove ${path} from ${slug}`,
      write: async () => {
        const { sha } = await api.getContents(slug, path, keyName);
        return api.deleteContents(slug, path, commit({ message: `Remove ${path}`, sha }), keyName);
      },
    });
  }

  // Repo settings: the API returns null for an empty field
  const wanted = { description, homepage: item.cta?.platform || item.cta?.url || brandConfig.brand?.url || '' };
  const settings = repo || { description };
  const differing = Object.keys(wanted).filter((field) => (settings[field] || '') !== wanted[field]);
  if (differing.length > 0) {
    await change(context, {
      what: `set the ${differing.join(' and ')} of ${slug}`,
      write: () => api.patchRepo(slug, wanted, keyName),
    });
  }

  // Topics: order-insensitive compare
  const sorted = (topics) => [...topics].sort().join(',');
  if (item.topics?.length && sorted(held.topics) !== sorted(item.topics)) {
    await change(context, {
      what: `set the topics of ${slug}: ${item.topics.join(', ')}`,
      write: () => api.putTopics(slug, item.topics, keyName),
    });
  }

  // Star as the author (token) user
  if (!held.starred) {
    await change(context, {
      what: `star ${slug}`,
      write: () => api.starRepo(slug, keyName),
    });
  }
}

module.exports = async (context) => {
  const { seoContent: content, brandConfig, changes } = context;

  const defaultOwner = repoBlock(brandConfig)?.owner;
  const failures = [];

  for (const [index, item] of content.entries()) {
    const owner = item.owner || defaultOwner;
    const slug = `${owner || '?'}/${item.name || '?'}`;
    console.log(`      [${index + 1}/${content.length}] ${chalk.cyan(slug)}`);

    // An item that cannot be read ends alone: the items are independent
    const before = changes.length;
    try {
      if (!owner || !item.name) throw new Error('missing owner or name (set item.owner or repo.owner)');

      await reconcileItem(context, owner, item);
      if (changes.length === before) console.log(`      ${chalk.green('✓')} In sync`);
    } catch (error) {
      if (error?.stopped) throw error;
      console.log(`      ${chalk.red('✗')} ${error.message}`);
      failures.push({ said: `${slug}: ${error.message}`, refused: Boolean(error.refused) });
    }
  }

  if (failures.length > 0) {
    return {
      status: 'error',
      error: failures.map(({ said }) => said).join('; '),
      refused: failures.every(({ refused }) => refused),
    };
  }
};
