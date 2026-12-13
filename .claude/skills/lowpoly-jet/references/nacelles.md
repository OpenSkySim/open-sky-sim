# Engine nacelles, intakes and nozzles: realistic from intake to nozzle

A nacelle reads as real when the eye can follow the air: a thin lip, a dark duct that goes
somewhere and ends at an engine face, an outer skin that swells and tapers the way the
drawing does, and an exhaust with a lip, depth and a turbine cone. A capped tube, a
paper-thin or solid ring, or a duct you can see the sky through gives a low-poly model away
at once. `lpj.nacelle` builds all of it as one closed solid; `lpj.nacelle_check` proves it.

## Read from the drawings, per nacelle

| what | where it comes from |
|---|---|
| outer centre line `cx, cz` per station | top view (x) and side view (z) nacelle outlines, `chains` + `interp` like the fuselage |
| outer `w, h` per station | top view width, side view height |
| intake lip shape (`radii` at the first station) | front view, or the drawn section at the lip; D, racetrack, rectangle, round |
| lip rake | side view (`rake_side`: lip line against vertical), top view (`rake_top`) |
| shape change along the trunk (`radii` per station) | the drawn sections; intakes go round by the compressor face |
| boat-tail stations | side and top outlines aft of the widest point |
| nozzle exit size, petal count | rear view (`n` = petals or a multiple), photos |
| splitter gap / boundary-layer diverter | top and front views: the gap between nacelle and fuselage |
| materials | skin colour to the boat-tail, metal (`'mat': '#rrggbb'` on the station) for the nozzle section, `VEHICLE_PLANE_ENGINE` inside |

Stations: `auto_stations` on the nacelle's own profiles, forced at the lip, just behind the
lip (where the lip's curve ends, ~0.5-1 lip heights aft), the widest point, the start of the
boat-tail and the exit. 5-7 stations and `n` 12-16 are enough for a fighter.

## Shape rules

- **Lip**: wall 2-6 % of the opening (`intake['lip']`); a sharp supersonic lip is the thin
  end, a subsonic Su-25 / A-10 lip the thick end. The lip ring is the same shape as the
  opening, inset, so the lip shows as an even band from 3/4 front.
- **Rake**: put the slant on the lip (`rake_side`, `rake_top`), not by shifting the first
  station: the next station must lie aft of the most-aft lip point.
- **Duct**: `depth` at least one opening height (the eye has to see in), ending in a dark
  engine face, round by default, with a short spinner. S-ducts follow the outer centre line;
  if the real duct bends out of sight, a straight `depth` of 1-1.5 heights still reads right.
- **Transition**: blend `radii` between stations (D or rectangle at the lip → round at the
  compressor) rather than switching shape at one station. `shape_ring` keeps the same
  vertex at top, side and bottom on every ring, so the loft does not twist.
- **Against the fuselage**: overlap the nacelle's inboard side into the fuselage loft
  (they are separate closed solids) but keep the fuselage out of the opening. If the
  drawing shows a splitter gap, leave it; a splitter plate is a thin `plate` in that gap.
- **Boat-tail and nozzle**: the outer skin tapers over the last 10-15 % of the nacelle to the
  exit; the exit lip is thinner than the intake lip; a metal segment (`'mat'`) from the
  boat-tail start; a dark nozzle `depth` of 0.5-1 exit diameters to a turbine face with a
  tail cone (`cone`). Fighters with petal nozzles: `n` = petal count (12-16) so the
  facets read as petals.
- **Buried engines** (F-16, MiG-29 style intakes that disappear into the fuselage): build the
  intake trunk with `nozzle=None` (its rear is capped inside the fuselage) and the exhaust as
  its own `nacelle` with `intake=None` (front capped inside the fuselage).

## Checks (all must pass before moving on)

1. `lpj.nacelle_check(obj)` → `ok`, for each nacelle and its mirror:
   watertight (0 open edges); 9 rays into the intake and 9 into the nozzle all hit the dark
   duct (none see sky, none hit bare skin, nothing of `Body` in front); visible depth ≥ half
   the opening height; lip between 0 and 15 % of the opening; no duct vertex outside the skin.
2. Front and rear ortho: `render_view` on the front / rear reference + `ink.py overlay` on the
   intake and nozzle outlines (box them tightly); the lip ring should lie on the drawn lip.
3. `slice_at(s)` at the lip, at the compressor face and at the exit: the cut is a ring inside
   a ring, wall thickness visible, inner ring centred.
4. `lpj.render_closeup(png, lip_centre, (1.2, -2.2, 0.6))` and `(…, (1, 2, 0.5))` for the
   nozzle: show both to the user. Look for: an even lip band, the dark duct reaching the
   engine face, no seams of a lighter colour inside, the D / racetrack turning round
   smoothly, the boat-tail meeting the nozzle without a step.
5. Side and top overlays (step 7 of the workflow) with the nacelles in place.

`scripts/example_nacelle.py` builds twin Su-25-style nacelles (raked D intake → round →
metal nozzle) beside a fuselage, runs these checks, proves the check catches a fuselage
bulging over the intake, and writes the two close-ups (924 body triangles with fuselage).
