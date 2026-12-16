/**
 * The built-in MCP tools, one list assembled from the file of each concern beside this one.
 *
 * Each tool maps to a @omega.js/backend route with method, path, and JSON Schema for inputs.
 * annotations.readOnlyHint / destructiveHint control Claude Desktop's read/write categorization.
 * A new built-in tool goes into its concern's file.
 */
const firestore = require('./firestore.js');
const messaging = require('./messaging.js');
const users = require('./users.js');
const marketing = require('./marketing.js');
const payments = require('./payments.js');
const posts = require('./posts.js');
const operations = require('./operations.js');

module.exports = [...firestore, ...messaging, ...users, ...marketing, ...payments, ...posts, ...operations];
