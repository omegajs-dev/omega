/**
 * Schema for POST /background-jobs
 */
export default () => ({
  name: { type: 'string', required: true, max: 100 },
  // What the job's own schema then checks, src/schemas/jobs/<name>/post.js, which says too
  // what of it keeps its spaces
  data: { type: 'object', default: {}, trim: false },
});
