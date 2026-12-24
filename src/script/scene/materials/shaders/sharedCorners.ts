/**
 * The land program where facets share their corners (TILE_PAGES, see
 * landWeld.ts). A corner's normal is then only right for the facet it leads,
 * so what comes of the normal is flat, read from the leading corner, and
 * what mixes it with a place on the facet is put together per fragment. The
 * tiles still drawn as a soup, every corner knowing its facet's normal, get
 * the same from plain varyings.
 */
export const SHARED_CORNERS = `
#ifdef TILE_PAGES
  #define PER_FACET flat varying
  /** The facet's normal, and uLodUnder. */
  PER_FACET vec4 vFacet;
  /** The rim light's colour on this facet, to be scaled by the angle. */
  PER_FACET vec3 vRim;
  varying float vBacklit;
#else
  #define PER_FACET varying
#endif
`;

/** In place of vFacetUp. */
export const SHARED_CORNERS_FACET = `
#ifdef TILE_PAGES
  #define vFacetUp vFacet.y
#endif
`;

/** The rim light, added to facetLight; the vertex program's fresnel, per fragment. */
export const SHARED_CORNERS_LIGHT = `
#ifdef TILE_PAGES
    if (vBacklit > 0.0) {
      float graze = 1.0 - max(dot(vFacet.xyz, -normalize(vHazeRay)), 0.0);
      facetLight += vRim * (graze * graze * graze * vBacklit);
    }
#endif
`;
