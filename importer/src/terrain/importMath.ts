/**
 * The terrain importer's arithmetic, kept free of the DOM and of Angular so it
 * can be unit tested: Web Mercator for the slippy map, and what a selected box
 * would cost to bake.
 */

export const TILE_PX = 256;
export const MIN_ZOOM = 2;
/** Matches OSM_MAX_ZOOM in tools/areaImport.ts. */
export const MAX_ZOOM = 12;
/** The pyramid's finest level, for estimating what a box will cost to bake. */
export const BAKE_ZOOM = 12;

export interface Box {
    west: number;
    south: number;
    east: number;
    north: number;
}

/** A baked area as /api/areas reports it. Duplicated in tools/areaImport.ts. */
export interface Area extends Box {
    name: string;
    /** For an area merged from several, the boxes it was merged from. */
    parts?: Box[];
    /** Its import stopped before the end: the importer offers to finish it. */
    unfinished?: boolean;
}

/** A row of the performance panel (tools/importer_server.ts /api/machines). */
export interface Machine {
    name: string;
    /** This machine; the others are bake satellites. */
    local?: boolean;
    /** Compute threads a satellite lends the bake. */
    threads?: number;
    cores: number;
    /** Busy share of all cores, 0..1. */
    cpu: number;
    memUsed: number;
    memTotal: number;
    /** Network bytes per second in and out; absent from a machine that cannot read them (or an older satellite). */
    netIn?: number;
    netOut?: number;
    /** What each compute thread is doing (tools/satellite/machineStats.ts ThreadActivity). */
    slots?: MachineThread[];
}

/**
 * How much of its busy threads' time a machine spends waiting rather than
 * computing - on downloads mostly, or the disk: 1 - cores in use / busy
 * threads. A thread that computes keeps a core busy; one that waits on I/O
 * does not. Undefined with no busy thread to judge by. An estimate: other
 * programs' load counts as the threads' work.
 */
export function waitingShare(m: Pick<Machine, 'cpu' | 'cores' | 'slots'>): number | undefined {
    const busy = (m.slots ?? []).filter(s => s.phase !== 'idle').length;
    if (busy === 0) {
        return undefined;
    }
    return Math.min(1, Math.max(0, 1 - (m.cpu * m.cores) / busy));
}

/** A network rate: bytes per second as kB/s or MB/s. */
export function rate(bytesPerS: number): string {
    return bytesPerS < 1e6 ? `${(bytesPerS / 1e3).toFixed(0)} kB/s` : `${(bytesPerS / 1e6).toFixed(1)} MB/s`;
}

export interface MachineThread {
    what: string;
    key: string;
    phase: 'idle' | 'fetching' | 'computing' | 'sending';
    ms: number;
}

/** A thread's row, as the satellite's status block has it: what, which tile, phase, for how long. */
export function threadLine(s: MachineThread): string {
    if (s.phase === 'idle') {
        return 'idle';
    }
    const sec = Math.floor(s.ms / 1000);
    const time = sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`
        : `${Math.floor(sec / 3600)}h ${String(Math.floor(sec / 60) % 60).padStart(2, '0')}m`;
    return `${s.what.padEnd(9)} ${s.key.padEnd(14)} ${s.phase.padEnd(9)} ${time}`;
}

/** Bytes as GB with one decimal. */
export const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

export function lonToWorld(lon: number, z: number): number {
    return ((lon + 180) / 360) * TILE_PX * (1 << z);
}

export function latToWorld(lat: number, z: number): number {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const s = Math.sin(clamped * Math.PI / 180);
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE_PX * (1 << z);
}

export function worldToLon(x: number, z: number): number {
    return (x / (TILE_PX * (1 << z))) * 360 - 180;
}

/**
 * A longitude brought back into [-180, 180). The map draws its tiles wrapped,
 * so panning east past New Zealand keeps rendering, but the world-pixel
 * arithmetic runs on regardless and would otherwise hand out 182 for the
 * Chatham Islands where the bake wants -178.
 */
export function wrapLon(lon: number): number {
    const w = ((lon + 180) % 360 + 360) % 360 - 180;
    return Object.is(w, -0) ? 0 : w;
}

/**
 * A box whose east edge lies past the antimeridian. The bake runs on one
 * WGS84 sheet, so such a box cannot be imported; it is kept unwrapped
 * (west in range, east above 180) so it still draws as one rectangle.
 */
export function crossesAntimeridian(b: Box): boolean {
    return b.east > 180;
}

export function worldToLat(y: number, z: number): number {
    const n = Math.PI - 2 * Math.PI * y / (TILE_PX * (1 << z));
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/** Rough ground size of a box, for the readout. */
export function boxKm(b: Box): { w: number; h: number } {
    const midLat = (b.south + b.north) / 2;
    return {
        w: (b.east - b.west) * 111.32 * Math.cos(midLat * Math.PI / 180),
        h: (b.north - b.south) * 110.57,
    };
}

/** How many z12 terrain tiles the bake will touch — the cost that matters. */
export function bakeTiles(b: Box): number {
    const span = 180 / (1 << BAKE_ZOOM);
    const nx = Math.ceil((b.east + 180) / span) - Math.floor((b.west + 180) / span);
    const ny = Math.ceil((90 - b.south) / span) - Math.floor((90 - b.north) / span);
    return Math.max(1, nx) * Math.max(1, ny);
}

/**
 * Why Import is unavailable, or undefined when it is ready.
 *
 * A greyed-out button with no reason is a guessing game, and two of these
 * are easy to hit without realising: the name field shows a placeholder
 * that reads like a value, and a box is only drawn while Shift is held.
 */
export function blockedReason(running: boolean, selection: Box | undefined, name: string): string | undefined {
    if (running) {
        return 'import running';
    }
    if (!selection) {
        return 'shift-drag on the map to choose an area';
    }
    if (crossesAntimeridian(selection)) {
        return 'crosses the antimeridian — keep the box on one side of 180°';
    }
    if (name.trim().length === 0) {
        return 'type a name for the area';
    }
    return undefined;
}

/** "west,south .. east,north — 40 x 30 km, ~12 terrain tiles" */
export function describeBox(b: Box): string {
    const km = boxKm(b);
    const where = `${b.west.toFixed(4)},${b.south.toFixed(4)} .. `
        + `${b.east.toFixed(4)},${b.north.toFixed(4)}`;
    return `${where}  —  ${km.w.toFixed(0)} x ${km.h.toFixed(0)} km, ~${bakeTiles(b)} terrain tiles`;
}

/** How far each z12 leaf of a box got (tools/importer_server.ts /api/tile-stages, tools/tileStages.ts). */
export interface TileStages {
    z: number;
    /** The stages in import order: heights, map data, mesh, roads, graded, buildings. */
    stages: string[];
    /** [x, y, index into stages] of every leaf past the first stage. */
    tiles: Array<[number, number, number]>;
}

/** Each stage's colour on the progress map, in order: cool while the data comes in, green once built. */
export const STAGE_COLOURS = [
    'rgba(150, 150, 150, 0.45)', 'rgba(170, 120, 255, 0.45)', 'rgba(255, 200, 60, 0.45)',
    'rgba(255, 140, 40, 0.5)', 'rgba(80, 200, 255, 0.5)', 'rgba(60, 220, 120, 0.55)',
];

/** A bake leaf's lon/lat box: plate carrée, 180 / 2^z degrees a side, x from -180, y from +90. */
export function leafBox(x: number, y: number, z: number): Box {
    const span = 180 / (1 << z);
    const west = x * span - 180;
    const north = 90 - y * span;
    return { west, east: west + span, north, south: north - span };
}

/** The deepest zoom, within MIN_ZOOM..MAX_ZOOM, at which `box` fits a w x h view with a margin. */
export function fitZoom(box: Box, w: number, h: number): number {
    for (let z = MAX_ZOOM; z > MIN_ZOOM; z--) {
        const bw = lonToWorld(box.east, z) - lonToWorld(box.west, z);
        const bh = latToWorld(box.south, z) - latToWorld(box.north, z);
        if (bw <= w * 0.9 && bh <= h * 0.9) {
            return z;
        }
    }
    return MIN_ZOOM;
}

/**
 * The game's map page (src/script/state/mapView.ts mapViewUrl) on the game
 * server at `base`, centred on `box` and zoomed so its width fills `widthPx`,
 * without the map's empty left pane.
 */
export function gameMapUrl(base: string, box: Box, widthPx: number): string {
    const lat = (box.south + box.north) / 2;
    const lon = (box.west + box.east) / 2;
    const widthM = (box.east - box.west) * 111_320 * Math.cos(lat * Math.PI / 180);
    const mpp = Math.max(0.5, widthM / Math.max(1, widthPx));
    return `${base}/index.html?map=1&mpp=${mpp.toPrecision(4)}&split=0&@${lat.toFixed(6)},${lon.toFixed(6)},10000a,0h,0t`;
}
