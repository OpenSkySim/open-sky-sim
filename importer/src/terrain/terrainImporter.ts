import {
    ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, signal, viewChild,
} from '@angular/core';
import { ClipboardModule } from '@angular/cdk/clipboard';
import { MatButtonModule } from '@angular/material/button';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { AreaImportService } from './areaImportService';
import { ConfirmDeleteArea, ConfirmDeleteAreaData } from './confirmDeleteArea';
import { GameMap } from './gameMap';
import { STAGE_COLOURS, describeBox, gb, rate, threadLine, waitingShare } from './importMath';
import { TerrainMap } from './terrainMap';

/**
 * The terrain importer app's main view: pick an area on the map and bake it
 * into the terrain, or delete or merge areas already baked.
 */
@Component({
    selector: 'rfs-terrain-importer',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [
        MatButtonModule, MatChipsModule, MatFormFieldModule, MatInputModule,
        MatProgressBarModule, ClipboardModule, TerrainMap, GameMap,
    ],
    host: { class: 'flex min-h-0 flex-1 flex-col' },
    template: `
@if (service.logView()) {
    <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        @if (service.progress(); as progress) {
            <div class="flex flex-col gap-1">
                <p class="m-0 font-mono text-xs">{{ progress.label }}</p>
                <mat-progress-bar mode="determinate" [value]="progress.value"
                    [style.--mat-progress-bar-active-indicator-color]="progress.failed ? 'var(--mat-sys-error)' : null" />
            </div>
        }

        <!-- Read-only Material text areas: select any part, or Ctrl+A, to copy.
             The h-full chain stretches Material's wrappers to the space left; the text
             areas' own size and font are inline, as Material's rules outrank utilities. -->
        <div class="flex min-h-0 flex-1 gap-3">
            <div class="flex min-h-0 min-w-0 flex-[2] flex-col gap-2">
                <div class="flex gap-1" role="tablist" aria-label="Import view">
                    @for (p of panels; track p.id) {
                        <button type="button" role="tab" [attr.aria-selected]="panel() === p.id" mat-button
                            [style.background]="panel() === p.id ? 'var(--mat-sys-secondary-container)' : null"
                            (click)="panel.set(p.id)">{{ p.label }}</button>
                    }
                </div>
                @switch (panel()) {
                    @case ('log') {
                        <mat-form-field appearance="outline" subscriptSizing="dynamic"
                            class="min-h-0 min-w-0 flex-1 [&_.mat-mdc-form-field-flex]:h-full [&_.mat-mdc-form-field-infix]:h-full [&_.mat-mdc-text-field-wrapper]:h-full">
                            <mat-label>Log</mat-label>
                            <textarea #log matInput readonly aria-label="Import log"
                                style="height: 100%; resize: none; white-space: pre; font: 12px/1.4 ui-monospace, Consolas, monospace"
                                [value]="service.log()" (scroll)="onLogScroll($event)"></textarea>
                        </mat-form-field>
                    }
                    @case ('progress') {
                        <rfs-terrain-map [fitFocus]="true" />
                        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" aria-label="Stage colours">
                            @for (name of stageNames(); track name; let i = $index) {
                                <span class="flex items-center gap-1">
                                    <span class="inline-block size-3 rounded-sm border border-white/30" [style.background]="stageColours[i]"></span>{{ name }}
                                </span>
                            }
                            <span class="opacity-70">· the last stage each z12 leaf has; leaves without buildings end at graded</span>
                        </div>
                    }
                    @case ('game') {
                        <rfs-game-map />
                    }
                }
            </div>

            <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
                <section aria-label="Performance" class="flex flex-col gap-2">
                    <span class="text-sm font-medium">Performance</span>
                    @for (m of service.machines(); track m.name) {
                        <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 text-xs">
                            <span class="truncate font-medium" [title]="m.name">{{ m.name }}
                                <span class="font-normal opacity-70">· {{ m.local ? 'this machine' : 'satellite, ' + m.threads + ' threads lent' }}</span></span>
                            <span class="font-mono opacity-70">{{ m.cores }} cores</span>
                            <mat-progress-bar mode="determinate" [value]="m.cpu * 100" [attr.aria-label]="m.name + ' CPU'" />
                            <span class="whitespace-nowrap text-right font-mono">CPU {{ (m.cpu * 100).toFixed(0) }} %</span>
                            <mat-progress-bar mode="determinate" [value]="(100 * m.memUsed) / m.memTotal" [attr.aria-label]="m.name + ' memory'" />
                            <span class="whitespace-nowrap text-right font-mono">{{ gb(m.memUsed) }} / {{ gb(m.memTotal) }}</span>
                            @let wait = waitingShare(m);
                            @if (wait !== undefined) {
                                <mat-progress-bar mode="determinate" [value]="wait * 100" [attr.aria-label]="m.name + ' threads waiting on I/O'" />
                                <span class="whitespace-nowrap text-right font-mono" title="Share of the busy threads' time spent waiting (downloads, disk) instead of computing: 1 - cores in use / busy threads">I/O wait ~{{ (wait * 100).toFixed(0) }} %</span>
                            }
                            @if (m.netIn !== undefined && m.netOut !== undefined) {
                                <span class="col-span-2 whitespace-nowrap text-right font-mono">Net ↓ {{ rate(m.netIn) }} ↑ {{ rate(m.netOut) }}</span>
                            }
                        </div>
                        @if (m.slots?.length) {
                            <ol class="m-0 max-h-40 list-none overflow-auto p-0 font-mono text-xs" [attr.aria-label]="m.name + ' threads'">
                                @for (s of m.slots; track $index) {
                                    <li class="whitespace-pre" [class.opacity-50]="s.phase === 'idle'">{{ ($index + 1).toString().padStart(2) }}.  {{ threadLine(s) }}</li>
                                }
                            </ol>
                        }
                    }
                </section>
                <div class="flex flex-wrap items-center gap-2">
                    <span class="text-sm font-medium">Satellites</span>
                    @for (sat of service.connectedSatellites(); track sat.name) {
                        <mat-chip [highlighted]="true">{{ sat.name }} · {{ sat.threads }} threads</mat-chip>
                    } @empty {
                        <span class="text-sm opacity-70">none connected</span>
                    }
                </div>
                <mat-form-field appearance="outline" subscriptSizing="dynamic"
                    class="min-h-0 flex-1 [&_.mat-mdc-form-field-flex]:h-full [&_.mat-mdc-form-field-infix]:h-full [&_.mat-mdc-text-field-wrapper]:h-full">
                    <mat-label>Satellite log</mat-label>
                    <textarea #satLog matInput readonly aria-label="Satellite log"
                        style="height: 100%; resize: none; font: 12px/1.4 ui-monospace, Consolas, monospace"
                        [value]="service.satelliteLog()"></textarea>
                </mat-form-field>
            </div>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2">
            <button mat-stroked-button type="button" [cdkCopyToClipboard]="service.log()"
                (cdkCopyToClipboardCopied)="copied.set($event)">{{ copied() ? 'Copied' : 'Copy log' }}</button>
            <button mat-flat-button type="button" [disabled]="service.running()"
                (click)="service.backToMap()">Back to map</button>
        </div>
    </div>
} @else {
    <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <rfs-terrain-map />

        <p class="m-0 font-mono text-xs opacity-70">{{ readout() }}</p>

        @if (service.areas().length > 0) {
            <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                <mat-chip-listbox multiple aria-label="Baked areas" [disabled]="service.running()"
                    [value]="service.picked()" (change)="service.picked.set($event.value)">
                    @for (area of service.areas(); track area.name) {
                        <mat-chip-option [value]="area.name" [removable]="canDelete()"
                            (removed)="confirmDelete(area.name)">
                            {{ area.name }}
                            @if (canDelete()) {
                                <button matChipRemove type="button" [attr.aria-label]="'Delete ' + area.name">×</button>
                            }
                        </mat-chip-option>
                    }
                </mat-chip-listbox>
                @for (area of unfinished(); track area.name) {
                    <button mat-flat-button type="button" [disabled]="service.running()"
                        [title]="'The import of ' + area.name + ' stopped before the end: run the steps it has left'"
                        (click)="finish(area.name)">Finish {{ area.name }}</button>
                }
                @if (service.picked().length >= 2) {
                    <button mat-stroked-button type="button" [disabled]="service.running()"
                        [title]="'Join into one area called ' + mergeName()"
                        (click)="merge()">Merge into {{ mergeName() }}</button>
                }
            </div>
        } @else {
            <p class="m-0 text-sm opacity-70">Nothing baked yet.</p>
        }

        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <!-- Flex sizing sits on a wrapper: Material's own form-field styles
                 outrank Tailwind's layered utilities on the component itself. -->
            <div class="min-w-40 flex-1">
                <mat-form-field class="w-full" subscriptSizing="dynamic">
                    <mat-label>Name</mat-label>
                    <input matInput placeholder="alps" autocomplete="off"
                        [value]="service.name()" (input)="setName($event)">
                </mat-form-field>
            </div>
            <button mat-flat-button type="button"
                [disabled]="service.blocked() !== undefined" (click)="startImport()">Import</button>
        </div>
    </div>
}
`,
})
export class TerrainImporter {
    readonly service = inject(AreaImportService);
    private readonly dialog = inject(MatDialog);
    private readonly logRef = viewChild<ElementRef<HTMLTextAreaElement>>('log');
    /** The copy button says so once it has. */
    private readonly satLogRef = viewChild<ElementRef<HTMLTextAreaElement>>('satLog');
    readonly copied = signal(false);
    /** What fills the log's place while a job runs: its log, the progress map or the game's map. */
    readonly panel = signal<'log' | 'progress' | 'game'>('log');
    readonly panels = [
        { id: 'log', label: 'Log' }, { id: 'progress', label: 'Progress map' }, { id: 'game', label: 'Game map' },
    ] as const;
    readonly stageColours = STAGE_COLOURS;
    readonly stageNames = computed(() => this.service.tileStages()?.stages
        ?? ['heights', 'map data', 'mesh', 'roads', 'graded', 'buildings']);
    /** Whether the log was scrolled to its end when last scrolled. */
    private followTail = true;

    /** Deleting the last area would leave nothing to fly over. */
    readonly gb = gb;
    readonly threadLine = threadLine;
    readonly waitingShare = waitingShare;
    readonly rate = rate;
    readonly canDelete = computed(() => this.service.areas().length > 1);
    readonly unfinished = computed(() => this.service.areas().filter(a => a.unfinished));

    /** The name field if filled in, else the first area ticked keeps its name. */
    readonly mergeName = computed(() => this.service.name().trim() || this.service.picked()[0] || '');

    readonly readout = computed(() => {
        const selection = this.service.selection();
        if (!selection) {
            return 'Shift-drag on the map to choose an area. Drag to pan, wheel to zoom.';
        }
        const blocked = this.service.blocked();
        return `${describeBox(selection)}  —  ${blocked ?? 'ready to import'}`;
    });

    constructor() {
        void this.service.loadAreas();
        void this.service.loadExtracts();
        // Follow the newest line of the log, unless scrolled up to read or
        // select something: that view is left alone until scrolled back down.
        afterRenderEffect(() => {
            this.service.log();
            this.copied.set(false);
            const log = this.logRef()?.nativeElement;
            if (log && this.followTail) {
                log.scrollTop = log.scrollHeight;
            }
        });
        // The satellite log is short and only ever read at its end.
        afterRenderEffect(() => {
            this.service.satelliteLog();
            const satLog = this.satLogRef()?.nativeElement;
            if (satLog) {
                satLog.scrollTop = satLog.scrollHeight;
            }
        });
    }

    onLogScroll(event: Event): void {
        const log = event.target as HTMLTextAreaElement;
        this.followTail = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    }

    setName(event: Event): void {
        this.service.name.set((event.target as HTMLInputElement).value);
    }

    startImport(): void {
        void this.service.startImport();
    }

    finish(name: string): void {
        void this.service.finishImport(name);
    }

    merge(): void {
        void this.service.mergeAreas(this.service.picked(), this.mergeName());
    }

    confirmDelete(name: string): void {
        this.dialog.open<ConfirmDeleteArea, ConfirmDeleteAreaData, boolean>(ConfirmDeleteArea, {
            data: { name },
            autoFocus: 'dialog',
        }).afterClosed().subscribe(confirmed => {
            if (confirmed) {
                void this.service.deleteArea(name);
            }
        });
    }
}
