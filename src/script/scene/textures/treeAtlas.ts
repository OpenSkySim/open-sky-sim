import * as THREE from 'three';
import { SPECIES_COUNT, Species, generateTreeSprite } from '../vegetation/treeSprites';
import { buildSpriteAtlas } from './spriteAtlas';

/**
 * One shared atlas for every tree species' five elevation views (see
 * spriteAtlas.ts for the layout and treeBillboardVP.ts for how a view is
 * picked), so a tile's whole forest is a single instanced draw.
 */
let atlasPromise: Promise<THREE.Texture> | undefined;

/** Lazily rasterises and caches the one shared tree atlas. */
export function getTreeAtlas(): Promise<THREE.Texture> {
    atlasPromise ??= buildSpriteAtlas(SPECIES_COUNT, (kind, view) => generateTreeSprite(kind as Species, view), 'tree');
    return atlasPromise;
}
