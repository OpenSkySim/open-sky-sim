import { Injectable, computed, signal } from '@angular/core';
import { Area, Box, Machine, TileStages, blockedReason } from './importMath';

/**
 * Terrain import state and the jobs behind it.
 *
 * The bake itself is the command line in tools/README.md — a local OSM
 * extract resolved (downloading it if needed) and then several stages
 * sharing one bbox, cover always included — driven by the importer server
 * (tools/importer_server.ts, tools/areaImport.ts) and reported back over server-sent events, because
 * the whole thing takes minutes, and longer on a cold cache while the
 * extract and the imagery download answer.
 *
 * A root service rather than component state, so the job, its log and the
 * selection live as long as the app does.
 */

export interface ImportProgress {
    /** Overall percentage, 0..100. */
    value: number;
    label: string;
    failed: boolean;
}

/** localStorage key for the job currently being followed, so a reload can reconnect to it. */
const JOB_STORAGE_KEY = 'retroflightsim.areaImport.job';

interface SavedJob {
    id: string;
    doneNote: string;
    /** The box it works on, for the progress views. */
    box?: Box;
}

interface JobMessage {
    line?: string;
    step?: string;
    state?: string;
    replace?: boolean;
    stepIndex?: number;
    stepCount?: number;
    percent?: number;
    overall?: number;
}

const MACHINES_POLL_MS = 2000;
/** How often the progress map asks how far each leaf got, while a job's view is open. */
const STAGES_POLL_MS = 5000;

@Injectable({ providedIn: 'root' })
export class AreaImportService {
    readonly areas = signal<Area[]>([]);

    /** This machine and the bake satellites, with their load (/api/machines), every MACHINES_POLL_MS. */
    readonly machines = signal<Machine[]>([]);
    readonly running = signal(false);
    readonly selection = signal<Box | undefined>(undefined);
    readonly name = signal('');
    /** Baked areas ticked in the chip list, for Merge. */
    readonly picked = signal<string[]>([]);
    /** Geofabrik regions already downloaded locally, so the map can shade them. */
    readonly extracts = signal<Area[]>([]);
    readonly progress = signal<ImportProgress | undefined>(undefined);
    readonly log = signal('');
    /**
     * Whether the log replaces the map. A job's log takes the whole window
     * from the moment it starts until "Back to map", so it can be read and
     * copied; the map comes back only once nothing is running.
     */
    readonly logView = signal(false);

    /** The box the job in the log view works on: the progress map and the game map show it. */
    readonly focus = signal<Box | undefined>(undefined);
    /** The running job's step, from 0; the game map reloads when it moves on. */
    readonly stepIndex = signal(0);
    /** How far each leaf of `focus` got (/api/tile-stages), every STAGES_POLL_MS while the log view is open. */
    readonly tileStages = signal<TileStages | undefined>(undefined);
    /** The game's server for the game map (/api/game-map), once asked for; or why there is none. */
    readonly gameBase = signal<string | undefined>(undefined);
    readonly gameError = signal<string | undefined>(undefined);

    /**
     * The bake satellites' share of the log (tools/bake/tilePool.ts prints
     * them into the same stream): every line about a satellite, in order, up
     * to the timing report that ends the log (tools/areaImport.ts finishJob).
     */
    readonly satelliteLog = computed(() => this.log().split('\nWhere the time went\n')[0].split('\n')
        .map(l => l.trim())
        .filter(l => /\bsatellites?\b/i.test(l))
        .join('\n'));

    /**
     * The satellites working on the current stage, by name, with their thread
     * counts. Each pooled stage listens afresh, and satellites rejoin it, so
     * the list starts over at every "satellites: listening".
     */
    readonly connectedSatellites = computed(() => {
        const connected = new Map<string, number>();
        for (const line of this.log().split('\n')) {
            const joined = /satellite (\S+) joined with (\d+) threads/.exec(line);
            const left = /satellite (\S+) left after/.exec(line);
            if (/satellites: listening on port/.test(line)) {
                connected.clear();
            } else if (joined) {
                connected.set(joined[1], Number(joined[2]));
            } else if (left) {
                connected.delete(left[1]);
            }
        }
        return [...connected].map(([name, threads]) => ({ name, threads }));
    });

    readonly blocked = computed(() => blockedReason(this.running(), this.selection(), this.name()));

    /** The map's view, kept here for the map to start from. */
    readonly view = { centreLon: 0, centreLat: 30, zoom: 3 };

    /** True when the last log line was a progress redraw, so the next replaces it. */
    private lastLineWasProgress = false;
    private stream: EventSource | undefined;

    async loadMachines(): Promise<void> {
        try {
            const res = await fetch('/api/machines');
            const body = await res.json();
            this.machines.set(Array.isArray(body.machines) ? body.machines : []);
        } catch {
            // The server is restarting: keep the last figures.
        }
    }

    async loadTileStages(): Promise<void> {
        const b = this.focus();
        if (!b || !this.logView()) {
            return;
        }
        try {
            const res = await fetch(`/api/tile-stages?bbox=${[b.west, b.south, b.east, b.north].join(',')}`);
            if (res.ok) {
                this.tileStages.set(await res.json() as TileStages);
            }
        } catch {
            // The server is restarting: keep the last picture.
        }
    }

    /** Find or start the game's server for the game map. */
    async openGameMap(): Promise<void> {
        if (this.gameBase()) {
            return;
        }
        this.gameError.set(undefined);
        try {
            const res = await fetch('/api/game-map', { method: 'POST' });
            const body = await res.json() as { base?: string; error?: string };
            if (body.base) {
                this.gameBase.set(body.base);
            } else {
                this.gameError.set(body.error ?? `server said ${res.status}`);
            }
        } catch (err) {
            this.gameError.set((err as Error).message);
        }
    }

    constructor() {
        void this.loadMachines();
        setInterval(() => void this.loadMachines(), MACHINES_POLL_MS);
        setInterval(() => void this.loadTileStages(), STAGES_POLL_MS);
        // Dev aid, alongside globalThis.__terrain.
        (globalThis as Record<string, unknown>).__areaImport = this;

        // A bake outlives the page: reconnect to whatever was running when
        // the tab was last open, so a reload or a browser restart doesn't
        // make the progress (or the eventual failure) disappear.
        const saved = this.readSavedJob();
        if (saved) {
            this.running.set(true);
            this.logView.set(true);
            this.log.set('');
            this.lastLineWasProgress = false;
            this.focus.set(saved.box);
            this.follow(saved.id, saved.doneNote);
        }
    }

    private readSavedJob(): SavedJob | undefined {
        try {
            const raw = localStorage.getItem(JOB_STORAGE_KEY);
            if (!raw) {
                return undefined;
            }
            const parsed = JSON.parse(raw);
            return typeof parsed?.id === 'string' && typeof parsed?.doneNote === 'string' ? parsed : undefined;
        } catch {
            return undefined;
        }
    }

    private saveJob(id: string, doneNote: string): void {
        try {
            localStorage.setItem(JOB_STORAGE_KEY, JSON.stringify({ id, doneNote, box: this.focus() } satisfies SavedJob));
        } catch {
            // No persistence (private browsing, quota) - the job still runs, it just
            // won't be picked back up after a reload.
        }
    }

    private clearSavedJob(): void {
        try {
            localStorage.removeItem(JOB_STORAGE_KEY);
        } catch {
            // Nothing to clean up if it never got saved.
        }
    }

    async loadAreas(): Promise<void> {
        try {
            const res = await fetch('/api/areas');
            const body = await res.json();
            this.areas.set(Array.isArray(body.areas) ? body.areas : []);
        } catch {
            this.areas.set([]);
        }
    }

    /** Which Geofabrik regions already have a local extract on disk, for the map overlay. */
    async loadExtracts(): Promise<void> {
        try {
            const res = await fetch('/api/osm-extracts');
            const body = await res.json();
            this.extracts.set(Array.isArray(body.extracts) ? body.extracts : []);
        } catch {
            this.extracts.set([]);
        }
    }

    async startImport(): Promise<void> {
        const b = this.selection();
        if (!b || this.blocked() !== undefined) {
            return;
        }
        await this.startJob('/api/import-area', {
            name: this.name().trim(),
            bbox: [b.west, b.south, b.east, b.north],
        }, 'Reload the game and pick it under Settings -> World -> Area.', b);
    }

    /**
     * Join overlapping areas into one. Only the area lists and the names on
     * airfields and missions change - the tiles are already one pyramid - so
     * this answers at once instead of starting a job.
     */
    async mergeAreas(names: string[], name: string): Promise<void> {
        if (this.running()) {
            return;
        }
        this.lastLineWasProgress = false;
        this.log.set('');
        this.progress.set(undefined);
        this.logView.set(true);
        try {
            const res = await fetch('/api/merge-areas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ names, name }),
            });
            const reply = await res.json();
            if (!res.ok || !reply.ok) {
                throw new Error(reply.error ?? `server said ${res.status}`);
            }
            this.picked.set([]);
            await this.loadAreas();
            this.append(`merged ${names.join(' + ')} into "${name}" `
                + `(${reply.airfields} airfields, ${reply.missions} missions renamed). `
                + 'Reload the game to fly it.');
        } catch (err) {
            this.append(`could not merge: ${(err as Error).message}`);
        }
    }

    /** Leave the log for the map; not while a job is still running. */
    backToMap(): void {
        if (!this.running()) {
            this.logView.set(false);
        }
    }

    /** Run an unfinished import's remaining steps (tools/areaImport.ts finishImport). */
    async finishImport(name: string): Promise<void> {
        if (this.running()) {
            return;
        }
        await this.startJob('/api/finish-import', { name }, 'Reload the game and pick it under Settings -> World -> Area.', this.areaBox(name));
    }

    async deleteArea(name: string): Promise<void> {
        if (this.running()) {
            return;
        }
        await this.startJob('/api/delete-area', { name }, 'Reload the game; the area is gone.', this.areaBox(name));
    }

    /** A baked area's box: a merged one's whole extent. */
    private areaBox(name: string): Box | undefined {
        const a = this.areas().find(x => x.name === name);
        return a && { west: a.west, south: a.south, east: a.east, north: a.north };
    }

    private async startJob(url: string, body: unknown, doneNote: string, box?: Box): Promise<void> {
        this.running.set(true);
        this.logView.set(true);
        this.focus.set(box);
        this.tileStages.set(undefined);
        this.stepIndex.set(0);
        this.log.set('');
        this.lastLineWasProgress = false;

        let id: string;
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const reply = await res.json();
            if (!res.ok || !reply.ok) {
                throw new Error(reply.error ?? `server said ${res.status}`);
            }
            id = reply.id;
        } catch (err) {
            this.append(`could not start: ${(err as Error).message}`);
            this.running.set(false);
            return;
        }

        this.saveJob(id, doneNote);
        this.follow(id, doneNote);
    }

    private follow(id: string, doneNote: string): void {
        this.setProgress(0, 1, 0, 'starting');

        this.stream = new EventSource(`/api/import-area/${id}`);
        this.stream.onmessage = ev => {
            const data = JSON.parse(ev.data) as JobMessage;
            if (data.stepIndex !== undefined && data.stepIndex !== this.stepIndex()) {
                this.stepIndex.set(data.stepIndex);
                void this.loadTileStages();
            }
            if (data.stepCount) {
                this.setProgress(
                    data.overall ?? 0,
                    (data.stepIndex ?? 0) + 1,
                    data.stepCount,
                    data.step ?? '',
                    data.percent,
                );
            }
            if (data.line) {
                this.append(data.line, data.replace === true);
            }
            if (data.state && data.state !== 'running') {
                this.running.set(false);
                this.stream?.close();
                this.stream = undefined;
                this.clearSavedJob();
                if (data.state === 'failed') {
                    this.progress.update(p => p && { ...p, failed: true });
                }
                if (data.state === 'done') {
                    const n = data.stepCount ?? 0;
                    this.setProgress(100, n, n, 'done', 100);
                    void this.loadAreas();
                    void this.loadExtracts();
                    this.append(`\n${doneNote}`);
                }
            }
        };
        this.stream.onerror = () => {
            // The server ends the stream when the job finishes, which surfaces
            // here as an error; only report it if the job never reported back.
            if (this.running()) {
                this.append('lost the progress stream — the bake may still be running');
                this.running.set(false);
            }
            this.clearSavedJob();
            this.stream?.close();
            this.stream = undefined;
        };
    }

    /**
     * `${overall}% · step 3/6 · baking meshes · 42% of this step`, plus the bar.
     *
     * Two numbers because one is not enough. The overall bar says how much of
     * the import is left; the step percentage says whether the stage you are
     * staring at is moving at all, which for a half-hour imagery fetch is the
     * question actually being asked.
     */
    private setProgress(
        overall: number, step: number, steps: number, label: string, percent?: number,
    ): void {
        const within = percent !== undefined && percent > 0 && percent < 100
            ? `  ·  ${percent}% of this step` : '';
        this.progress.set({
            value: Math.max(0, Math.min(100, overall)),
            label: steps > 0
                ? `${overall}%  ·  step ${Math.min(step, steps)}/${steps}  ·  ${label}${within}`
                : label,
            failed: false,
        });
    }

    private append(text: string, replace = false): void {
        // A progress redraw supersedes the previous one instead of stacking:
        // the mesh bake emits one every hundred tiles and would otherwise bury
        // everything else in the log.
        if (replace && this.lastLineWasProgress) {
            this.log.update(log => {
                const lines = log.split('\n');
                lines[Math.max(0, lines.length - 2)] = text;
                return lines.join('\n');
            });
        } else {
            this.log.update(log => `${log}${text}\n`);
        }
        this.lastLineWasProgress = replace;
    }
}
