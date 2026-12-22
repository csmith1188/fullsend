FULL SEND — Day & Night 16-bit Parallax Skies

Six ready-to-import game assets, each exactly 960 x 136 pixels (PNG).
The game currently renders at 480 x 270, with HORIZON_Y = 92 and
a 960 x 136 horizon strip. These layers match that strip size.

Draw back to front:
  1. fullsend-{day|night}-celestial.png (opaque sky; sun/moon/stars)
  2. fullsend-{day|night}-clouds.png (RGBA transparent background)
  3. fullsend-{day|night}-mountains.png (RGBA transparent background)

Celestial disk center: (211, 33), 28 x 28 pixels in both versions.
Cloud and terrain opacity masks are identical for day and night.
All strips wrap horizontally. The mountain panorama uses a mirrored
ridge with an offset so that the panorama loops without a hard seam.

Example parallax multipliers relative to the closest landscape:
    celestial = 0.20
    clouds    = 0.55
    mountains = 1.00
These values are suggestions, not tested gameplay settings.

Use nearest-neighbor sampling, no interpolation. Apply identical
horizontal offsets to day/night versions of each respective layer.
For a time-of-day transition, blend each corresponding pair of layers
at the same offset; then composite back to front.
The extra height below y=92 extends the mountain base behind terrain.

Preview images:
  fullsend-day-preview.png and fullsend-night-preview.png
  are assembled full-size strips (not independent parallax layers).
  fullsend-day-night-preview.png depicts the visible 92px horizon
  area of both skies stacked for comparison.

Integration: the game now loads the version 2 layers (fullsend-v2-*,
see "README (1).txt"), not these version 1 files. public/src/sky-layers.js
loads them (via loadAllAssets in assets.js) and builds the rain/hell
variants by color-grading the day/night layers (sun, moon and stars removed).
Both mode7.js (2D) and mode7-webgl.js draw the three layers per frame.
