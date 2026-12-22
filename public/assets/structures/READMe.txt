FULL SEND — 16-bit Structure Texture Pack

23 new opaque pixel-art PNG textures for seven structures:
  Stadium bleachers: front, back, left, right, crowd roof.
  Cream siding ranch home: front, back, end.
  Two-story brick home: front, back, end.
  Tan mobile home: front, back, end.
  Blue mobile home: front, back, end.
  Auto parts store: front, back, end.
  Off-road park office: front, back, end.

INSTALL
Copy the contents of public/assets/structures/ in this archive into
the repository's public/assets/structures/ directory. All filenames
are new; existing textures do not need to be overwritten.

structure-presets.json contains seven suggested preset definitions in
the same field format as STRUCTURE_PRESETS in public/src/structures.js.
You can add these entries to that object to expose them in the map
editor's preset picker, or manually select the textures and enter the
listed dimensions in the structure tool. They are NOT automatically
registered just by copying the PNGs. Set the position and angle when
placing the actual object on a map. Do not paste the preset object
itself into track-data.json as if it were an array of placed structures.

Enable Fit for all four wall overrides. The same end texture is used
for both ends of each house, trailer, store and office. The engine
clips gable-end textures to the roof profile; the roof is separate.
Generic roof materials already in the repo are reused: shingles.png,
corrugated-metal.png, tar-roof.png and cvg-roof.png.

BLEACHERS
  width: 240; depth: 84; height: 20; peakHeight: 40; ridgePos: 1.
  roofTexture: bleachers-crowd.png; texScale: 40.
  front: bleachers-front.png, Fit
  back: bleachers-back.png, Fit
  left: bleachers-left.png, Fit
  right: bleachers-right.png, Fit

The high wall is at the back. The roof is the sloping seating surface,
not a canopy. Rotate the structure so that its low front faces the
racetrack. Adjust texScale to tune spectator density. This uses the
existing single-slope mesh, not stepped individual 3D seats. The
braced end textures are mirrored to follow the roof slope.

PREVIEW
fullsend-structure-preview.png is a separate flat-ground rendering
of the actual structure mesh and texture UVs, using nearest-neighbor
sampling and an illustrative orthographic camera. It is not an
in-game screenshot. fullsend-texture-sheet.png shows all 23 PNGs.
No repo files have been modified; in-game placement remains to be
tested. Dimensions are suggested starting points, adjustable as needed.
