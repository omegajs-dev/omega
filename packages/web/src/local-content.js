/**
 * The posts made or changed on this computer: a local backend keeps them and their pictures in
 * the target's ignored `.omega/local-content/` (localContentDir), at their paths from the
 * website's folder, and `omega dev` shows them as the website's own. Of two files with one
 * address it shows the one saved last. Development only: no production build calls anything
 * here. Other files kept there are not shown.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const Logger = require('@omega.js/devkit/logger');
const reads = require('@omega.js/devkit/reads');
const { PICTURES } = require('@omega.js/devkit/post-picture');
const { isInside } = require('@omega.js/devkit/typed-path');
const { watchFiles } = require('@omega.js/devkit/watch');
const { localContentDir } = require('@omega.js/config');
const { addressOf, documentAddress, websiteDocuments } = require('./document-addresses.js');
const { collectionDocuments, COLLECTIONS } = require('./limit-collections.js');

const logger = new Logger('local-content');

const POSTS_DIR = COLLECTIONS.posts.dir;

// Where the templates of local posts stand in the input dir. No file is there, and a copy
// never stands at the path of the file it copies, which Eleventy refuses
const TEMPLATES_DIR = 'omega-copies';

/**
 * @param {string} consumerDir - the site src dir
 * @returns {string} the folder that stands in for it, holding the local copies
 */
function localSource(consumerDir) {
  return path.join(localContentDir(path.dirname(consumerDir)), 'src');
}

/**
 * @param {string} consumerDir - the site src dir
 * @returns {string} the folder of the local posts' pictures
 */
function localPicturesDir(consumerDir) {
  return path.resolve(localSource(consumerDir), `.${PICTURES}`);
}

/**
 * Is there a local picture at an address? Asked at render time, as the website's own are.
 * @param {string} consumerDir - the site src dir
 * @param {string} address - e.g. `/assets/images/blog/post-1/my-post.jpg`
 * @returns {boolean}
 */
function hasLocalPicture(consumerDir, address) {
  const file = path.join(localSource(consumerDir), address);
  return isInside(localPicturesDir(consumerDir), file) && fs.existsSync(file);
}

/**
 * @param {string} file - a document's file
 * @param {string} text - what it holds
 * @param {object[]} collections - the brand's own collections (readCollections' output)
 * @returns {{ file: string, template: string, address: string|null, savedAt: number }} `template` is the absolute path its template stands at
 */
function savedDocument(file, text, collections) {
  return { file, template: path.resolve(file), address: documentAddress(file, text, collections), savedAt: fs.statSync(file).mtimeMs };
}

/**
 * Add each local post as a virtual template, the road the samples take, and let one file alone
 * stand at each address.
 * @param {object} eleventyConfig
 * @param {object} options
 * @param {string} options.consumerDir - the site src dir, the Eleventy input
 * @param {object[]} options.collections - the brand's own collections (readCollections' output)
 * @returns {Map<string, string>} each post's text by the absolute path of its template, which has no file to read it from
 */
function addLocalPosts(eleventyConfig, { consumerDir, collections }) {
  const source = localSource(consumerDir);
  const texts = new Map();
  const copied = new Set();

  // Captured for the watch, which the walk itself is not: a new, changed or gone post builds the config again
  reads.dirExists(path.join(source, POSTS_DIR));

  const local = collectionDocuments(source, 'posts').map((file) => {
    const name = path.relative(source, file);
    const template = path.resolve(consumerDir, TEMPLATES_DIR, name);
    const text = reads.read(file);

    eleventyConfig.addTemplate(`${TEMPLATES_DIR}/${name.replaceAll(path.sep, '/')}`, text);
    texts.set(template, text);
    copied.add(path.resolve(consumerDir, name));
    return { ...savedDocument(file, text, collections), template };
  });

  showLastSaved(eleventyConfig, { consumerDir, collections, local, copied });
  return texts;
}

/**
 * Let one file alone stand at each address, since two stop Eleventy's whole build. The website's
 * own file steps aside for its local copy, a document for the one saved last, and a page or a
 * sample for a local post. A page beside a document of the website's own is Eleventy's to name.
 * @param {object} eleventyConfig
 * @param {object} options - `consumerDir` and `collections`, as addLocalPosts() takes them
 * @param {object[]} options.local - the local posts, as savedDocument() answers them
 * @param {Set<string>} options.copied - the absolute paths of the website's own files that have a local copy
 */
function showLastSaved(eleventyConfig, { consumerDir, collections, local, copied }) {
  const read = new Map();
  let documents = new Map();
  let shown = new Map();

  // A file's text is read again only once it was saved again
  const ownDocument = (file) => {
    if (read.get(file)?.savedAt !== fs.statSync(file).mtimeMs) {
      read.set(file, savedDocument(file, fs.readFileSync(file, 'utf8'), collections));
    }
    return read.get(file);
  };

  // Asked anew before every build: a file of the website's own is saved with no new config
  eleventyConfig.on('eleventy.before', () => {
    const own = websiteDocuments(consumerDir, collections).filter((file) => !copied.has(path.resolve(file))).map(ownDocument);
    const all = [...own, ...local].filter(({ address }) => address).sort((a, b) => a.savedAt - b.savedAt);
    documents = new Map(all.map((entry) => [entry.template, entry]));
    shown = new Map(all.map((entry) => [entry.address, entry]));
  });

  // An explicit `false` drops the template before it renders
  eleventyConfig.addPreprocessor('omega-content-copies', '*', (data) => {
    const template = path.resolve(data.page.inputPath);
    if (copied.has(template)) return false;

    const last = shown.get(addressOf(data, collections));
    if (!last || last.template === template) return undefined;

    const aside = documents.get(template);
    if (!aside && !local.some(({ address }) => address === last.address)) return undefined;

    const [shownName, asideName] = [last.file, aside?.file ?? template].map((file) => path.relative(path.dirname(consumerDir), file));
    logger.warn(`Two files have the address ${last.address}. The post saved last is shown, ${shownName}, and ${asideName} steps aside`);
    return false;
  });
}

/**
 * Tell Eleventy's watch of each local post that is saved or gone: it leaves out what the
 * target's `.gitignore` names, and `.omega/` is. A gone one is told as a change, since
 * Eleventy builds nothing for a delete.
 * @param {object} options
 * @param {string} options.consumerDir - the site src dir
 * @param {number} options.since - when Eleventy began to read, in ms
 * @param {function} options.tell - (file, event) => void
 * @returns {{ close: function }} the live watch
 */
function watchLocalPosts({ consumerDir, since, tell }) {
  return watchFiles({
    paths: path.join(localSource(consumerDir), POSTS_DIR),
    since,
    quietMs: 0,
    onChange: (changes) => changes.forEach(({ file, event }) => tell(file, event === 'unlink' ? 'change' : event)),
  });
}

/**
 * Copy each local picture into the built site as it is saved. One that is gone leaves its
 * place to the website's own picture there, if it has one.
 * @param {object} options
 * @param {string} options.consumerDir - the site src dir
 * @param {string} options.outDir - the built site
 * @param {number} options.since - when the pictures of the boot were copied, in ms
 * @param {function} options.onCopied - () => void, once a batch is in place
 * @returns {{ close: function }} the live watch
 */
function watchLocalPictures({ consumerDir, outDir, since, onCopied }) {
  const dir = localPicturesDir(consumerDir);

  return watchFiles({
    paths: dir,
    since,
    onChange: async (changes) => {
      try {
        for (const { file } of changes) {
          const name = path.relative(dir, file);
          const shown = path.join(outDir, PICTURES, name);
          const source = [file, path.join(consumerDir, PICTURES, name)].find((from) => jetpack.exists(from) === 'file');

          if (source) jetpack.copy(source, shown, { overwrite: true });
          else jetpack.remove(shown);
        }
        await onCopied();
      } catch (error) {
        logger.error('Copying local pictures failed:', error);
      }
    },
  });
}

module.exports = { localPicturesDir, hasLocalPicture, addLocalPosts, watchLocalPosts, watchLocalPictures };
