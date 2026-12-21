FULL SEND — Day & Night Parallax Skies, Version 2

Six PNG game assets, each 960 x 136 pixels.

Draw back to front, with independent horizontal wrapping:
  1. fullsend-v2-{day|night}-sky.png
     Opaque sky, sun or moon, stars and clouds (all move together).
  2. fullsend-v2-{day|night}-mountains.png
     Transparent distant mountain ridges, filled beneath the skyline.
  3. fullsend-v2-{day|night}-trees.png
     Transparent foreground evergreen forest, filled below the treeline.

Suggested relative parallax multipliers:
  Sky          0.20
  Mountains    0.55
  Trees        1.00

These are starting values, not tested in gameplay.
The sky artwork is identical to version 1, with clouds composited into
the same sky texture. Landscape art has been redrawn as distinct layers
in the same style. Each landscape strip uses a mirrored, offset panorama
for horizontally continuous looping.

The sun and moon both have a center at (211, 33) and a diameter of
28 pixels. Mountain and tree opacity masks match exactly across day/night.
Apply identical layer offsets to each day/night pair during transitions.
Use nearest-neighbor sampling; the assets match the original 960 x 136
horizon strip and its visible top 92 pixels at the default horizon.

Preview files are composites only; do not load them as layers.
No repository files were changed.
