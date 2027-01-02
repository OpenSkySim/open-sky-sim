# Su-27 Flanker aircraft import

`import_flanker.py` turns the aircraft of Su-27 Flanker 1.5 into the `fl_*.aircraft.pack` files in `assets/packs`.

**The models are not ours.** They come from the game data in
[su-27-flanker-redux](https://github.com/Lost-Engines/su-27-flanker-redux), whose notice credits the game to Eagle
Dynamics and gives no licence to reuse its content. This repository's MIT licence covers the script, not the packs.

## Running it

The input is a folder of `.blend` files, one per aircraft, named `<label> (<game id>).blend`, in which every moving
part is an object driven by the properties of a `..._CONTROLS` object.

```
python blender/flanker_import/import_flanker.py BLEND_DIR assets/packs \
    a50 f15 f16 il76 mig23 mig27 mig29 mig31 su24 su25 su27 tu142 tu22 tu95     # Python with bpy 5.3
blender -b --python blender/flanker_import/import_flanker.py -- BLEND_DIR assets/packs su24 tu22
python blender/lowpoly_aircraft/check_pack.py assets/packs/fl_su24.aircraft.pack
```

A new aircraft also needs its line in `src/script/state/builtinPacks.ts`. The same input gives the same bytes.

## What it makes

- 1 unit is 1 m. The origin moves so that the wheels stand 2 m under it, where the sim's legs are.
- Control surfaces, swing wings, airbrakes and propellers are `surfaces`; the landing gear is one animated model.
  The printed `worst` is the largest gap between a surface posed the sim's way at full travel and the original.
- Airbrakes that lie inside the skin when closed carry `hideAtRest`. Materials end in `_1s`: the models rely on back
  faces not being drawn.
- `fl_su27` is the standard Su-27 only. Its 26 numbered paint schemes are read only with `--schemes`, which adds them
  as liveries. The two Su-27 Jupiter variants (`jupiter`, `jupiter2`) are not shipped: name the ids you want, as above.
- The game's pilots and seats are left out (`crew.py`). `pilotSeats` holds their eye points, where the sim seats its
  own pilot and ejection seat. The Tu-22M3 has no crew to be seen. The shipped packs were made before this and had
  their crews taken out by running `crew.py` on them.
- Weapons are left out; where they hung is kept as pylon stations. Bomb bays, cargo doors and tail guns stay shut
  and still, as the sim has no control for them.
- There is no flight model in a pack, so each aircraft flies on the sim's default one.
