import * as THREE from 'three';
import { ATLAS_CELL_PX, TREE_VIEWS, TreeView, atlasCell, atlasGrid } from '../vegetation/treeSprites';

/**
 * The layout of a sprite atlas, carried on its texture as `userData.atlasGrid`
 * - (cols, rows) of cells - so a tree billboard material reads it from the map
 * it is given (see materials.ts's uAtlasGrid) instead of every atlas having
 * to share one fixed shape.
 */
export interface SpriteAtlasUserData {
    atlasGrid: [number, number];
}

/** The grid an atlas texture was laid out on: (1, 1) for any other texture. */
export function atlasGridOf(texture: THREE.Texture | null | undefined): [number, number] {
    return (texture?.userData as Partial<SpriteAtlasUserData> | undefined)?.atlasGrid ?? [1, 1];
}

function loadSvgImage(svg: string, what: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`Failed to rasterise ${what} sprite SVG`));
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
}

/**
 * How far, in pixels, edge colours are bled into the transparent pixels
 * round a sprite: the mipmap level a sprite is seen at averages a texel's
 * neighbours up to 2^level away, and past level 4 (an 8 px cell) a sprite
 * is a dot anyway.
 */
const BLEED_PX = 16;

/**
 * Fills each fully transparent pixel of `rgba` (width `w`) with the colour of
 * the nearest visible pixel in the same `cell`-sized cell, up to BLEED_PX
 * away, leaving its alpha 0. Without this a mipmap averages a thin trunk or a
 * canopy's edge with whatever colour the transparent background holds -
 * which a canvas upload leaves near-white - and far trees' bark washed out
 * to white. A breadth-first flood, so the cost is one visit per pixel.
 */
export function bleedTransparent(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, cell: number): void {
    const dist = new Uint8Array(w * h).fill(255);
    let queue: number[] = [];
    for (let i = 0; i < w * h; i++) {
        if (rgba[i * 4 + 3] > 0) {
            dist[i] = 0;
            queue.push(i);
        }
    }
    for (let d = 1; d <= BLEED_PX && queue.length > 0; d++) {
        const next: number[] = [];
        for (const i of queue) {
            const x = i % w, y = (i - x) / w;
            const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
            for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
                if (nx < 0 || ny < 0 || nx >= w || ny >= h || Math.floor(nx / cell) !== cx || Math.floor(ny / cell) !== cy) {
                    continue;
                }
                const j = ny * w + nx;
                if (dist[j] !== 255) {
                    continue;
                }
                dist[j] = d;
                rgba[j * 4] = rgba[i * 4];
                rgba[j * 4 + 1] = rgba[i * 4 + 1];
                rgba[j * 4 + 2] = rgba[i * 4 + 2];
                next.push(j);
            }
        }
        queue = next;
    }
}

/** A macrotask break, so generating many sprites does not hold one long frame. */
function yieldToFrame(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * One shared texture holding every view of `kinds` kinds of sprite,
 * laid out by treeSprites.ts's atlasCell, so a patch's whole forest (or
 * rock field) is a single instanced draw and treeBillboardVP.ts picks the
 * cell per instance per frame from the camera's elevation above it.
 * Sprites are generated one kind at a time with a break between, since a
 * detailed tree takes several milliseconds to generate.
 */
export async function buildSpriteAtlas(kinds: number, generate: (kind: number, view: TreeView) => string, what: string): Promise<THREE.Texture> {
    const [cols, rows] = atlasGrid(kinds);
    const canvas = document.createElement('canvas');
    canvas.width = cols * ATLAS_CELL_PX;
    canvas.height = rows * ATLAS_CELL_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error(`2D canvas context unavailable for the ${what} atlas`);
    }

    const jobs: Promise<void>[] = [];
    for (let kind = 0; kind < kinds; kind++) {
        for (const view of TREE_VIEWS) {
            const [col, row] = atlasCell(kind, view);
            jobs.push(loadSvgImage(generate(kind, view), what).then(img => {
                ctx.drawImage(img, col * ATLAS_CELL_PX, row * ATLAS_CELL_PX, ATLAS_CELL_PX, ATLAS_CELL_PX);
            }));
        }
        await yieldToFrame();
    }
    await Promise.all(jobs);

    // Read back (un-premultiplied) and uploaded as data, not as the canvas:
    // a canvas cannot keep a colour in a transparent pixel, which the bleed
    // needs to.
    const pixels = new Uint8Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    bleedTransparent(pixels, canvas.width, canvas.height, ATLAS_CELL_PX);
    // flipY = false: row order then matches vUv directly (see
    // treeBillboardVP.ts), rather than three.js's default bottom-up sampling.
    const texture = new THREE.DataTexture(pixels, canvas.width, canvas.height, THREE.RGBAFormat);
    texture.flipY = false;
    texture.premultiplyAlpha = false;
    // magFilter stays Nearest for a crisp close-up silhouette, but minFilter
    // needs mipmaps: a billboard is usually seen from far off and at a
    // steep angle, minifying its atlas cell to a handful of screen pixels.
    // Without mipmaps, Nearest-sampling that picks one texel per pixel mostly
    // lands on the sprite's transparent background or antialiased edge,
    // breaking a solid canopy into a sparse scatter of dots instead of a
    // blended, still-recognisably-tree-coloured blob.
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.userData = { atlasGrid: [cols, rows] } satisfies SpriteAtlasUserData;
    texture.needsUpdate = true;
    return texture;
}
