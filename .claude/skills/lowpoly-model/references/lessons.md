# Lessons by part

What the user asked for, what turned out wrong the first time, and the numbers that were accepted. The numbers are
examples from one type: measure yours.

Contents: [Shape and mesh flow](#shape-and-mesh-flow) · [Canopy and cockpit](#canopy-and-cockpit) ·
[IRST and nose](#irst-and-nose-fittings) · [Intakes and nozzles](#intakes-ducts-nozzles-louvres) ·
[Wings, tail, hook](#wings-tail-and-hook) · [Landing gear](#landing-gear) · [Doors and bays](#gear-doors-and-bays) ·
[Reducing](#reducing-an-existing-model) · [Sim](#in-the-sim)

## Shape and mesh flow

- The user looks at the wireframe. Long polygons along the fuselage, engines, wings and tails; an exact mirror image.
- Too many lines crowding at the nose tip is noticed. Merge lines towards the tip (28 to 12 there), and fan them out
  again inside the radome, where the colour change hides it. Fanning out on the grey side left a visible crease of
  long thin triangles.
- A side line, sill or roofline has to be one even curve. Points each within 3 cm of the reference but alternately
  high and low read as lumps; fit a smooth curve through the measurements instead of using them raw.
- Make an outline that has a corner in it (square intake) with a point at the corner, or it is cut diagonally.

## Canopy and cockpit

- **How it opens is per type, so check a photo or blueprint.** Su-33: one hood, hinge just behind the rear glass,
  about 30 degrees, the fairing behind stays on the fuselage, the cockpit's side panels lift with the hood. MiG-35:
  hinged at the back with rams, about 36 degrees. Su-25UB: both hoods hinge at the back; assuming they opened to the
  side was wrong.
- A hood that would cut the spine needs its turning point moved inside the fuselage. Test the whole travel.
- Windscreen and hood are hollow shells, or opening shows a wall of glass.
- **Frames** (`lean.bar`): four-sided, even width from every angle, flush with the glass, never standing proud.
  Accepted: 3.5 cm wide, 3 cm deep; where windscreen meets hood, one bar on each. No rounded glass corners beside a
  bar, they make its ends look wider. Frames can be arched in side view; check photos. Metal skirt under the hood
  glass about 10 cm on the Flankers.
- Cockpit inside and panels **black**, seat very dark grey.
- Pilot: after moving the pilot or eye point, check seat and headrest under the glass too, not only the head. A seat
  raised with the pilot poked through the closed canopy.

## IRST and nose fittings

- See-through ball (the canopy's glass material) with a sensor inside, gold head and dark lens.
- Keep the reference's size and place. It sits beside the windscreen: the glass is cut out round it with a narrow
  metal strip, and the fuselage swells into a shoulder under it with a near-vertical outer side. Shrinking it or
  moving it forward to avoid the glass was the wrong fix twice.
- Refuelling probe stowed in a dark recess; small probes, vanes and blades are cheap and get asked for.
- Radome: its own colour and length from photos.

## Intakes, ducts, nozzles, louvres

- Intake shape from the front view: Flankers have sharp upper corners and about 3 cm radius below; the Su-25 has
  thin rounded lips. "Not that round" means missing corner points.
- Inside, simple is wanted: a square tube following the ramp down to a flat dark wall (or a clean fan face).
- Look into each intake after every belly or bay change: fairings and belly panels have poked into the duct unseen.
- Nozzle: 12 petals in two metal tones, short pipe ending in a dark wall. No flame holder.
- A dark bay wall painted on the nacelle can trip `nacelle_check`, which takes it for duct: exempt it by material.
- Movable louvres: one part per slat, hinged at the front edge, opening into a real recess.

## Wings, tail and hook

- Fold lines and fairing joints leave millimetre gaps that show as seams (16 mm was noticed). Share the points.
- Outer stabilators may fold; root fairings may move with the stabilator. Check before merging meshes, and ask what
  "combine" should leave separate (rudders stay separate).
- **Rudders:** check blueprint, texture and photos, not only the mesh. They may stop below the fin tip, be split in
  two, and carry small tabs that move. The mesh had no cut where all three showed one.
- Flaps may be two segments; model both, the rear riding under the front.
- Hook: fork and pivot, box arm in black and white bands, shoe with claw, a fairing it stows into, attached to the
  belly. It is authored about a pivot inside the hull, so anything that drops "hidden" faces will eat it.

## Landing gear

- Take pivot, axis and wheel positions from the reference's folded legs; an estimated main pivot was 30 cm off.
- A leg is more than a tube: outer housing with collar, bright piston, scissor links, foot and axle, side arms, and a
  jack whose rod stays pinned to the leg over the whole travel.
- **Test the whole travel early.** A folded main wheel is about 1 m across: the bay has to be that wide, often
  reaching in over the intake duct, with the wheel rolling in edge-on and turning flat inside. A path search that
  rejects contact at each step found one. A gear that only fits at both ends cuts through doors and walls between.
- Struts compress in the sim: parked about 15 cm, maximum 40 cm was accepted; test that wheel and links clear the leg.
  Wheels may hang lower in the air than parked (about 20 % was asked for on the Su-25) without changing parked height
  or stowed position.
- Legs longer than real are sometimes wanted for looks; they must draw back in to fit the same bays.
- Check doors against the ground with the struts compressed (the Su-25's main doors can only open 54 degrees).

## Gear doors and bays

- Cut doors from the hull's own polygons (`lean.door`); shut, they are flush. Doors laid 2 cm on top looked like
  steps, doors with their own outline left wedge-shaped cracks.
- A door's hinge edge must be straight. Where the hull's edge bends, hinge along its lowest points so nothing swings
  up into the bay.
- Sequence doors that would brush each other (`when=`).
- Inside: a raised rim or frame, a few ribs, a small jack; dark bay with ribs and pipes. Keep them clear of the folded
  tyre.
- A real opening in the hull, not a dark patch stuck on it; dark walls behind (a pale engine wall showed).

## Reducing an existing model

Prefer rebuilding lean. If you must reduce, `examples/su33_v4/slim.py` is a working reducer, and these are the things
it got wrong before it was taught not to:

- rods, cylinders, pistons, links, legs, hook, probe collapse to flat ribbons: exempt them, build them lean instead;
- symmetry and lengthwise lines are lost: reduce one half and mirror it, allow collapses only along the lines;
- shared door and frame edges are pulled apart, slots open under frames: pin those vertices;
- cockpit and bay ribs look hidden and vanish.

Afterwards compare `counts --against` the full build and look at the `sheet`.

## In the sim

- Register the pack in `builtinPacks.ts` under a new id; leave an existing aircraft of the type alone unless asked.
- Without its own flight data a new aircraft flies on the default F-16-like data: say so.
- Louvres and other new controls need a sim rule before they move there.
- Pack paint from the Hangar's Paint mode lives in `viewer/db`, untracked: a push does not carry it.
