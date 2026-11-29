# Flytastic

Two versions of the same flight viewer:

| Version | Renderer | Geographic data |
| --- | --- | --- |
| Original Flytastic | Original Flytastic WebGL 2 port | Our local copy of the original GEODAT files |
| Swisstopo | CesiumJS | Terrain, surface heights and aerial imagery streamed from swisstopo |

## Run

Install Node.js 22 or newer:

```powershell
npm ci
npm start
```

Open <http://localhost:3000>. Choose the version using **Version**.
The server listens only on the local machine. Use `PORT` to change the port.

The original version reads `models/original/GEODAT`, or the directory named by
`FLYTASTIC_DATA`. Its data files are excluded from Git; retain a separate backup.
See [the original dataset notes](models/original/README.md). If they are missing,
the original option is disabled and the viewer defaults to Swisstopo.

Swisstopo requires internet access, with no geographic data preparation, API key,
Cesium ion account, or locally hosted swisstopo dataset.

## Flattened

The **Flattened** checkbox appears only in the Swisstopo version:

- **Checked:** swissALTI3D ground terrain. Trees and houses remain visible in the
  aerial photograph, but have no raised geometry.
- **Unchecked:** swissSURFACE3D Raster heights include roofs and tree canopies.

Mountains retain their shape in both cases. Switching versions or the checkbox
preserves the camera and speed limit and saves the selection in the URL.
Switching versions pauses flight; the checkbox keeps the navigation mode.
Direct links are `/?model=original`, `/?model=swisstopo&flattened=1`, and
`/?model=swisstopo&flattened=0`.

The surface is a heightfield: small features are softened, and bridges have no
space modeled underneath. Published source coverage and acquisition dates can
differ from the aerial photographs. Missing surface coverage retains ground.
Surface loading is heavier than bare-ground loading, particularly at high speeds.
The checkbox switches terrain in place, retaining imagery and bounded surface
caches. Returning to an already viewed surface avoids rebuilding its heightmaps.

## Controls

### Photograph a house: first texture workshop

1. Run `npm start`, choose **Swisstopo**, and enable **Nearby houses & trees**.
2. Zoom close to a house, below 450 m above ground, and wait for its geometry.
3. Click **Texture a house…**, then click a visible building. The workshop opens
   that building in another tab. Drag to orbit it, scroll to zoom, and click a
   face or choose one from the face menu.
4. Everyone can contribute immediately; there are no accounts or registration.
5. Choose a JPEG, PNG, or WebP photograph, or drag one onto the photo alignment
   view (at most 10 MiB / 24 megapixels). Move
   the four numbered handles until the yellow face outline matches the photo.
   Scroll over the photo to zoom, drag its background to pan, or enter exact
   handle coordinates. Switch faces freely while keeping the photograph loaded;
   returning to a face restores its working alignment for that photo. Loading
   images, selecting faces, and adjusting handles never change the house texture
   or display confirmation dialogs.
6. **Save draft** applies only the current face to the atlas and both house views,
   preserving other saved faces. Only the baked 4096 × 4096 JPEG is uploaded;
   the photo and its handle positions stay in your browser. Repeat for other faces.
   Working alignments on other faces remain temporary until saved.
7. Until the hosting owner first finalizes a house, each save also updates its
   provisional rendered texture. After finalization, saves affect only the draft.
   The owner reviews the draft and clicks **Finalize draft** to replace the
   rendered texture. Reload the landscape to load the rendered version. Geometry outside edited
   houses keeps its existing appearance.

The left column has two stacked views: an isolated house above and the same
house in Flytastic below, with aerial imagery, terrain, and nearby houses/trees.
Both start on the side you clicked in the landscape, with the clicked face
selected. Cameras are linked by default: orbit or zoom in either pane to update
both. Uncheck **Link cameras** to inspect hidden faces independently, or click
**Match views** to copy the last-used camera to the other pane. Drag the divider
to resize the panes (or focus it and use the up/down arrow keys). Both panes show
the selected face outline, saved texture, and camera bearing. The isolated view
uses a bold yellow border with a dark edge, plus dashed edges for hidden faces.
The **← Flytastic** link returns to the lower landscape pane's current camera,
including when the two panes are unlinked.

New layouts are optimized once on the server before the first photo edit. The
preparation removes duplicate triangles, reconstructs planar boundaries, samples
visibility from outside the building, and gives exposed walls more detail than
hidden floors or internal roof caps. xatlas packs the actual face shapes, tries
rotations and texture densities, and keeps the best valid layout found within a
12-second packing budget. A separate worker keeps the server responsive; complex
geometry can take longer overall. Preparation has a 45-second hard timeout.

Photo alignment stays upright, independent of atlas placement or rotation. Every
face, including currently untextured faces, receives its permanent allocation.
Completed layouts are persisted before photographs are saved and reused across
users and restarts. Concurrent requests for one building share a preparation;
at most two different buildings prepare simultaneously. Atlases are 4096²; packing
runs on a 1024² grid and scales the result, preserving its verified padding.

Existing layouts keep their normalized UVs when moving from 1K to 4K; their old
texture is upscaled on the next save. **Optimize texture layout** removes duplicate
geometry and transfers the existing atlas into a newly packed draft without
source photographs. A finalized rendered texture remains unchanged until owner
approval. The atlas preview and coverage indicator let you inspect the result.

Try the complete editing and saving workflow without live geographic downloads
at `/house-editor.html?demo=1`. This explicitly labeled demo uses a synthetic
gable-roof house; its lower pane has no live surroundings. It does not alter a
real building in the landscape.

The server retains two texture slots per house: **draft** and **rendered**. Matching
slots share one JPEG file; replaced files are deleted. There is no additional
previous-version history. Small records retain building identity, approval state,
attribution, and frozen UV frames/source-triangle identifiers. Source photographs,
handle coordinates, and building vertices are not stored. Geometry is reloaded
from the pinned swisstopo source. On startup, legacy records are migrated: retained
texture pixels are preserved and old photo assets, geometry snapshots, accounts,
and obsolete versions are removed.

Storage defaults to `.local/house-textures/`, excluded from Git. Set
`FLYTASTIC_TEXTURES` to choose another persistent directory. Owner access uses
`FLYTASTIC_OWNER_KEY`, configured by the hosting owner, or an automatically
generated `owner-key` file inside the storage directory. Enter that key under
**Owner controls** to unlock **Finalize draft** and the review queue. No contributor
accounts, including a special `root` account, are needed. Owner sessions expire
after a day or server restart. Keep the key private; it is never served as an asset.
The server still listens on loopback only; Cloudflare deployment requires a
separate Workers API/storage adaptation.

The first version uses exact revisioned tile/part/feature identities, connected
planar triangle groups, optimized polygon packing, manual perspective alignment,
and one texture per building. Roof and wall features sharing the same swisstopo
UUID are grouped into one editable building, including UUIDs written with or
without braces. Clicking either component opens the same geometry and atlas.
The landscape replacement hides every member of the group. It supports non-convex planar faces and preserves
holes using the original triangles. There is no automatic migration when source
geometry changes. Current limits are 50,000 triangles / 800 faces per building
and 16 resident custom building models. Unused islands use neutral wall/roof colors. Custom houses
follow the existing detail fade, terrain-cell clipping, and layer cleanup.

Run `npm run test:house-textures` for the Chrome demo pipeline check. Set
`LIVE_HOUSES=1` when running it to additionally select and texture a real
swisstopo house and reload it in the landscape. Test data and screenshots use
separate `.local/house-test-*/` directories. See
[HOUSE-TEXTURING.md](HOUSE-TEXTURING.md) for the design and milestone scope.

`npm run measure:house-atlas` compares the original shelf layout with optimized
packing on the revisioned Ritterhaus source. It reports actual polygon coverage,
facade pixel dimensions, duplicate removal, and elapsed time; artifacts are under
`.local/house-atlas-benchmark/`. Source imagery is not required. The packer uses
[xatlas](https://github.com/jpcy/xatlas) through the pinned MIT-licensed
`xatlas-wasm` dependency.

### Nearby houses and trees (Swisstopo)

**Nearby houses & trees** is optional and starts off. Enable it in the Swisstopo
settings, or use `/?model=swisstopo&detail=1`. It uses the same revisioned official
swisstopo building and vegetation geometry as SwissExplorer. It adds no facade
textures, windows, outlines, ambient occlusion, or tree subdivision.

Detail enters below 450 m above local ground and leaves above 650 m. In the
default ground-only mode, only source leaf tiles within 800 m are considered;
visible detail fades between 500–750 m from the camera. Up to 12 house tiles and
12 tree tiles remain resident in that mode. These
limits deliberately allow gaps in dense areas. There is one preparation job and
one model admission at a time, a 2 MiB source-tile limit, an 8192-feature limit
per tile, and a shared 64-feature/1 ms color application budget per frame.
Oversized or failed detail leaves the aerial photograph visible. New admissions
pause after slow frames. These budgets reduce risk; they do not establish a
guarantee against browser, driver, or GPU upload stalls.

Selection favors tiles in the current camera view, updating as position or view
direction changes. New detail draw commands wait for asynchronous GPU shader
preparation using `KHR_parallel_shader_compile`. Its adapter is pinned to Cesium
1.146.0 and wraps only the detail models; it changes no global prototypes, GL
methods or terrain commands. The adapter warms the exact shader variants before
Cesium initializes their uniform reflection, spreading that work across frames.
Unsupported engines or browsers retain the photographic terrain. Switching the
layer off restores model callbacks and releases unfinished shader preparation.

With nearby detail enabled, expand **House appearance · debug** to tune the
brightness of both symmetric lights together (0–300%), ambient light (0–200%),
and the shared wall color. Changes update shader uniforms immediately, including
newly arriving houses, without rebuilding geometry or shaders. Roof photo colors
are retained; the brightness controls affect roofs and walls. Trees keep their
existing appearance. Values are saved in the URL as `houseLights`, `houseAmbient`
and `houseWalls`, survive reloads and detail toggles, and can be restored with
**Reset house appearance**. Percentages scale the default lighting values.

An isolated worker discovers nearby tiles in the source manifests, inspects
model bytes, decodes roof geometry and samples SWISSIMAGE. Roof colors use
area-weighted samples inside the largest roof triangles, rejecting brightness
outliers. Walls use a neutral color because aerial imagery cannot reliably
capture facades. Trees reuse SwissExplorer's canopy sampling and woodland color
constraints. The shapes remain opaque, with a short ordered-pixel transition;
colors are ready before geometry is revealed. There are no extra surface
texture maps. Photo colors use zoom 17, while the existing terrain imagery
retains zoom 16; acquisition differences, shadows and silhouettes can still
produce visible transitions.

Nationwide source manifests are fetched and parsed in the worker on first use;
these can be much larger than the small nearby geometry selection. Its manifest
cache retains six documents; its photo cache retains 32 images and sampling
uses two image transfers at a time. The browser stores at most 128 color results,
keyed by source revision, transform, algorithm and month. The initial manifest
download can delay detail; base terrain and flight continue independently.

By default, the layer uses **Flattened** ground throughout, including at high
altitudes. Enable **Raised terrain with complete detail tiles** to retain the surface
elsewhere, or use `/?model=swisstopo&detail=1&detailSurface=1`. This optional mode
uses the original raised surface below terrain level 16 and the original ground
provider at level 16. Terrain is chosen when loading, built once by Cesium, and
never edited after loading. There are no footprint rasters, terrain masks,
duplicate ground grids, local remeshing jobs or vertex-array replacements.

Before a level-15 parent may refine to its four closest level-16 children, every
building and tree source tile overlapping that parent's entire rectangle must
be prepared, including geometry outside the camera view. Shared source tiles
load once. Up to two nearby parents (eight ground cells) and 128 unique source
tiles are retained. The original surface parent remains visible if coverage is
incomplete, unavailable or exceeds the budget. Complete-cell coverage can load
more geometry, and may take longer to appear on a cold connection, than the
small view-based selection in ground-only mode. Model admissions remain serial.

A Cesium 1.146.0 adapter controls only refinement for this viewer. Cached fine
tiles cannot reappear without complete scenery. Models are clipped to the cells
actually rendering ground terrain; they have no distance fade within those
cells, so the whole tile receives its houses and trees. Native upsampled terrain
retains its ground provenance without copying height grids. Switching off
restores the original refinement method and terrain preference. This mode still
incurs the existing raised surface's streaming cost outside the closest cells.
Ground-only detail remains the default fallback.

The unlit detail models also disable their owned Cesium environment-map and IBL
updates: they do not need reflection textures or the otherwise synchronous BRDF
lookup shader compilation. This does not change global lighting or terrain.

Switching detail off restores the previous Flattened preference, retains
the current camera and flight, cancels its requests, terminates its worker and
removes its primitives, shaders, callbacks and Blob URLs. With the option off,
no detail module, worker, model or photo-color requests are started. The original
Flytastic renderer is unaffected.

`node scripts/check-near-detail.mjs` checks live photo-colored geometry, runtime
disable during flight, request cleanup, terrain restoration and altitude gating.
It requires Chrome and live swisstopo access. Reports and screenshots are under
`.local/near-detail/`. The unit suite checks sampling coordinates, tree model URL
rebasing, source validation, altitude hysteresis and worker cleanup. Use paired
flights on the target GPU to assess worst frames as well as average frame rate.
Set `DETAIL_SURFACE=1` for the live check to exercise complete-cell readiness,
ground-cell selection, restored terrain preference and the tuning controls.
The unit suite checks that every required source is ready before refinement,
that terrain goes directly to the right provider, and that cached and provisional
tiles cannot draw houses through a raised surface.

`node scripts/measure-near-detail.mjs` records sequential 60-second flights from
Zürich at 180 km/h with detail off and on. It records frame distributions, long
tasks, route distance, detail readiness and GPU identity to
`.local/near-detail/flight-report.json`. Screenshots are outside the timed flight.
`FLIGHT_SECONDS` changes duration; `DETAIL_PROFILE=1` runs only the enabled case
with Chrome CPU profiling and writes a separate `profile-report.json`. Profiled
runs are diagnostic and must not be compared as clean timing measurements.
Set `DETAIL_SURFACE=1` to compare raised terrain alone against raised terrain
with complete ground/detail cells. That writes `surface-flight-report.json` (or
`surface-profile-report.json` with profiling), preserving the flat-mode report.

**Village names** shows settlements with municipality flags/coats of arms where
available. **Mountain peaks** shows named summits with published OpenStreetMap
elevations in metres above sea level. The two
checkboxes work independently in both versions and persist in the URL
(`villages=0` / `peaks=0` hide a layer). Both start enabled.

The local settlement and flag snapshots are reused from SwissExplorer. Peaks
cover Switzerland and neighbouring mountains within 5.9–10.5° E, 45.8–47.85° N;
they are a rectangular extract, not an official summit register. Only named OSM
peak nodes with usable metre elevations are included. Sources, snapshot dates
and licences are retained in `public/overlays/`; the viewer links OSM attribution
and individual flag credits. Missing images leave text labels available.

At most 48 labels share a canvas overlay. Candidate selection and terrain
visibility checks run four times per second; screen projection follows every
frame. Labels avoid each other and controls, use bounded terrain occlusion
checks, and read only local/loaded terrain without requesting additional tiles.
Unknown terrain heights hide labels until scenery becomes available. These
elevations and approximate visibility checks are for orientation, not surveying.
Optional layer failures leave navigation and scenery running.

Village images prefer the settlement's own SVG flag, then its own coat of arms,
with the existing municipality image as fallback. Exact OSM node/Wikidata links
come from the original settlement snapshot (`data/place-identities.json`).
Reviewed exceptions, including Ürikon/Uerikon, live in
`data/village-flag-overrides.json`; names alone never establish a match.
Additional imagery is a separate local PNG sheet, so a failed village-image
download does not remove existing municipality flags. Credits are linked from
the main flag credits page.

To prepare additional village images:

```powershell
# Optional identity refresh from the matching original Overpass snapshot:
node scripts/import-place-identities.mjs <original-osm-snapshot.json>
# Inspect discovery without downloading images:
node scripts/download-village-flags.mjs --plan-only
# Download only missing source images; rerun to resume:
node scripts/download-village-flags.mjs
# Offline SVG-to-PNG conversion and publication:
node scripts/prepare-village-flags.mjs
```

The downloader reuses SwissExplorer's sequential requester, SVG selection and
retry logic, batches Commons licence metadata, and caches source images under
`.local/village-flags/`. Server cooldowns are persisted across restarts. Existing
municipality images are reused without another download. `--refresh` refreshes
the Wikidata catalogue; downloaded images remain cached. Keep a backup of
the cache if you want to regenerate the image sheet without downloading again.
Original image requests are paced at least 125 seconds apart, with at least a
10.5-minute pause after media-host throttling; longer server cooldowns win.
If original SVG access remains restricted, `--png` requests Wikimedia's official
PNG previews through imageinfo instead. These use ordinary sequential pacing
and still respect server cooldowns. PNG source URLs, hashes, original SVG
identity and licences are retained; the same offline preparation command
accepts either format and produces the same 48 × 48 browser image sheet.
Ambiguous or unlinked places retain their municipality images. Preparation
checks source hashes and current point coordinates and publishes its manifest
only after every selected original has been processed successfully.
Use `node scripts/check-village-flags.mjs` to verify Ürikon and Esslingen's
artwork in both renderers and municipality fallback when the new sheet fails.

To regenerate peaks, save the Overpass response from the exact query recorded
in `public/overlays/peaks.json`, then run
`node scripts/prepare-peaks.mjs <response.json> <endpoint>`. Preparation validates
coverage before replacing the public snapshot; it never runs on viewer startup.
Use `node scripts/check-labels.mjs` for browser checks and `.local` screenshots.

Use **Where in Switzerland?** to search for towns, summits and street addresses
through geo.admin.ch, using the search interface from Swiss Explorer. Select a
result with the mouse or arrow keys and Enter. Flight pauses and the camera
opens a terrain-aware view of the place in either version; the view is saved in
the URL. Search requires internet access, including in the original version.
Escape dismisses results, and the clear button resets the search.

Enable **Winter** for shader-based snow cover in either version. **Snow line**
sets its elevation in metres above sea level, with a gradual, irregular edge
and less accumulation on steep faces. Interpolated vertex normals keep snow
coverage smooth across triangles. Photo brightness and green tones vary snow
coverage and tint, retaining fine texture and the photograph's existing shadows.
These are visual cues, not reliable tree/rock classification.
Lighting and terrain geometry stay unchanged; there are no
falling particles. Swisstopo uses supplied terrain normals when available;
meshes without normals get them once when built. Aerial imagery has no semantic
mask, so low snow lines can also whiten water, roads and vegetation.
Winter and snow-line settings persist in the URL (`winter=1&snowLine=1600`).
The Cesium integration passes its already sampled imagery color into the snow
material through a guarded globe-shader source hook for pinned Cesium 1.146;
check this hook when upgrading Cesium. No extra imagery samples are needed.

Drag the landscape to pan, scroll to zoom toward/away from the cursor, and use
right drag, middle drag or Ctrl + left drag to orbit and tilt around the terrain.
On touch screens, drag to pan or pinch to zoom. A landscape click, drag or wheel
gesture stops flight and controls the map immediately, without a separate pause
or activation click. Map gestures work in both renderers and save the camera in
the URL. Zoom stays above terrain and within the map bounds (up to 20 km altitude).
Search input and settings leave the navigation mode alone; choosing a result
opens its map view. Native Cesium camera inputs stay disabled so a shared
terrain-anchored controller can preserve the same camera through every handoff.

Use **Start cruise**, Space, or the flight joystick
to fly; Escape pauses. W/A/S/D and arrow keys control movement, Q/E adjust target
clearance. The left vertical control sets camera pitch (−60° to +60°), and the
right vertical control sets height above the terrain. Pitch stays where you set
it while terrain-following adjusts altitude. The automatic pitch calculation is
commented out in `public/flight.js` for reference. Choose a
departure or Reset view to return. Flight pauses when the window loses focus.

## Implementation

`public/app.js` owns the camera, flight controls and version selection.
`public/map-navigation.js` handles shared map gestures; Cesium picks its loaded
terrain directly, while the original version ray-marches its local height grid.
`public/renderers/flytastic.js` handles only original local data;
`public/renderers/cesium.js` handles only swisstopo. There is no independent
renderer selection or prepared pilot.

Cesium uses native quantized-mesh ground terrain from the `20250101` publication
and current SWISSIMAGE imagery. With Flattened unchecked, nearby terrain tiles
are built by `surface-worker.js`: it fetches ground meshes and the required
Cloud Optimized GeoTIFF ranges, then returns heightmaps to Cesium. Coarse tiles
stay native; detailed heightmaps use a shared geographic grid and 8 m averaged
surface footprints. Cesium handles tile selection, mesh creation and stitching.

Surface work is limited to four terrain jobs; each reads up to two raster files
concurrently. The worker caches at most 96 sampled raster fields, about 6 MB,
and releases full decoded rasters. Catalog queries are shared across 4 km regions,
and up to 256 finished surface heightmaps (about 4 MB) are retained across checkbox
changes. The first view starts from native ground while surface detail loads.
HTTP whole-file fallbacks are disabled. Data
stays at swisstopo; only browser caching and bounded runtime caches are used.
The Swiss coordinate conversion is approximate, with metre-level horizontal
accuracy; this viewer is not intended for survey measurements.

The original renderer retains its adaptive diamond triangulation and original
height hierarchy. Terrain geometry is built in a worker; GPU uploads are spread
across frames. Local geographic assets are never modified by the viewer.

## Verify

```powershell
npm test
npm run test:browser
npm run test:search
```

The browser check uses an installed Microsoft Edge through Playwright and live
swisstopo services. It verifies the two versions, both checkbox states, camera
preservation, actual raised surface heights, flight, and local-data isolation.
Reports and screenshots go to the ignored `.local` directory.

For manual frame-stall comparisons, run `window.flytasticMetrics.reset()` in the
browser console before flying and `window.flytasticMetrics.snapshot()` afterward.
This reports frame percentiles, maximum intervals, counts above 25/33.3/50/100 ms,
and browser long tasks. It measures browser frame intervals, not isolated GPU
cost. The two versions have different data resolutions and rendering workloads.

Sources: [SWISSIMAGE](https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10),
[swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d),
[swissSURFACE3D Raster](https://www.swisstopo.admin.ch/en/height-model-swisssurface3d-raster),
[terrain service](https://docs.geo.admin.ch/visualize-data/terrain-service.html).
