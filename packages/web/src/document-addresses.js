/**
 * The address of each file of a website, as the file alone tells it, and the rule that an
 * address belongs to one file. `omega build`, `omega test` and `omega deploy` stop on two
 * files with one before anything is made, where Eleventy would tell it at the end of a
 * build. `omega dev` lets the one saved last show (local-content.js).
 */
const fs = require('node:fs');
const path = require('node:path');
const { undated } = require('@omega.js/devkit/post-picture');
const { everyCollection } = require('./collections.js');
const { permalinkOf, scanConsumerPages, servedUrl, findPermalinkCollisions } = require('./consumer-scan.js');
const { collisionMessage } = require('./decisions.js');
const { collectionDocuments } = require('./limit-collections.js');
const { jekyllPermalink } = require('./page-url.js');

// An address written in Liquid is known to its render alone
const isKnown = (permalink) => typeof permalink === 'string' && /^\/[^{}]*$/.test(permalink);

/**
 * The address a template is served at, by the one rule that works it out for every template.
 * @param {object} data - its data, or the part of it a file alone tells: `page` and `permalink`
 * @param {object[]} [collections] - the brand's own collections (readCollections' output)
 * @returns {string|null} e.g. `/blog/my-post`. Null for none, and for one written in Liquid
 */
function addressOf(data, collections) {
  const permalink = jekyllPermalink(data, everyCollection(collections));
  return isKnown(permalink) ? servedUrl(permalink) : null;
}

/**
 * The address of a collection's document.
 * @param {string} file - its absolute path
 * @param {string} text - what it holds
 * @param {object[]} [collections] - as addressOf() takes them
 * @returns {string|null} as addressOf() answers it
 */
function documentAddress(file, text, collections) {
  const name = undated(path.parse(file).name);
  // An index file goes by its folder's name, as it does to Eleventy
  const fileSlug = name === 'index' ? undated(path.basename(path.dirname(file))) : name;

  return addressOf({ page: { inputPath: file.replaceAll(path.sep, '/'), fileSlug }, permalink: permalinkOf(text) ?? undefined }, collections);
}

/**
 * Every document of a website, whatever collection it is in.
 * @param {string} consumerDir - the site src dir
 * @param {object[]} [collections] - as addressOf() takes them
 * @returns {string[]} absolute file paths
 */
function websiteDocuments(consumerDir, collections) {
  return everyCollection(collections).flatMap(({ name }) => collectionDocuments(consumerDir, name, collections));
}

/**
 * Stop on an address that more than one file has: a page, or a document of any collection.
 * @param {object} site
 * @param {string} site.consumerDir - the site src dir
 * @param {object[]} [site.collections] - as addressOf() takes them
 * @throws {Error} one line for each such address, with its files and what to do
 */
function assertOneFilePerAddress({ consumerDir, collections }) {
  const documents = websiteDocuments(consumerDir, collections)
    .map((file) => ({ file, url: documentAddress(file, fs.readFileSync(file, 'utf8'), collections) }));
  const pages = [...scanConsumerPages(consumerDir), ...documents]
    .filter(({ url }) => isKnown(url))
    .map(({ file, url }) => ({ label: path.relative(consumerDir, file), url }));
  const collisions = findPermalinkCollisions({ pages, framework: [] });

  if (collisions.length) {
    throw new Error(collisions.map(collisionMessage).join('\n'));
  }
}

module.exports = { addressOf, documentAddress, websiteDocuments, assertOneFilePerAddress };
