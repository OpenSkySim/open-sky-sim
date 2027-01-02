import * as THREE from 'three';
import { Palette, PaletteCategory, PaletteColor } from "../../../config/palettes/palette";
import { CanvasPainter } from "../../../render/screen/canvasPainter";
import { Font, TextAlignment } from "../../../render/screen/text";
import type { GpuMemory } from "../../../render/gpuMemory";
import { Entity } from "../../entity";
import { Scene, SceneLayers } from "../../scene";
import { getOverlayLayout } from './overlayUtils';

interface DrawStatsEntry {
    triangles: number;
}

/** Frame-time EMA smoothing factor — same order as the terrain LOD governor's own. */
const FRAME_EMA_ALPHA = 0.1;
/** How often the readout's numbers change on screen. */
const PERF_HUD_REFRESH_MS = 250;

/**
 * F9-toggled on-screen readout: frame rate, triangles drawn, and the memory
 * textures and meshes hold on the GPU. The finer figures stay on globalThis
 * for devtools: __drawStats, __gpuStats, __kernelStats, __terrainStats.
 */
export class PerfHudEntity implements Entity {

    private frameEmaMs: number = 1000 / 60;
    private lines: string[] = [];
    private linesAtMs = -Infinity;

    readonly tags: string[] = [];

    enabled: boolean = true;

    init(scene: Scene): void {
        //
    }

    update(delta: number): void {
        const ms = delta * 1000;
        this.frameEmaMs += (ms - this.frameEmaMs) * FRAME_EMA_ALPHA;
    }

    render3D(targetWidth: number, targetHeight: number, camera: THREE.Camera, lists: Map<string, THREE.Scene>, palette: Palette): void {
        // Nothing
    }

    /** The readout's text; rebuilt a few times a second, not every frame. */
    private buildLines(): string[] {
        const globals = globalThis as Record<string, unknown>;
        const fps = this.frameEmaMs > 0 ? 1000 / this.frameEmaMs : 0;
        const lines = [`${fps.toFixed(0)} FPS`];

        const drawStats = globals.__drawStats as Record<string, DrawStatsEntry> | undefined;
        if (drawStats) {
            // Over every render pass.
            const triangles = Object.values(drawStats).reduce((sum, entry) => sum + entry.triangles, 0);
            lines.push(`${(triangles / 1000).toFixed(1)}K TRIS`);
        }

        const memory = globals.__gpuMemory as GpuMemory | undefined;
        if (memory) {
            lines.push(`TEX ${(memory.textureBytes / 1048576).toFixed(0)}MB`);
            lines.push(`MESH ${(memory.meshBytes / 1048576).toFixed(0)}MB`);
        }

        return lines;
    }

    render2D(targetWidth: number, targetHeight: number, camera: THREE.Camera, lists: Set<string>, painter: CanvasPainter, palette: Palette): void {
        if (!lists.has(SceneLayers.Overlay)) return;

        const layoutScale = getOverlayLayout(targetWidth, targetHeight).layoutScale;
        const font = layoutScale > 1 ? Font.HUD_MEDIUM : Font.HUD_SMALL;
        const hudColor = PaletteColor(palette, PaletteCategory.HUD_TEXT);
        const lineHeight = font.charHeight + 2;

        // Re-made every frame, the changing digits missed the text run cache
        // and re-dirtied the HUD canvas each frame.
        const now = performance.now();
        if (now - this.linesAtMs >= PERF_HUD_REFRESH_MS) {
            this.lines = this.buildLines();
            this.linesAtMs = now;
        }
        const lines = this.lines;

        // Top-right, on a black box so it stays legible over bright sky/terrain.
        const pad = 2;
        const textWidth = (line: string) => line.length * font.charWidth + Math.max(0, line.length - 1) * font.charSpacing;
        const boxWidth = Math.max(...lines.map(textWidth)) + pad * 2;
        const boxHeight = lines.length * lineHeight + pad * 2;
        const right = targetWidth - pad;
        painter.setBackground('#000000');
        painter.rectangle(targetWidth - boxWidth, 0, boxWidth, boxHeight, true);

        let y = pad + 1;
        for (const line of lines) {
            painter.text(font, right, y, line, hudColor, TextAlignment.RIGHT);
            y += lineHeight;
        }
    }
}
