# Fuselage from three views and cross-section slices

## The model of a station

At station `s` every ring is the drawn cross-section shape, normalised to its own box, then
scaled into the box the other two views give there:

```
half width  w(s)        = top view, interp(Top_Fuselage edge)
bottom, top zb(s), zt(s) = side view, interp(Side_Fuselage lower / upper line)
shape       (nx, nz)     = blend of the two nearest drawn sections, nx, nz in 0..1
ring point  = (nx * w(s), Y(s), zb + nz * (zt - zb)), mirrored to -X
```

This is exactly what `lpj.body_rings` does. It keeps the silhouette in side and top views
true to the drawing (the box) while the sections carry what the views cannot: chines,
flat sides, the bulge of a nacelle, a keel.

## Choosing stations

- `auto_stations(s0, s1, [top, bot, hw], tol)` inserts the sample that deviates most from
  straight lines until all are within `tol`. Start with `tol` ≈ 0.2 % of the length
  (3 cm on a 15 m jet); raise it for budget, lower it where the eye looks (nose, canopy).
- `forced`: every drawn section's station, canopy front/rear, windscreen arc, intake lip,
  wing root LE/TE (so the junction has a ring), tail cone start, nozzle exit.
- Two stations closer than ~1 % of the length rarely pay for their ring; merge them.

## Sections

- Trace **half** a section, top centreline → bottom centreline, on the side that is clean.
  `ink.py section --centre ...` gives the rays; for concave parts (intake fairing beside the
  cockpit, nacelle under a wing glove) rays from one centre fold back on themselves:
  trace by hand or split the part into its own loft.
- `half_shape(pts, n)` resamples by arc length. Arc-length sampling keeps the vertex
  density even, but a sharp chine may fall between samples: put a vertex on it by tracing
  that corner and using an `n` that lands on it, or loft chined parts with explicit rings.
- Use the same `n` for all sections of one loft (7–11 for a fighter fuselage, 5–7 for a
  canopy, 13+ only where the shape needs it: the ring has 2n-2 points).
- Between the first/last drawn section and the nose/tail the shape is held: add a
  nose section (ellipse, or from the front view's radome outline) if the shape changes.
- Sections drawn looking aft (`rear`) are mirrored: place them with `view='rear'`.

## Parts the single fuselage loft should not carry

Give each its own loft (or panel), meeting the fuselage with a little overlap inside:

| part | loft from |
|---|---|
| canopy / windscreen (GLASS) | side canopy outline top + sill, width from front view |
| spine / dorsal fairing | side top line minus the fuselage top; top-view width |
| intakes, engine nacelles, nozzles | `lpj.nacelle`: lip, duct, engine face, boat-tail, nozzle in one closed solid; see [nacelles.md](nacelles.md) |
| radome / nose cone | front-view ellipse sections, ends in a point |
| tail cone | rings to the tail; a single-engine exhaust in the tail is a `nacelle` with `intake=None` |
| LERX / wing glove | thin loft or a panel with the LERX outline as planform |

Overlaps are fine (the sim draws solid, closed parts). Gaps are not: check the slices.

## Checks

- `slice_at(s)` at each drawn section, front ortho view with the section image at that
  station: the cut should lie on the drawn line.
- `render_view` + `ink.py overlay` for side, top and front.
- Look along the fuselage in a perspective view for kinks between stations: a kink means a
  missing station or a section blended across a shape change (add a drawn or interpolated
  section there).
