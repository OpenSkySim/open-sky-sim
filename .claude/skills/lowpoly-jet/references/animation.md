# Moving parts: control surfaces, canopy, gear and doors

## Control surfaces

Rotation: `angle = surfaceValue(control) * sign * rangeRad` about the hinge axis (right-hand)
through the pivot. `lpj.hinge_axis` turns the axis the way `lpa` does: spanwise hinges
toward +X, fin hinges toward +Z (up), fore-aft hinges toward -Y (nose). With that:

| kind | control | sign L / R | range | +1 means |
|---|---|---|---|---|
| aileron | roll | -1 / +1 | 20° | left TE down, right TE up (roll right) |
| flap | flaps | -1 / -1 | 35° | TE down |
| elevator | pitch | +1 / +1 | 25° | TE up (nose up) |
| stabilator | pitch | +1 / +1 | 20° | TE up; for taileron roll use `stabilatorLeft/Right` |
| canard | pitch | -1 / -1 | 20° | TE down (nose up) |
| rudder | yaw | +1 | 25° | TE to -X (right) |
| airbrake, spoiler | airbrake | +1 | 45° | opens; check direction, flip sign if it digs in |
| slat | slats | +1 | 15° | LE droops; slats hinge at their *rear*, often below the chord |
| canopy | doors | +1 | 40° | set sign so it opens (example: rear hinge, sign -1 lifts the front) |
| door | doors | +1 | 90° | cabin, crew or cargo door; set sign so it swings outward |

Always confirm with `lpj.preview(obj, 1.0)`; the table is a starting point, not proof.

### Hinge placement

- Plain surface: hinge on the chord line at the hinge, which is mid-thickness of the panel;
  the split panels share that face, so `make_surface(obj, a, b)` with `a`, `b` the hinge at
  the root and tip chord does it.
- Slotted / Fowler flap (Su-25, Su-33): the real hinge is below the lower skin and aft;
  put `a`, `b` there (0.3–0.6 × local thickness below the chord, near the flap's leading
  edge) so the flap moves aft as it drops; keep the range ≤ 35° so it stays visible as one
  surface.
- All-moving tail or canard: `make_surface` on the whole panel, hinge through the spigot
  (≈ 25–35 % root chord), roughly perpendicular to the fuselage.
- Rudders on twin fins: one surface per fin, role `rudderLeft/Right`, both `yaw` +1.
- Surfaces on a folding / swinging wing: add `obj['lpa_sweep_parent'] = '<wing role>'`.
- Sliding canopy: build it as a surface and set `obj['lpa_slide'] = [dx, dy, dz]` (body frame
  metres, at full travel) with `lpa_range_deg = degrees(1)`, as `lpa.build._sliding` does.

A part linked to another surface (a jack's barrel and rod) does not turn in step with it: give it
`obj['lpa_curve'] = [0, ..., 1]`, its share of the full angle at even steps of the control. Example:
`airbrake()` in `build_su33_v4.py`.

## Landing gear

Model the gear **down** and the doors **shut**; key the way up.

- A leg is several pieces (strut, tyre, hub, drag brace, leg door): each its own object with
  one material, all with the same pivot (the trunnion, at the top of the strut inside the
  bay) and the same keys, so they move as one. `gear_part(obj, pivot, keys)`.
- Shock struts: make the piston, foot, wheel and each scissor link pieces of their own and mark them with
  `strut_part(obj, 'nose'|'left'|'right', stroke, travel[, pin, axis, angles])`; `strut_pose(0..1)` shows them pressed.
  The sim presses each leg by its own load, the Hangar has a slider per leg. Example: `oleo()` in `build_su33_v4.py`.
- `leg_keys(axis, deg)`: rotation about `axis` (Blender, right-hand) by `deg` = folded.
  Left/right legs mirror: the sign of `deg` flips for rotations about Y or Z, not about X.

  | retracts | axis | left | right | nose |
  |---|---|---|---|---|
  | aft (wheel moves aft and up) | (1, 0, 0) | +90 | +90 | +90 |
  | forward | (1, 0, 0) | -90 | -90 | -90 |
  | inward (toward the centreline) | (0, 1, 0) | +90 | -90 | — |
  | outward | (0, 1, 0) | -90 | +90 | — |

  Real angles are rarely 90°: measure the stowed wheel position in the drawing's bay and
  solve the angle; a swept trunnion axis (F-16 / Su-25 mains) is a tilted `axis`.
- `twist=(axis2, deg)` turns the wheel about its own strut while folding so it lies flat in
  the bay (MiG-29, Su-27 family mains); keyed in steps to stay on the path.
- Doors: `door_keys(hinge_axis, open_deg, recloses)`. Hinge on the door's outer edge for bay
  doors (they hang open), on the inboard edge for doors that open outward. Left/right sign
  flips like the legs. `recloses=True` for doors that shut once the leg is down (front nose
  doors, the big main-bay doors on many jets): keys open at 15.5 and 27, shut at 30.
- Doors fixed to the leg (`lpa` `leg_door`): a plate built in the leg's down position, given
  the leg's keys.
- Sequence (frame 1 → 30 = extension): doors open over 1–15.5 while the legs wait, legs come
  down over 15.5–30. Retraction plays it backwards, so legs fold first, then doors shut.

### Gear checks

1. `gear_pose(1)`: the lowest tyre point equals the drawing's ground line (side view).
2. `gear_pose(0)`: no tyre, strut or door pokes through the skin; front and side ortho
   screenshots with the hull in wireframe, or `slice_at` through the bay.
3. `gear_pose(0.5)`: doors are fully open and clear of the leg's sweep.
4. Doors at frame 1 sit flush with the skin (no visible seam beyond the panel line).
5. `stats()['gear_actions']`: every gear object has its `<name>Action` and one material.

## Things the sim does not animate

Canopies and doors share the `doors` channel (Shift+C, standing still). No refuelling probe, no airbrake on the gear,
no intake doors. If the user wants one, it needs sim work in `surfaceInputs.ts` /
`aircraftDef.ts` first; say so rather than inventing a control name (`check_pack.py`
rejects unknown controls).
