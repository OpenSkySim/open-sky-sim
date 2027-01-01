/**
 * Aircraft packs that ship with the game, so they fly without a modserver
 * (static hosting included). They are built by blender/lowpoly_aircraft and
 * copied to dist/assets/packs by the webpack config.
 */
export interface PackEntry {
    id: string;
    packUrl: string;
}

export const BUILTIN_PACKS: readonly PackEntry[] = [
    { id: 'lp_yak44', packUrl: 'assets/packs/lp_yak44.aircraft.pack' },
    { id: 'lp_mig29kub', packUrl: 'assets/packs/lp_mig29kub.aircraft.pack' },
    { id: 'lp_ka29', packUrl: 'assets/packs/lp_ka29.aircraft.pack' },
    // blender/lowpoly_aircraft/examples/su33_v3/build_su33_v3.py (lowpoly-jet skill)
    { id: 'lp_su33', packUrl: 'assets/packs/lp_su33.aircraft.pack' },
    // blender/lowpoly_aircraft/examples/su33_v4/build_su33_v4.py (lowpoly-jet skill)
    { id: 'su33_v4', packUrl: 'assets/packs/su33_v4.aircraft.pack' },
    // blender/lowpoly_aircraft/examples/su27kub/build_su27kub.py (lowpoly-jet skill)
    { id: 'su27kub', packUrl: 'assets/packs/su27kub.aircraft.pack' },
    // blender/lowpoly_aircraft/examples/mig35/build_mig35.py
    { id: 'mig35', packUrl: 'assets/packs/mig35.aircraft.pack' },
    // blender/lowpoly_aircraft/examples/su25utg_v2/build_su25utg_v2.py
    { id: 'su25utg_v2', packUrl: 'assets/packs/su25utg_v2.aircraft.pack' },
    // baked from the Global Skies Collection Su-25 mod by tools/mods/build_su25t.sh
    { id: 'su25t', packUrl: 'assets/packs/su25t.aircraft.pack' },
    { id: 'su25utg', packUrl: 'assets/packs/su25utg.aircraft.pack' },
    // Su-27 Flanker's aircraft, imported by blender/flanker_import (see its README for their origin).
    { id: 'fl_a50', packUrl: 'assets/packs/fl_a50.aircraft.pack' },
    { id: 'fl_f15', packUrl: 'assets/packs/fl_f15.aircraft.pack' },
    { id: 'fl_f16', packUrl: 'assets/packs/fl_f16.aircraft.pack' },
    { id: 'fl_il76', packUrl: 'assets/packs/fl_il76.aircraft.pack' },
    { id: 'fl_mig23', packUrl: 'assets/packs/fl_mig23.aircraft.pack' },
    { id: 'fl_mig27', packUrl: 'assets/packs/fl_mig27.aircraft.pack' },
    { id: 'fl_mig29', packUrl: 'assets/packs/fl_mig29.aircraft.pack' },
    { id: 'fl_mig31', packUrl: 'assets/packs/fl_mig31.aircraft.pack' },
    { id: 'fl_su24', packUrl: 'assets/packs/fl_su24.aircraft.pack' },
    { id: 'fl_su25', packUrl: 'assets/packs/fl_su25.aircraft.pack' },
    { id: 'fl_su27', packUrl: 'assets/packs/fl_su27.aircraft.pack' },
    { id: 'fl_tu142', packUrl: 'assets/packs/fl_tu142.aircraft.pack' },
    { id: 'fl_tu22', packUrl: 'assets/packs/fl_tu22.aircraft.pack' },
    { id: 'fl_tu95', packUrl: 'assets/packs/fl_tu95.aircraft.pack' },
];

/** The built-in packs plus the modserver's; a pack the server lists replaces the built-in one of that id. */
export function mergePackLists(server: readonly PackEntry[], builtin: readonly PackEntry[] = BUILTIN_PACKS): PackEntry[] {
    const served = new Set(server.map(p => p.id));
    for (const p of builtin) {
        if (served.has(p.id)) {
            const url = server.find(s => s.id === p.id)?.packUrl;
            console.info(`[packs] ${p.id}: the modserver's pack (${url}) replaces the built-in ${p.packUrl}`);
        }
    }
    return [...builtin.filter(p => !served.has(p.id)), ...server];
}
