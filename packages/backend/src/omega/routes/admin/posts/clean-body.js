/**
 * The body rule POST and PUT /admin/posts share: the layout prints the title
 * itself, so a heading that repeats it goes, then blank runs collapse.
 */
const { escapeRegex } = require('@omega.js/devkit/escape-regex');

/**
 * A post body as it is written to the post file.
 * @param {string} body - The body as sent (markdown).
 * @param {string} title - The post's title; '' strips no heading.
 * @returns {string}
 */
function cleanBody(body, title) {
  const heading = title && new RegExp(`^# +${escapeRegex(title)}[ \\t]*$`, 'im');

  return (heading ? body.replace(heading, '') : body)
    .replace(/\n\n\n+/g, '\n\n')
    .trim();
}

module.exports = { cleanBody };
