import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSliderModule } from '@angular/material/slider';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AI_PERSONALITY_PRESETS } from '../../ai/tunable/aiPersonality';
import { AI_PERSONALITY_SLIDERS, AI_PILOT_MODEL_OPTIONS, AiPersonalitySlider } from '../ai/aiPilotChoices';
import { AltitudeRef, Flight, FlightControl, FlightEndpoint, FlightSide, MAX_ALT_M, MAX_FLIGHTS, MAX_SPEED_MPS } from '../../mission/flightPlan';
import { Pylon } from '../../weapons/pylons';
import { STORES } from '../../weapons/stores';
import { MissionEditor, RunwayEnd, SELECTED_COLOUR, altitudeUnit, parseTypedNumber, speedUnit } from '../../mission/missionEditor';

/**
 * The waypoint editor (F12 map's left pane), two levels under a breadcrumb:
 * the mission's flights; one flight's aircraft and AI or player control with
 * its waypoints below: its takeoff, turning points and landing. The map
 * on the right is where points are placed (state/missionOverlay.ts).
 */
@Component({
    selector: 'rfs-mission-panel',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [MatButtonModule, MatButtonToggleModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatSlideToggleModule, MatSliderModule, MatTabsModule, MatTooltipModule],
    // Fills the map's left pane (mapView.ts --map-split), scrolling on its own.
    host: { class: 'fixed inset-y-0 left-0 block w-[var(--map-split)] overflow-y-auto text-white/90' },
    template: `
@let e = editor();
<div class="flex flex-col gap-3 p-3 text-sm">
    <div class="flex items-center gap-2">
        <div class="min-w-0 flex-1">
            <mat-form-field class="w-full" subscriptSizing="dynamic">
                <mat-label>Mission</mat-label>
                <input matInput autocomplete="off" [value]="e.mission().name" (input)="e.setName(value($event))">
            </mat-form-field>
        </div>
        <button mat-flat-button type="button" [disabled]="!e.serverAvailable() || e.errors().length > 0"
            (click)="e.save()">Save</button>
        <button mat-flat-button type="button" [disabled]="!e.serverAvailable() || e.errors().length > 0"
            (click)="e.fly()">Fly</button>
    </div>

    @if (e.saved().length > 0) {
        <div class="flex items-center gap-2">
            <div class="min-w-0 flex-1">
                <mat-form-field class="w-full" subscriptSizing="dynamic">
                    <mat-label>Saved missions</mat-label>
                    <mat-select #savedSelect>
                        @for (s of e.saved(); track s.id) {
                            <mat-option [value]="s.id">{{ s.name }} · {{ s.flights }} flights</mat-option>
                        }
                    </mat-select>
                </mat-form-field>
            </div>
            <button mat-stroked-button type="button" [disabled]="!savedSelect.value"
                (click)="e.load(savedSelect.value)">Load</button>
            <button mat-stroked-button type="button" [disabled]="!savedSelect.value"
                (click)="e.remove(savedSelect.value)">Delete</button>
        </div>
    }

    @if (e.status()) {
        <p class="m-0 opacity-80">{{ e.status() }}</p>
    }
    @if (e.errors().length > 0 && e.mission().flights.length > 0) {
        <p class="m-0 text-xs text-orange-300">{{ readableError(e.errors()[0]) }}</p>
    }

    <nav class="flex flex-wrap items-center gap-1" aria-label="Breadcrumb">
        <button mat-button type="button" [disabled]="view() === 'flights'" (click)="level.set('flights'); e.tab.set('waypoints')">Flights</button>
        @if (view() !== 'flights') {
            <span class="opacity-50">›</span>
            <button mat-button type="button" disabled>{{ flight()!.name }}</button>
        }
    </nav>

    @if (view() === 'flights') {
        @for (f of e.mission().flights; track $index; let i = $index) {
            <div class="flex cursor-pointer items-center gap-2 rounded border p-2"
                [class]="i === e.selected() ? 'border-cyan-400/80' : 'border-white/20'"
                (click)="open(i)">
                <span class="min-w-0 flex-1 truncate">{{ f.name }}</span>
                <span class="opacity-70">{{ aircraftName(f.aircraftId) }} · {{ f.control === 'ai' ? (f.side === 'hostile' ? 'AI hostile' : 'AI') : 'Player' }}
                    · {{ f.waypoints.length }} wp</span>
                <span class="opacity-50">›</span>
                <button mat-icon-button type="button" aria-label="Remove flight"
                    (click)="$event.stopPropagation(); e.removeFlight(i)">✕</button>
            </div>
        }
        <button mat-stroked-button type="button" [disabled]="e.mission().flights.length >= maxFlights"
            (click)="e.addFlight(); level.set('flight')">Add flight</button>
    } @else {
        @let f = flight()!;
        @let i = e.selected();
            <mat-form-field class="w-full" subscriptSizing="dynamic">
                <mat-label>Flight</mat-label>
                <input matInput autocomplete="off" [value]="f.name"
                    (input)="e.updateFlight(i, { name: value($event) })">
            </mat-form-field>
            <mat-form-field class="w-full" subscriptSizing="dynamic">
                <mat-label>Aircraft</mat-label>
                @let current = e.aircraftOf(f.aircraftId);
                <mat-select [value]="current ? (current.model ?? current.name) : f.aircraftId">
                    @for (a of e.airframes(); track a.id) {
                        <mat-option [value]="a.model ?? a.name"
                            (onSelectionChange)="$event.isUserInput && $event.source.selected && pickAirframe(i, a.id)">{{ a.model ?? a.name }}</mat-option>
                    }
                </mat-select>
            </mat-form-field>
            <div class="flex flex-wrap gap-2">
                <mat-button-toggle-group [value]="f.control" hideSingleSelectionIndicator
                    (change)="e.updateFlight(i, { control: $any($event.value) })">
                    @for (c of controls; track c.value) {
                        <mat-button-toggle [value]="c.value">{{ c.label }}</mat-button-toggle>
                    }
                </mat-button-toggle-group>
                @if (f.control === 'ai') {
                    <mat-button-toggle-group [value]="f.side ?? 'friendly'" hideSingleSelectionIndicator
                        aria-label="Side" (change)="e.updateFlight(i, { side: $any($event.value) })">
                        @for (s of sides; track s.value) {
                            <mat-button-toggle [value]="s.value" [matTooltip]="s.tooltip" matTooltipShowDelay="300">{{ s.label }}</mat-button-toggle>
                        }
                    </mat-button-toggle-group>
                }
            </div>
            @if (f.control === 'ai') {
                <mat-form-field class="w-full" subscriptSizing="dynamic">
                    <mat-label>AI pilot</mat-label>
                    <mat-select [value]="f.pilot?.model ?? 'CLASSIC'" (selectionChange)="e.setPilotModel(i, $event.value)">
                        @for (m of pilotModels; track m.value) {
                            <mat-option [value]="m.value">{{ m.label }}</mat-option>
                        }
                    </mat-select>
                </mat-form-field>
                @if (f.pilot?.model === 'TUNABLE') {
                    <div class="flex flex-wrap gap-1">
                        @for (preset of presets; track preset.id) {
                            <button mat-stroked-button type="button" [matTooltip]="preset.description" matTooltipShowDelay="300"
                                (click)="e.setPersonality(i, preset.personality)">{{ preset.label }}</button>
                        }
                    </div>
                    @for (slider of sliders; track slider.key) {
                        <div class="flex items-center gap-2">
                            <span class="w-28 shrink-0 cursor-help text-xs underline decoration-dotted underline-offset-4 opacity-70"
                                [matTooltip]="slider.tooltip" matTooltipShowDelay="300" tabindex="0">{{ slider.label }}</span>
                            <mat-slider class="min-w-0 flex-1" [min]="slider.min" [max]="slider.max" [step]="slider.step">
                                <input matSliderThumb [value]="knob(f, slider)"
                                    (input)="setKnob(i, slider, $event)">
                            </mat-slider>
                            <output class="w-12 text-right text-xs tabular-nums">{{ knob(f, slider) }}{{ slider.unit }}</output>
                        </div>
                    }
                }
            }

            <mat-tab-group mat-stretch-tabs="false" animationDuration="0ms" [selectedIndex]="e.tab() === 'loadout' ? 1 : 0"
                (selectedIndexChange)="e.tab.set($event === 1 ? 'loadout' : 'waypoints')">
            <mat-tab label="Waypoints">
            <div class="flex flex-col gap-3 pt-3">
            @let last = f.waypoints.length - 1;
            <fieldset class="flex flex-col gap-2 rounded border border-white/20 p-2 pt-1"
                [class.bg-cyan-400/15]="e.selectedPoint() === 'start'" [style.border-color]="e.selectedPoint() === 'start' ? selectedColour : null" (click)="e.selectPoint(i, 'start')">
                <legend class="px-1 font-mono text-xs opacity-80">1</legend>
                <div class="flex items-center gap-2">
                    <mat-form-field class="min-w-0 flex-1" subscriptSizing="dynamic">
                        <mat-label>Type</mat-label>
                        <mat-select [value]="f.start.kind === 'runway' ? 'start' : 'turn'"
                            (selectionChange)="$event.value === 'start' ? setAirport(i, 'start', airports(f.start)[0]) : e.setAirStart(i)">
                            <mat-option value="start" [disabled]="airports(f.start).length === 0">Takeoff</mat-option>
                            <mat-option value="turn">Turning point</mat-option>
                        </mat-select>
                    </mat-form-field>
                </div>
                @if (f.start.kind === 'runway') {
                    <div class="grid grid-cols-2 gap-2">
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Airport</mat-label>
                            <mat-select [value]="f.start.airfield" (selectionChange)="setAirport(i, 'start', $event.value)">
                                @for (a of airports(f.start); track a) {
                                    <mat-option [value]="a">{{ a }}</mat-option>
                                }
                            </mat-select>
                        </mat-form-field>
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Runway</mat-label>
                            <mat-select [value]="f.start.designator"
                                (selectionChange)="setRunway(i, 'start', f.start.airfield, $event.value)">
                                @for (r of runways(f.start.airfield, f.start); track r.designator) {
                                    <mat-option [value]="r.designator">{{ r.designator }}</mat-option>
                                }
                            </mat-select>
                        </mat-form-field>
                    </div>
                } @else {
                    <div class="grid grid-cols-2 gap-2">
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Alt {{ alt().label }}</mat-label>
                            <input matInput type="number" [value]="toAlt(f.start.altM)"
                                (change)="e.updateAirStart(i, { altM: num($event) * alt().si })">
                            <button matSuffix mat-button type="button" class="!min-w-0 !px-1 font-mono"
                                [matTooltip]="refTooltip(f.start.altRef)" matTooltipShowDelay="300"
                                [attr.aria-label]="refTooltip(f.start.altRef)"
                                (click)="e.updateAirStart(i, { altRef: otherRef(f.start.altRef) })">{{ refLabel(f.start.altRef) }}</button>
                        </mat-form-field>
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Speed {{ spd().label }}</mat-label>
                            <input matInput type="number" [value]="toSpd(f.start.speedMps)"
                                (change)="e.updateAirStart(i, { speedMps: num($event) * spd().si })">
                        </mat-form-field>
                    </div>
                }
            </fieldset>

            @for (w of f.waypoints; track $index; let j = $index) {
                <fieldset class="flex flex-col gap-2 rounded border border-white/20 p-2 pt-1"
                    [class.bg-cyan-400/15]="j === e.selectedPoint()" [style.border-color]="j === e.selectedPoint() ? selectedColour : null" (click)="e.selectPoint(i, j)">
                    <legend class="px-1 font-mono text-xs opacity-80">{{ j + 2 }}</legend>
                    <div class="flex items-center gap-2">
                        <mat-form-field class="min-w-0 flex-1" subscriptSizing="dynamic">
                            <mat-label>Type</mat-label>
                            <mat-select value="turn" [disabled]="j !== last || !!f.land"
                                (selectionChange)="$event.value === 'land' && lastToLanding(i)">
                                <mat-option value="turn">Turning point</mat-option>
                                <mat-option value="land" [disabled]="airports(w).length === 0">Landing</mat-option>
                            </mat-select>
                        </mat-form-field>
                        <button mat-icon-button type="button" aria-label="Remove waypoint"
                            (click)="e.removeWaypoint(i, j)">✕</button>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Alt {{ alt().label }}</mat-label>
                            <input matInput type="number" [value]="toAlt(w.altM)"
                                (change)="e.updateWaypoint(i, j, { altM: num($event) * alt().si })">
                            <button matSuffix mat-button type="button" class="!min-w-0 !px-1 font-mono"
                                [matTooltip]="refTooltip(w.altRef)" matTooltipShowDelay="300"
                                [attr.aria-label]="refTooltip(w.altRef)"
                                (click)="e.updateWaypoint(i, j, { altRef: otherRef(w.altRef) })">{{ refLabel(w.altRef) }}</button>
                        </mat-form-field>
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Speed {{ spd().label }}</mat-label>
                            <input matInput type="number" [value]="toSpd(w.speedMps)"
                                (change)="e.updateWaypoint(i, j, { speedMps: num($event) * spd().si })">
                        </mat-form-field>
                    </div>
                </fieldset>
            }

            @if (f.land?.kind === 'runway') {
                @let land = $any(f.land);
                <fieldset class="flex flex-col gap-2 rounded border border-white/20 p-2 pt-1"
                    [class.bg-cyan-400/15]="e.selectedPoint() === 'land'" [style.border-color]="e.selectedPoint() === 'land' ? selectedColour : null" (click)="e.selectPoint(i, 'land')">
                    <legend class="px-1 font-mono text-xs opacity-80">{{ f.waypoints.length + 2 }}</legend>
                    <div class="flex items-center gap-2">
                        <mat-form-field class="min-w-0 flex-1" subscriptSizing="dynamic">
                            <mat-label>Type</mat-label>
                            <mat-select value="land" (selectionChange)="$event.value === 'turn' && e.landingToTurningPoint(i)">
                                <mat-option value="turn">Turning point</mat-option>
                                <mat-option value="land">Landing</mat-option>
                            </mat-select>
                        </mat-form-field>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Airport</mat-label>
                            <mat-select [value]="land.airfield" (selectionChange)="setAirport(i, 'land', $event.value)">
                                @for (a of airports(land); track a) {
                                    <mat-option [value]="a">{{ a }}</mat-option>
                                }
                            </mat-select>
                        </mat-form-field>
                        <mat-form-field subscriptSizing="dynamic">
                            <mat-label>Runway</mat-label>
                            <mat-select [value]="land.designator"
                                (selectionChange)="setRunway(i, 'land', land.airfield, $event.value)">
                                @for (r of runways(land.airfield, land); track r.designator) {
                                    <mat-option [value]="r.designator">{{ r.designator }}</mat-option>
                                }
                            </mat-select>
                        </mat-form-field>
                    </div>
                </fieldset>
            }
            </div>
            </mat-tab>

            <mat-tab label="Weapons / skin">
            <div class="flex flex-col gap-3 pt-3">
                @let liveries = e.liveriesOf(f.aircraftId);
                @if (liveries.length > 1) {
                    <mat-form-field class="w-full" subscriptSizing="dynamic">
                        <mat-label>Skin</mat-label>
                        <mat-select [value]="f.aircraftId" (selectionChange)="e.setAircraft(i, $event.value)">
                            @for (a of liveries; track a.id) {
                                <mat-option [value]="a.id">{{ a.livery ?? a.name }}</mat-option>
                            }
                        </mat-select>
                    </mat-form-field>
                } @else {
                    <p class="m-0 text-xs opacity-70">This aircraft has one skin.</p>
                }
                @if (f.control === 'player') {
                    <p class="m-0 text-xs opacity-70">The player's flight is flown in the aircraft picked in the game; its skin and stores apply when that is this airframe.</p>
                }

                @let pylons = e.aircraftOf(f.aircraftId)?.pylons ?? [];
                @if (pylons.length === 0) {
                    <p class="m-0 text-xs opacity-70">This aircraft has no pylons.</p>
                } @else {
                    <div class="flex items-center gap-2">
                        <h3 class="m-0 flex-1 text-sm font-medium opacity-80">Pylons</h3>
                        <mat-slide-toggle [checked]="e.symmetric()" (change)="e.symmetric.set($event.checked)"
                            matTooltip="A store picked for a pylon also goes on its twin on the other wing." matTooltipShowDelay="300">Symmetric</mat-slide-toggle>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        @for (p of pylonFields(pylons); track p.id) {
                            <mat-form-field subscriptSizing="dynamic" (click)="e.selectedPylon.set(p.id)"
                                class="rounded" [class.bg-cyan-400/15]="e.selectedPylon() === p.id">
                                <mat-label>{{ p.label }}</mat-label>
                                <mat-select [value]="f.loadout?.[p.id] ?? ''" (openedChange)="$event && e.selectedPylon.set(p.id)"
                                    (selectionChange)="e.setStore(i, p.id, $event.value || undefined)">
                                    <mat-option value="">Empty</mat-option>
                                    @for (s of stores; track s.id) {
                                        <mat-option [value]="s.id">{{ s.name }}</mat-option>
                                    }
                                </mat-select>
                            </mat-form-field>
                        }
                    </div>
                }
            </div>
            </mat-tab>
            </mat-tab-group>
    }
</div>
`,
})
export class MissionPanel {
    readonly editor = input.required<MissionEditor>();
    readonly maxFlights = MAX_FLIGHTS;
    /** The selected flight's route colour on the map, round the selected point's card. */
    readonly selectedColour = SELECTED_COLOUR;
    /** Altitudes and speeds in the settings' units. */
    readonly alt = computed(() => altitudeUnit(this.editor().units()));
    readonly spd = computed(() => speedUnit(this.editor().units()));
    readonly controls: ReadonlyArray<{ value: FlightControl; label: string }> = [
        { value: 'ai', label: 'AI' }, { value: 'player', label: 'Player' },
    ];
    readonly sides: ReadonlyArray<{ value: FlightSide; label: string; tooltip: string }> = [
        { value: 'friendly', label: 'Friendly', tooltip: 'Flies with you and fights the hostile flights.' },
        { value: 'hostile', label: 'Hostile', tooltip: 'Attacks you and every friendly flight, breaking off its route to fight.' },
    ];
    readonly pilotModels = AI_PILOT_MODEL_OPTIONS;
    readonly presets = AI_PERSONALITY_PRESETS;
    readonly sliders = AI_PERSONALITY_SLIDERS;
    readonly stores = STORES;
    /** Breadcrumb level: the flight list, or one flight with its waypoints. */
    readonly level = signal<'flights' | 'flight'>('flights');
    readonly flight = computed(() => this.editor().mission().flights[this.editor().selected()]);
    /** The level shown: back to the list when the selected flight is gone (removed, another mission loaded). */
    readonly view = computed(() => this.flight() ? this.level() : 'flights');

    /**
     * A validation message in the panel's terms: `flights[0].waypoints[0].altM: 0-20000 m`
     * becomes `Flight 1, waypoint 2: altitude 0-20000 m` (or ft), numbered as the list is.
     */
    readableError(err: string): string {
        const m = /^flights\[(\d+)\]\.(?:(start|land)|waypoints\[(\d+)\])\.?(\w*): (.*)$/.exec(err);
        if (!m) {
            return err;
        }
        const f = this.editor().mission().flights[Number(m[1])];
        const point = m[2] === 'start' ? 'waypoint 1' : m[2] === 'land'
            ? `waypoint ${(f?.waypoints.length ?? 0) + 2}` : `waypoint ${Number(m[3]) + 2}`;
        const what = ({
            altM: () => `altitude 0-${this.toAlt(MAX_ALT_M)} ${this.alt().label}`,
            speedMps: () => `speed ${this.toSpd(1)}-${this.toSpd(MAX_SPEED_MPS)} ${this.spd().label}`,
            headingDeg: () => 'heading 0-360°',
        } as Record<string, () => string>)[m[4]]?.() ?? `${m[4]} ${m[5]}`;
        return `${f?.name ?? `Flight ${Number(m[1]) + 1}`}, ${point}: ${what}`;
    }

    open(i: number): void {
        this.editor().selectFlight(i);
        this.level.set('flight');
    }

    /**
     * One field per pylon; while symmetric, one per pair of twins instead
     * (`1 + 10`), the store picked in it going on both.
     */
    pylonFields(pylons: readonly Pylon[]): Pylon[] {
        if (!this.editor().symmetric()) {
            return [...pylons];
        }
        const byId = new Map(pylons.map(p => [p.id, p]));
        const shown = new Set<string>();
        const fields: Pylon[] = [];
        for (const p of pylons) {
            if (shown.has(p.id)) {
                continue;
            }
            shown.add(p.id);
            const twin = p.mirror ? byId.get(p.mirror) : undefined;
            if (twin && !shown.has(twin.id)) {
                shown.add(twin.id);
                fields.push({ ...p, label: `${p.id.slice(1)} + ${twin.id.slice(1)}` });
            } else {
                fields.push(p);
            }
        }
        return fields;
    }

    /** Another airframe, in its first livery; the airframe flown already keeps its livery. */
    pickAirframe(i: number, id: string): void {
        const e = this.editor();
        const f = e.mission().flights[i];
        if (f && !e.liveriesOf(f.aircraftId).some(a => a.id === id)) {
            e.setAircraft(i, id);
        }
    }

    aircraftName(id: string): string {
        const a = this.editor().aircraftOf(id);
        return a ? (a.livery ? `${a.model ?? a.name} (${a.livery})` : a.model ?? a.name) : id;
    }

    /**
     * Airports with runway ends loaded, nearest to `near` first; a runway
     * point's own airport is listed even if it is out of range.
     */
    airports(near: { lat: number; lon: number } | FlightEndpoint): string[] {
        const dist = new Map<string, number>();
        const ends: Array<{ airfield: string; lat: number; lon: number }> = this.editor().host.runwayEnds();
        for (const r of 'kind' in near && near.kind === 'runway' ? [...ends, near] : ends) {
            // Equirectangular is plenty for ranking airfields around one map.
            const dx = (r.lon - near.lon) * Math.cos(near.lat * Math.PI / 180);
            const d = dx * dx + (r.lat - near.lat) ** 2;
            dist.set(r.airfield, Math.min(d, dist.get(r.airfield) ?? Infinity));
        }
        return [...dist.keys()].sort((a, b) => dist.get(a)! - dist.get(b)!);
    }

    runways(airfield: string, current?: FlightEndpoint): RunwayEnd[] {
        const ends = this.editor().host.runwayEnds().filter(r => r.airfield === airfield);
        if (current?.kind === 'runway' && current.airfield === airfield
            && !ends.some(r => r.designator === current.designator)) {
            ends.push(current);
        }
        return ends.sort((a, b) => a.designator.localeCompare(b.designator));
    }

    setAirport(i: number, which: 'start' | 'land', airfield: string): void {
        const end = this.runways(airfield)[0];
        if (end) {
            this.editor().setRunway(i, which, end);
        }
    }

    /** The last turning point becomes the landing, on the first runway end of the first airport. */
    lastToLanding(i: number): void {
        const f = this.editor().mission().flights[i];
        const end = this.runways(this.airports(f.waypoints[f.waypoints.length - 1] ?? f.start)[0] ?? '')[0];
        if (end) {
            this.editor().lastToLanding(i, end);
        }
    }

    setRunway(i: number, which: 'start' | 'land', airfield: string, designator: string): void {
        const end = this.runways(airfield).find(r => r.designator === designator);
        if (end) {
            this.editor().setRunway(i, which, end);
        }
    }

    describe(p: FlightEndpoint): string {
        return p.kind === 'runway'
            ? `${p.airfield} runway ${p.designator}`
            : `in the air, ${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}`;
    }

    refLabel(ref: AltitudeRef | undefined): string {
        return ref === 'agl' ? 'AGL' : 'MSL';
    }

    otherRef(ref: AltitudeRef | undefined): AltitudeRef {
        return ref === 'agl' ? 'msl' : 'agl';
    }

    refTooltip(ref: AltitudeRef | undefined): string {
        return ref === 'agl'
            ? 'AGL: above ground level, measured from the terrain under this point. Click for MSL.'
            : 'MSL: above mean sea level. Click for AGL (above the terrain under this point).';
    }

    toAlt(m: number): number {
        return Math.round(m / this.alt().si);
    }

    toSpd(mps: number): number {
        return Math.round(mps / this.spd().si);
    }

    /** A TUNABLE knob as its slider shows it (percent, or g). */
    knob(f: Flight, slider: AiPersonalitySlider): number {
        const v = f.pilot?.personality?.[slider.key];
        return v === undefined ? 0 : Math.round(v * slider.scale * 10) / 10;
    }

    setKnob(i: number, slider: AiPersonalitySlider, e: Event): void {
        this.editor().setPersonality(i, { [slider.key]: this.num(e) / slider.scale });
    }

    value(e: Event): string {
        return (e.target as HTMLInputElement).value;
    }

    /** The typed number; NaN for an empty or invalid field, which validation then reports. */
    num(e: Event): number {
        return parseTypedNumber((e.target as HTMLInputElement).value);
    }
}
