import { scatterTileFromCover } from './coverScatter';
import { CoverPlanReply, INSTANCE_FLOATS, ScatterReply, ScatterRequest, ScatterTests, scatterTests } from './scatterClient';
import { layPatches } from './scatterPatches';
import { PatchSpec, generateInstances } from './treeGenerate';

interface Tile {
    tests: ScatterTests;
    patches: number[];
}

const tiles = new Map<number, Tile>();
const patches = new Map<number, { tile: Tile; spec: PatchSpec }>();

/** Generates scatter patches off the main thread; see ScatterWorkerClient. */
self.onmessage = (event: MessageEvent<ScatterRequest>) => {
    const m = event.data;
    if (m.kind === 'tile') {
        tiles.set(m.tile, { tests: scatterTests(m.keepOff), patches: [] });
    } else if (m.kind === 'patch') {
        const tile = tiles.get(m.tile);
        if (tile) {
            tile.patches.push(m.patch);
            patches.set(m.patch, { tile, spec: m.spec });
        }
    } else if (m.kind === 'close') {
        for (const p of tiles.get(m.tile)?.patches ?? []) {
            patches.delete(p);
        }
        tiles.delete(m.tile);
    } else if (m.kind === 'cover') {
        const { landPositions, landAttrs, quantScale } = scatterTileFromCover(m.ground, m.cover);
        const ground = { landPositions, landAttrs, quantScale };
        const layout = layPatches(ground, m.densityScale, m.cellsPerSide);
        const reply: CoverPlanReply = { job: m.job, plan: { ground, layout } };
        self.postMessage(reply, {
            transfer: [landPositions.buffer, landAttrs.buffer, ...layout.patches.flatMap(p => [p.tris.buffer, p.cdf.buffer])] as ArrayBuffer[],
        });
    } else {
        const reply = generate(m.patch, m.from, m.to, m.positions);
        self.postMessage(reply, { transfer: [reply.batch!.data.buffer] });
    }
};

function generate(id: number, from: number, to: number, positions?: Int16Array): ScatterReply {
    const patch = patches.get(id);
    const data = new Float64Array(patch ? (to - from) * INSTANCE_FLOATS : 0);
    let at = 0;
    if (patch) {
        generateInstances(positions ? { ...patch.spec, positions } : patch.spec, from, to, (rock, ...instance) => {
            data[at] = rock ? 1 : 0;
            data.set(instance, at + 1);
            at += INSTANCE_FLOATS;
        }, patch.tile.tests.excluded, patch.tile.tests.lowOnly, Infinity, patch.tile.tests.onGrass);
    }
    // A patch of a tile closed meanwhile has nobody waiting for it.
    return { patch: id, batch: { to, data: data.slice(0, at) } };
}
