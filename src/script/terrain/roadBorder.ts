/**
 * Where a tile ends, for its street layout (roadLayout.ts). Each tile is laid
 * out by itself, so what it does to a road near its border the next tile
 * cannot know. Both know the same roads cross the border, though, as wide as
 * baked: from those alone each works out how wide the road is right there.
 */

import { EnuBasis, ecefToEnu, ecefToGeodetic, enuToEcef, geodeticToEcef } from './geodesy';
import { PBR_ROAD_END_FLOATS } from './pbr';
import { TileKey, tileAtLonLat, tileBounds, tileKeyString } from './tiling';

export type Place = readonly [number, number, number];

/** A tile's four borders in its own axes, each its two corners with the middle between them: a parallel is curved. */
export type TileSides = ReadonlyArray<readonly [Place, Place, Place]>;

/** From the middle of tile `id` at `heightM` to a place at the same height, in the tiles' axes. */
function placer(id: TileKey, heightM: number, basis: EnuBasis): (lat: number, lon: number) => Place {
    const { west, south, east, north } = tileBounds(id);
    const at = (lat: number, lon: number) => ecefToEnu(basis, geodeticToEcef(lat, lon, heightM));
    const o = at((south + north) / 2, (west + east) / 2);
    return (lat, lon) => {
        const p = at(lat, lon);
        return [p.e - o.e, p.u - o.u, o.n - p.n];
    };
}

/** `basis` is the one the pyramid was baked in. */
export function tileSides(id: TileKey, heightM: number, basis: EnuBasis): TileSides {
    const { west, south, east, north } = tileBounds(id);
    const at = placer(id, heightM, basis);
    const lat = (south + north) / 2, lon = (west + east) / 2;
    return [
        [at(south, west), at(south, lon), at(south, east)],
        [at(north, west), at(north, lon), at(north, east)],
        [at(south, west), at(lat, west), at(north, west)],
        [at(south, east), at(lat, east), at(north, east)],
    ];
}

/** The tiles a bridge sidecar's road decks reach into from tile `id`, and how far off their middles are. */
export function tilesUnderDecks(
    id: TileKey, roadEnds: Float32Array | undefined, heightM: number, basis: EnuBasis,
): Array<{ id: TileKey; offset: Place }> {
    const out = new Map<string, { id: TileKey; offset: Place }>();
    if (!roadEnds) {
        return [];
    }
    const { west, south, east, north } = tileBounds(id);
    const at = placer(id, heightM, basis);
    const o = ecefToEnu(basis, geodeticToEcef((south + north) / 2, (west + east) / 2, heightM));
    for (let i = 0; i + 2 < roadEnds.length; i += PBR_ROAD_END_FLOATS) {
        const { x, y, z } = enuToEcef(basis, { e: o.e + roadEnds[i], u: o.u + roadEnds[i + 1], n: o.n - roadEnds[i + 2] });
        const g = ecefToGeodetic(x, y, z);
        const other = tileAtLonLat(id.z, g.lon, g.lat);
        const key = tileKeyString(other);
        if (key !== tileKeyString(id) && !out.has(key)) {
            const b = tileBounds(other);
            out.set(key, { id: other, offset: at((b.south + b.north) / 2, (b.west + b.east) / 2) });
        }
    }
    return [...out.values()];
}
