import {
    AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, effect, inject, untracked, viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { AreaImportService } from './areaImportService';
import { gameMapUrl } from './importMath';

/** What the game's map page sends its embedding page (src/script/state/mapView.ts MAP_VIEW_MESSAGE). */
const MAP_VIEW_MESSAGE = 'rfs-map-view';

/** The view the game map last showed, kept for the app's life so a tab switch or reload goes back to it. */
let lastView: { base: string; url: string } | undefined;

/**
 * The game's own map (F10 / F12) of the box being imported, in a frame: the
 * game's server (tools/modserver.ts, started by the importer's if need be)
 * draws whatever is baked so far. It reloads when the job moves on to its
 * next step, and on Reload; each time back at the view the map last
 * reported, so a pan or zoom stays.
 */
@Component({
    selector: 'rfs-game-map',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [MatButtonModule],
    host: { class: 'flex min-h-0 min-w-0 flex-1 flex-col gap-2' },
    template: `
@if (service.gameError(); as error) {
    <p class="m-0 text-sm text-(--mat-sys-error)">No game map: {{ error }}</p>
} @else if (!service.gameBase()) {
    <p class="m-0 text-sm opacity-70">Starting the game's server…</p>
}
<iframe #frame title="Game map" class="min-h-0 flex-1 rounded border border-white/20 bg-black"
    [class.hidden]="!service.gameBase()"></iframe>
<div class="flex items-center justify-between gap-2 text-xs opacity-70">
    <span>The game's map of what is baked so far; it reloads when the import moves on a step.</span>
    <button mat-stroked-button type="button" [disabled]="!service.gameBase()" (click)="reload()">Reload</button>
</div>
`,
})
export class GameMap implements AfterViewInit, OnDestroy {
    readonly service = inject(AreaImportService);
    private readonly frameRef = viewChild.required<ElementRef<HTMLIFrameElement>>('frame');
    private viewReady = false;

    private readonly onMessage = (ev: MessageEvent) => {
        const base = this.service.gameBase();
        const data = ev.data as { type?: string; url?: string } | null;
        if (base && ev.origin === new URL(base).origin && data?.type === MAP_VIEW_MESSAGE && typeof data.url === 'string'
            && data.url.startsWith(base)) {
            lastView = { base, url: data.url };
        }
    };

    constructor() {
        void this.service.openGameMap();
        // Load once the server answers; again at every step the job finishes.
        effect(() => {
            const base = this.service.gameBase();
            this.service.stepIndex();
            if (base && this.viewReady) {
                untracked(() => this.reload());
            }
        });
    }

    ngAfterViewInit(): void {
        window.addEventListener('message', this.onMessage);
        this.viewReady = true;
        if (this.service.gameBase()) {
            this.reload();
        }
    }

    ngOnDestroy(): void {
        window.removeEventListener('message', this.onMessage);
    }

    reload(): void {
        const base = this.service.gameBase();
        const box = this.service.focus() ?? this.service.selection();
        if (!base) {
            return;
        }
        const frame = this.frameRef().nativeElement;
        const url = lastView?.base === base ? lastView.url
            : box ? gameMapUrl(base, box, Math.max(200, frame.clientWidth)) : `${base}/index.html?map=1&split=0`;
        // Set even when unchanged: assigning src loads the page again, with the tiles baked since.
        frame.src = url;
    }
}
