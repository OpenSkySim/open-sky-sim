/** The date to fly on. Off, the sun keeps its fixed equinox path and there is no snow. */
export interface Season {
    on: boolean;
    /** Day of the year, 1..365. */
    day: number;
    /** Snow falls from the cloud cover where it is cold enough, and builds up. */
    fall: boolean;
    /** How many times faster than in life it builds up. */
    pace: SnowPace;
}

export const SNOW_PACES = [1, 10, 60] as const;
export type SnowPace = typeof SNOW_PACES[number];

export const DEFAULT_SEASON: Season = { on: false, day: 15, fall: true, pace: 10 };

/** Clamps a stored or typed season into range; anything unusable is the default. */
export function sanitizeSeason(raw: unknown): Season {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Season, unknown>>;
    return {
        on: r.on === true,
        day: typeof r.day === 'number' && Number.isFinite(r.day)
            ? Math.min(365, Math.max(1, Math.round(r.day))) : DEFAULT_SEASON.day,
        fall: typeof r.fall === 'boolean' ? r.fall : DEFAULT_SEASON.fall,
        pace: SNOW_PACES.find(p => p === r.pace) ?? DEFAULT_SEASON.pace,
    };
}

/** "15 January" for a day of the year (no leap years). */
export function formatDay(day: number): string {
    return new Date(Date.UTC(2025, 0, day)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}
