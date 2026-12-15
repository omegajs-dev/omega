/**
 * GET /omega/verts/serve - Serve a house vert unit (public)
 *
 * Answers one self-contained HTML unit, or 204 on no fill. How one is picked:
 * docs/backend/verts.md § Selection pipeline.
 * Query params:
 *   parent: the requesting page's host (eligibility, postMessage origin, utm_source fallback)
 *   brand: the requesting brand's id (becomes the click's utm_source)
 *   tags: comma-separated contextual tags, matched against a vert's targeting
 *   width, height, theme: optional hints (px, px, 'light' | 'dark')
 *   vertId: optional pin to a specific vert, served only if eligible
 */
import { getInventory, selectVert, normalizeHost, normalizeOrigin, normalizeBrandId, parseTags, renderVertUnit } from '../utils.js';

export default async ({ ctx, omega, data, analytics }) => {

  const parentHost = normalizeHost(data.parent);
  const brandId = normalizeBrandId(data.brand);
  const tags = parseTags(data.tags);

  // Select from the cached inventory
  const verts = await getInventory(omega);
  const vert = selectVert(verts, { parentHost, tags, vertId: data.vertId });

  // No fill — the host's fallback ladder moves on
  if (!vert) {
    return ctx.respond('', { code: 204 });
  }

  // Clicks route through the fail-closed redirect (UTM'd, stored link only)
  const redirectUrl = new URL(`${omega.getApiUrl()}/omega/verts/redirect`);
  redirectUrl.searchParams.set('id', vert.id);

  if (parentHost) {
    redirectUrl.searchParams.set('parent', parentHost);
  }

  // The host brand's id rides through to the click: the redirect route tags
  // the stored link with it as utm_source (parent host is the fallback)
  if (brandId) {
    redirectUrl.searchParams.set('brand', brandId);
  }

  // Track the view server-side (Analytics lane — no gtag inside the frame)
  analytics.event('verts/serve', { action: 'view', vertId: vert.id, parent: parentHost });

  ctx.log('verts/serve: Serving vert', { vertId: vert.id, parent: parentHost, tags });

  const html = await renderVertUnit({
    vert,
    redirectUrl: redirectUrl.toString(),
    // Port-preserving origin from the RAW parent param — normalizeHost strips
    // ports (right for eligibility/UTM, wrong for postMessage targeting)
    parentOrigin: normalizeOrigin(data.parent),
    width: data.width,
    height: data.height,
    theme: data.theme,
  });

  return ctx.respond(html, { log: false });
};
