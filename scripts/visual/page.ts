/**
 * What the visual check runs inside the game's page, before the game's own
 * code: it makes a frame depend on the code and the view, not on the run.
 *
 * - Math.random deals each function its own repeatable sequence. One sequence
 *   for all would not do: which caller comes first depends on the network.
 * - The frame clock stops when the loading screen lifts, so nothing moves on
 *   while the last scenery arrives: the carrier, the aircraft, the flags.
 * - Once the picture holds still, performance.now too is replaced, by one
 *   that counts frames: beacons blink and cloud passes settle in step.
 *
 * Self-contained: it is sent to the page as its source text.
 */
export function preparePage(settings: Record<string, unknown>, settleFrames: number): void {
    const g = globalThis as unknown as Record<string, any>;
    localStorage.setItem('retroflightsim.settings', JSON.stringify(settings));

    const dealt = new Map<string, number>();
    Math.random = () => {
        // "    at SceneryField.buildTile (http://...)": the name, not the line,
        // so an edit further up the file deals the same numbers.
        const caller = (new Error().stack ?? '').split('\n')[2] ?? '';
        const key = caller.replace(/\(?https?:.*$/, '').trim();
        const n = dealt.get(key) ?? 0;
        dealt.set(key, n + 1);
        let h = 2166136261 ^ n;
        for (let i = 0; i < key.length; i++) {
            h = Math.imul(h ^ key.charCodeAt(i), 16777619);
        }
        h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };

    const realNow = performance.now.bind(performance);
    const realFrame = window.requestAnimationFrame.bind(window);
    /** performance.now while counting frames; undefined runs on the real one. */
    let counted: number | undefined;
    /** While settling: the time the frame began, plus a hair per read. */
    let frameNow: number | undefined;
    performance.now = () => {
        if (counted === undefined) {
            // Work done "for 2 ms a frame" then runs until it is finished.
            return frameNow === undefined ? realNow() : frameNow += 1e-4;
        }
        // A hair further on every read: loops that wait out a time budget end.
        counted += 1e-4;
        return counted;
    };

    let lifted = false;
    let frozenAt: number | undefined;
    let lastTime: number | undefined;
    let settling = false;
    let lastStats: unknown;
    let framesLeft = -1;
    let done: ((png: string) => void) | undefined;
    window.requestAnimationFrame = cb => realFrame(time => {
        if (!lifted) {
            const c = document.getElementById('boot-progress')?.classList;
            lifted = c !== undefined && (c.contains('fading') || c.contains('hidden'));
        }
        if (lifted) {
            // The frame before's: not even one step of flight, whose length
            // would be this run's own.
            frozenAt ??= lastTime;
        }
        lastTime = time;
        if (settling) {
            frameNow = Math.max(frameNow ?? 0, realNow());
            // A terrain pass plants one tile's trees and runs a few times a
            // second; one every frame gets to the same forest much sooner.
            g.__terrain.lastReconcile = -Infinity;
            // Houses at the loading screen's rate; in flight it is a trickle.
            g.__terrain.loadingHold = true;
        }
        cb(frozenAt ?? time);
        // Right after the game drew: the canvas is blank again once the
        // browser has shown it.
        if (framesLeft >= 0 && g.__cpuStats !== lastStats) {
            lastStats = g.__cpuStats;
            if (counted !== undefined) {
                counted = Math.floor(counted) + 16;
            }
            if (framesLeft-- === 0) {
                done?.((document.querySelector('#container canvas') as HTMLCanvasElement).toDataURL('image/png'));
            }
        }
    });

    /** What is drawn, as text: unchanged for a while means the scenery is all in. */
    const drawn = () => JSON.stringify([g.__drawStats, g.__terrainStats?.triangles, g.__terrainStats?.buildingShownTriangles]);

    g.__visual = {
        ready: () => lifted && g.__terrain !== undefined && g.__cpuStats !== undefined,
        async settle(quietMs: number, limitMs: number): Promise<string | undefined> {
            if (typeof g.__terrain.lastReconcile !== 'number') {
                throw new Error('TerrainEntity.lastReconcile is gone; update scripts/visual/page.ts');
            }
            settling = true;
            const start = realNow();
            let since = start;
            let last = '';
            let caughtUp = false;
            for (;;) {
                await new Promise(r => setTimeout(r, 100));
                const now = realNow();
                const at = drawn();
                if (at !== last) {
                    last = at;
                    since = now;
                    caughtUp = false;
                }
                caughtUp ||= g.__terrain.streamingBacklog === 0;
                if (caughtUp && now - since >= quietMs) {
                    return undefined;
                }
                if (now - start > limitMs) {
                    return `still changing after ${limitMs / 1000} s (backlog ${g.__terrain.streamingBacklog}, drawn ${at})`;
                }
            }
        },
        /** Let game time pass, in one step: a view's camera glides into place. */
        pass: (ms: number) => {
            frozenAt = (frozenAt ?? 0) + ms;
        },
        capture: () => new Promise<string>(resolve => {
            settling = false;
            frameNow = undefined;
            g.__terrain.loadingHold = false;
            done = resolve;
            lastStats = g.__cpuStats;
            // The same large time in every run, past anything read so far.
            counted = 1e7;
            framesLeft = settleFrames;
        }),
        drawn: () => {
            let calls = 0, triangles = 0;
            for (const s of Object.values(g.__drawStats ?? {}) as Array<{ calls: number; triangles: number }>) {
                calls += s.calls;
                triangles += s.triangles;
            }
            return { calls, triangles: Math.round(triangles) };
        },
    };
}
