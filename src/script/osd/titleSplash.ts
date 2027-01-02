/**
 * The title scene behind the first load (#boot-splash in index.html), from
 * the page's first moment until the view has faded in; a respawn's loading
 * screen shows the blurred view instead. Drawn in a worker, because the main
 * thread is busy loading the whole time. Where that cannot be, the page's own
 * sunset colours stay up.
 */

import type { TitleSkyGeometry, TitleSkyMessage } from './titleSky';

/** More device pixels than this show nothing on soft clouds and cost fill. */
const MAX_DPR = 2;

let stop: (() => void) | undefined;

export function startTitleSplash(): void {
    const canvas = document.getElementById('boot-splash-sky') as HTMLCanvasElement | null;
    if (stop || !canvas || typeof canvas.transferControlToOffscreen !== 'function' || typeof Worker === 'undefined') {
        return;
    }
    const worker = new Worker(new URL('./titleSkyWorker.ts', import.meta.url));
    const offscreen = canvas.transferControlToOffscreen();
    const post = (m: TitleSkyMessage, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    post({ t: 'init', canvas: offscreen, reduced }, [offscreen]);
    // Observing reports the size once straight away, which starts the drawing.
    const observer = new ResizeObserver(() => {
        const { width, height } = canvas.getBoundingClientRect();
        if (width > 0 && height > 0) {
            const geom: TitleSkyGeometry = { width, height, dpr: Math.min(MAX_DPR, window.devicePixelRatio || 1) };
            post({ t: 'geom', geom });
        }
    });
    observer.observe(canvas);
    stop = () => {
        observer.disconnect();
        worker.terminate();
    };
}

/** Take the scene down for good and free it. */
export function endTitleSplash(): void {
    stop?.();
    document.getElementById('boot-progress')?.classList.remove('splash');
    document.getElementById('boot-splash')?.remove();
}
