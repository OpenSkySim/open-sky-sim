import * as THREE from 'three';
import { ROCK_SHAPE_COUNT, RockShape, generateRockSprite } from '../vegetation/stoneSprites';
import { buildSpriteAtlas } from './spriteAtlas';

/**
 * One shared atlas for every stone shape's five elevation views, laid out
 * like the tree atlas (see spriteAtlas.ts) so treeBillboardVP.ts draws stones
 * with no shader changes - only this atlas and stones.ts's instance geometry
 * differ from a tree's.
 */
let atlasPromise: Promise<THREE.Texture> | undefined;

/** Lazily rasterises and caches the one shared stone atlas. */
export function getStoneAtlas(): Promise<THREE.Texture> {
    atlasPromise ??= buildSpriteAtlas(ROCK_SHAPE_COUNT, (kind, view) => generateRockSprite(kind as RockShape, view), 'stone');
    return atlasPromise;
}
