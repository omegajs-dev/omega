/**
 * The body of a page the real build rendered, for a page case's `html`. Its
 * scripts and linked assets go: the case loads the modules it is about itself,
 * and the fixture's asset names are no real files.
 */
const cheerio = require('cheerio');

/**
 * @param {string} html - the built page
 * @returns {string}
 */
function builtBody(html) {
  const $ = cheerio.load(html);
  $('script, link').remove();

  return $('body').html();
}

module.exports = { builtBody };
