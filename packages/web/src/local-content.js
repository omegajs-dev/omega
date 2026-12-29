/**
 * The posts made or changed on this computer: a local backend keeps them and their pictures in
 * the target's ignored `.omega/local-content/` (localContentDir), at their paths from the
 * website's folder, and `omega dev` shows them as the website's own. Development only: no
 * production build calls anything here. Other files kept there are not shown.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const Logger = require('@omega.js/devkit/logger');
const reads = require('@omega.js/devkit/reads');
const { PICTURES, undated } = require('@omega.js/devkit/post-picture');
const { isInside } = require('@omega.js/devkit/typed-path');
const { watchFiles } = require('@omega.js/devkit/watch');
const { localContentDir } = require('@omega.js/config');
const { BUILT_IN_COLLECTIONS } = require('./collections.js');
const { permalinkOf, servedUrl } = require('./consumer-scan.js');
const { collectionDocuments, COLLECTIONS } = require('./limit-collections.js');
const { jekyllPermalink } = require('./page-url.js');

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
 * The address a template is served at, by the one rule that works it out for every template.
 * @param {object} data - its data, or the part of it a file alone tells: `page` and `permalink`
 * @returns {string|null} e.g. `/blog/my-post`. Null for none, and for one written in Liquid, which only its render tells
 */
function addressOf(data) {
  const permalink = jekyllPermalink(data, BUILT_IN_COLLECTIONS);
  return typeof permalink === 'string' && /^\/[^{}]*$/.test(permalink) ? servedUrl(permalink) : null;
}

/**
 * @param {string} file - a post's file
 * @param {string} text - what it holds
 * @returns {{ file: string, template: string, address: string|null, savedAt: number }} `template` is the absolute path its template stands at
 */
function savedPost(file, text) {
  const page = { inputPath: file.replaceAll(path.sep, '/'), fileSlug: undated(path.parse(file).name) };
  return { file, template: file, address: addressOf({ page, permalink: permalinkOf(text) ?? undefined }), savedAt: fs.statSync(file).mtimeMs };
}

/**
 * Add each local post as a virtual template, the road the samples take. The website's own file
 * steps aside for its local copy, and any file for a post saved later that has its address: two
 * files at one address stop Eleventy's whole build.
 * @param {object} eleventyConfig
 * @param {{ consumerDir: string }} options - the site src dir, the Eleventy input
 * @returns {Map<string, string>} each post's text by the absolute path of its template, which has no file to read it from
 */
function addLocalPosts(eleventyConfig, { consumerDir }) {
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
    return { ...savedPost(file, text), template };
  });
  if (!local.length) return texts;

  // The post shown at each address a local one has. Asked anew before every build: a post of the
  // website's own is saved with no new config
  const shown = new Map();
  eleventyConfig.on('eleventy.before', () => {
    const own = collectionDocuments(consumerDir, 'posts').filter((file) => !copied.has(file)).map((file) => savedPost(file, fs.readFileSync(file, 'utf8')));
    const last = new Map([...own, ...local].sort((a, b) => a.savedAt - b.savedAt).map((post) => [post.address, post]));
    local.filter(({ address }) => address).forEach(({ address }) => shown.set(address, last.get(address)));
  });

  // An explicit `false` drops the template before it renders
  eleventyConfig.addPreprocessor('omega-content-copies', '*', (data) => {
    const template = path.resolve(data.page.inputPath);
    if (copied.has(template)) return false;

    const post = shown.get(addressOf(data));
    if (!post || post.template === template) return undefined;

    const aside = local.find((entry) => entry.template === template)?.file ?? template;
    const [shownName, asideName] = [post.file, aside].map((file) => path.relative(path.dirname(consumerDir), file));
    logger.warn(`Two files have the address ${post.address}. The post saved last is shown, ${shownName}, and ${asideName} steps aside`);
    return false;
  });

  return texts;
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
