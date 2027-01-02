/** Draws the title scene off the main thread (see titleScene.ts). */

import { TitleScene } from './titleScene';
import type { TitleSkyMessage } from './titleSky';

/** The bits of a worker's global this uses (the project builds against the DOM lib). */
interface WorkerScope {
    onmessage: ((e: MessageEvent<TitleSkyMessage>) => void) | null;
    requestAnimationFrame?: (cb: (now: number) => void) => number;
    cancelAnimationFrame?: (id: number) => void;
    setTimeout(cb: () => void, ms: number): number;
    clearTimeout(id: number): void;
}

const scope = self as unknown as WorkerScope;
let scene: TitleScene | undefined;

// As in weldBarWorker.ts: the worker's own frames, or a 60 Hz timer.
const workerRaf = scope.requestAnimationFrame?.bind(scope);
const workerCaf = scope.cancelAnimationFrame?.bind(scope);
const raf: (cb: (now: number) => void) => number = workerRaf && workerCaf
    ? cb => workerRaf(cb)
    : cb => scope.setTimeout(() => cb(performance.now()), 1000 / 60);
const caf: (id: number) => void = workerRaf && workerCaf
    ? id => workerCaf(id)
    : id => scope.clearTimeout(id);

scope.onmessage = (e: MessageEvent<TitleSkyMessage>) => {
    const m = e.data;
    if (m.t === 'init') {
        try {
            scene = new TitleScene(m.canvas, raf, caf, m.reduced);
        } catch (err) {
            // No WebGL2, or only in software: the page's own colours stay up.
            console.warn('No title scene:', err);
        }
        return;
    }
    scene?.setGeometry(m.geom);
};
