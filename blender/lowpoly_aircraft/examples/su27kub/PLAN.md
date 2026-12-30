# Su-27KUB (Su-33UB): plan to build it from the Su-33 v4

The Su-27KUB is the side-by-side two-seat carrier trainer converted from a Su-33 prototype (T10K-4). One aircraft flew,
bort "21 blue", first flight 29 April 1999. This plan models that prototype, with its fixed AL-31F nozzles.

## References

Third-party images: keep local in `data/su27kub_refs/`, never commit them.

Drawings

| file | what | size |
|---|---|---|
| [sukhoi-su-27-kub-flanker-su-33.png](https://i0.wp.com/redsamovar.com/wp-content/uploads/2019/11/sukhoi-su-27-kub-flanker-su-33.png) | side, top and front view (credited to A. Mikheev) | 960×570, 87 KB |
| [marque-repli.png](https://i0.wp.com/redsamovar.com/wp-content/uploads/2020/01/marque-repli.png) | top view with the wing fold line marked | 540×687, 51 KB |
| [3384.jpg](https://i0.wp.com/redsamovar.com/wp-content/uploads/2019/11/3384.jpg) | top view over the Su-27K (V. Drushlyakov) | 756×1000, 87 KB |
| [the-blueprints.com](https://www.the-blueprints.com/blueprints/modernplanes/sukhoi/28398/view/sukhoi_su-27_kub/) | the same drawing at 3578×1372, behind a login | not fetched |

Photos

| file | what | size |
|---|---|---|
| [221340.jpg](https://i0.wp.com/redsamovar.com/wp-content/uploads/2020/02/221340.jpg) | from straight ahead | 452 KB |
| [233254.jpg](https://i0.wp.com/redsamovar.com/wp-content/uploads/2020/02/233254.jpg) | right side on the ground | 340 KB |
| [218056.jpg](https://i0.wp.com/redsamovar.com/wp-content/uploads/2020/02/218056.jpg) | canopy and IRST close up | 232 KB |
| [537.jpg](https://i0.wp.com/redsamovar.com/wp-content/uploads/2020/02/537.jpg) | unpainted: the new parts are yellow | 167 KB |
| [503.jpg](https://i0.wp.com/redsamovar.com/wp-content/uploads/2020/02/503.jpg) | flying beside a Su-33 | 117 KB |

From the War Thunder forum thread, kept in `data/su27kub_refs/forum/`

| file | what |
|---|---|
| [01d4828b](https://forum-en-cdn.warthunder.com/original/3X/0/1/01d4828b091ce83cb52ada0611a5d7958416d5c5.jpeg) | second three-view drawing |
| [13f43437](https://forum-en-cdn.warthunder.com/original/3X/1/3/13f434375c1025e9f42ae30dbf2d58e2aeae84d2.jpeg) | canopy close-up from the right: the best view of the glazing |
| [e83d5181](https://forum-en-cdn.warthunder.com/original/3X/e/8/e83d5181590362045bdc057c171ba38d3f5a9a37.jpeg) | right side, close (M. Lisovsky) |
| [a1947422](https://forum-en-cdn.warthunder.com/original/3X/a/1/a1947422c31efc7104a18918dceaeccce9d9b305.jpeg) | left side on display |
| [1e5fc280](https://forum-en-cdn.warthunder.com/original/3X/1/e/1e5fc280f29db5552a4592379941c1d7b9bd2815.jpeg) | front quarter on the ground |
| [c42c083c](https://forum-en-cdn.warthunder.com/original/3X/c/4/c42c083cab5d151c075b178d9d582b036ba82bac.jpeg) | front quarter in flight |
| [348f8e32](https://forum-en-cdn.warthunder.com/original/3X/3/4/348f8e3259763188b7f796fbfe5da58745a8ba4d.jpeg) | inside a side-by-side cockpit; may be a Su-34, not the KUB |

Text: [Russian Wikipedia](https://ru.wikipedia.org/wiki/%D0%A1%D1%83-33%D0%A3%D0%91),
[Red Samovar dossier](https://redsamovar.com/2020/02/10/dossier-le-su-27kub-une-opportunite-manquee/),
[War Thunder forum post](https://forum.warthunder.com/t/su-33ub-su-27kub/161624),
[flanker.free.fr](http://www.flanker.free.fr/mono/Texte/su27kub/su-27kub.php).

There is no detailed 3D reference mesh, unlike `Su-33WT.blend` for the Su-33.

## Differences

Published figures first, then what I measured on the drawings against the Su-33 v4 model. Stations are metres aft of
the Su-33 v4's probe tip (the radome tip is at 0.8). Drawing measurements are good to about ±0.1 m.

| | Su-33 | Su-27KUB |
|---|---|---|
| crew | 1 | 2, side by side |
| span | 14.7 m | 15.9 m |
| length | 21.2 m | 21.2 m |
| height | 5.93 m | 5.7 m (fins drawn at the same height) |
| wing area | 67.8 m² | 71.4 m² |
| max take-off weight | 33 t | 38.8 t |

| area | difference | basis |
|---|---|---|
| forward fuselage | top 0.2–0.3 m higher from station 4 to 9.5; sides about 0.1 m wider each; belly unchanged | drawing |
| cross-section | egg-shaped behind the radome, something like a slimmer Su-34 | text, photos |
| canopy | about 1.65 m wide, not 1.08 m; windscreen starts at the same station (4.0); glazing ends near 7.0, not 7.6; long fixed hump behind it | drawing, photos |
| IRST | on the centreline ahead of the windscreen, not offset to the right | photos |
| wing tips | half span 7.95 m, not 7.41 m | drawing, figures |
| wing leading edge | about 0.2 m further forward | drawing, recalibrated for the build |
| wing trailing edge | about the same as the Su-33's | drawing, recalibrated for the build |
| wing fold | about 5.2 m from the centreline, not 3.56 m | drawing |
| canards | half span 3.75 m, not 3.21 m; root leading edge 0.3 m further forward | drawing |
| tailplanes | half span 5.07 m, not 4.87 m; they do not fold | drawing, text |
| fins | rudders slightly larger; same height | text |
| tail stinger | slightly smaller and its tip does not fold; no length change visible on the drawing | text, drawing |
| crew entry | ladder through the nose gear bay | text, deck photo |
| paint | three blue-greys, white radome and fin caps, blue "21", "717" on the fins | photos |

## Similarities

- Radome: same round section, about 1.1 m across, so the nose ahead of the windscreen is unchanged.
- Engine nacelles, intakes and nozzles (the drawing's intake lip matches the Su-33 v4 within 0.1 m).
- Landing gear (the text calls it identical), arrestor hook, airbrake, ventral fins, gun.
- Wing sweep, leading-edge slats, the general LERX and centre-section shape, the fin position and height.
- Refuelling probe on the left side (stowed flusher than the Su-33's).

## Uncertain

- Canopy: one source says it is fixed on the prototype. I found no photo of an open hood, and none that rules it out.
- Folded size: one source says smaller than the Su-33, another slightly larger. The fold position itself agrees.
- Wing area: Russian Wikipedia says +8 m², but its own figures give +3.6 m².
- Intakes "set back and wider apart" (Red Samovar): not visible against the Su-33, so probably compared with another type.

## Plan

1. References: download the eight images, calibrate on the radome tip, the 15.9 m span and the 21.2 m length.
   Check: top and side view agree within 0.1 m on the canard tips, wing tips and fin tips.
2. Script: `examples/su27kub/build_su27kub.py` loads `build_su33_v4.py` and replaces only what differs, so later Su-33
   fixes carry over. Branch from `su33-v4`, including its uncommitted leg and hook fixes.
   Check: with nothing replaced it reproduces the Su-33 v4.
3. Forward fuselage (stations 0.8 to 9.5): raised and widened lofts, hump, centreline IRST, probe.
4. Canopy and cockpit: two-pane windscreen with a centre frame, side windows, black interior, two seats, two pilots, eye
   point on the left seat. The "canopy / doors" control opens a nose-bay hatch with a ladder.
5. Wing: new tips, trailing edge, fold line, and re-split flaps and aileron.
6. Canards, tailplanes (merged with their fold parts), rudders.
7. Triangle reduction with a budget near 7,300 (Su-33 v4: 6,823), then checks: moving parts, gear, doors, pack,
   outline overlay against the three drawings, tests.
8. Export, Hangar, and the sim's aircraft list, with a two-seat start on the runway and carrier deck.
