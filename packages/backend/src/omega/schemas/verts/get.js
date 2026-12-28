/**
 * Schema for GET /verts
 */
// The one Omega instance: a schema loads per request, long after boot
import omega from '../../index.js';

export default() => ({
  id: { type: 'string', default: '' },
  ...omega.utilities.listFields({ limit: 100 }),
});
