/**
 * Schema for GET /admin/posts (list, or read one)
 * Each description is also the list_posts MCP tool's (routeInputSchema()).
 */
// The one Omega instance: a schema loads per request, long after boot
import omega from '../../../index.js';

export default() => ({
  path: { type: 'string', default: '', description: 'One post\'s file in the repo, as this list answers it in path: answers that post alone, with its text' },
  // Which web target's posts to read: optional for a brand with one
  // web target, required when it runs several
  target: { type: 'string', description: 'Web target name: required only when the brand runs several web targets' },
  ...omega.utilities.listFields({ limit: 20 }),
});
