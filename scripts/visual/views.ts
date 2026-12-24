/**
 * The views the visual check captures. Each is a place where a different part
 * of the renderer does the work. Changing one means a new baseline.
 */
export interface View {
    name: string;
    /** `?@lat,lng,...` fixed camera (cameraRoute.ts); none starts the flight of `settings.spawnMode`. */
    camera?: string;
    /** Over the first-run defaults (settingsStorage.ts). */
    settings?: Record<string, unknown>;
    /** Key pressed once the view has loaded, as KeyboardEvent.code. */
    key?: string;
}

export const VIEWS: readonly View[] = [
    { name: 'city', camera: '@52.505,13.4,450a,300h,82t' },
    { name: 'mountains', camera: '@43.2,42.5,4500a,0h,82t' },
    { name: 'coast', camera: '@44.44,34.15,700a,0h,85t' },
    { name: 'coast-night', camera: '@44.44,34.15,700a,0h,85t', settings: { daytime: 22 } },
    { name: 'coast-overcast', camera: '@44.44,34.15,700a,0h,92t', settings: { overcast: 70 } },
    { name: 'airfield', camera: '@27.915,-15.395,250a,10h,78t' },
    { name: 'high', camera: '@44.5,37.5,20000a,120h,75t' },
    { name: 'cockpit', settings: { spawnMode: 'runway' } },
    { name: 'carrier', settings: { spawnMode: 'carrierTakeoff' }, key: 'F2' },
];

/** The frame captured, in pixels. */
export const FRAME = { width: 1920, height: 1080 } as const;

/** Held for every view, so that a frame depends on the code alone. */
export const FIXED_SETTINGS: Record<string, unknown> = {
    // Off: it coarsens the terrain by how fast this machine happens to run.
    adaptiveDetail: false,
    volume: 0,
    // The clouds drift by the clock from the moment the page loads.
    clouds: { wind: false },
};
