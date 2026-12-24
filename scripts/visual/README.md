# Visual check

Tells whether a change (a speed-up, usually) altered how the game looks. It
draws nine fixed views in a headless Chrome of its own and compares them with
frames kept from before the change.

```
npm run visual:baseline              # before: build, keep the frames
npm run visual:check                 # after: build, compare; exits 1 on a difference
npm run visual:check -- --views city,coast
npm run visual:check -- --no-build   # the last build again
```

Each command takes about 2.5 minutes plus the build. The frames are in
`.tmp/visual/`; `compared/<view>.png` shows baseline, now and the difference
(four times over) side by side. Needs Chrome or Edge (or `CHROME=path`), the
baked terrain and the `tools/` submodule.

## What passes

Both, in every view (`LIMITS` in `compare.ts`):

- at least **98 %** alike over the whole frame (mean SSIM);
- at most **0.2 %** of the 32-pixel cells changed (own SSIM under 0.8).

The second is there because the first does not see small things: with every
road gone the coast view is still 98.8 % alike.

Unchanged code scores 99.9 to 100 % with no cell changed. The draw calls and
triangles printed beside the score repeat too, so they show what a change
saved.

## How a view is made repeatable

`page.ts` runs ahead of the game and deals fixed random numbers, stops the
frame clock as the loading screen lifts, waits until all scenery is in, then
counts frames in place of time.

It does not see motion, stutter, pop-in while flying, or anything about
speed. Frames from another GPU or with other settings are refused, not
compared.

New views go in `views.ts`, followed by a new baseline.
