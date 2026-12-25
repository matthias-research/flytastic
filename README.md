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

### Customize a house

Choose **Swisstopo**, enable houses, select a house, then choose **Haus anpassen**.
The editor previews the whole building while you adjust roof color, wall color,
horizontal window spacing, window width, window height, window shutters and shutter color.
Use the eyedropper beside **Dachfarbe**, **Wandfarbe** or **Farbe der Fensterläden** to pick a visible pixel
anywhere on your screen. Press Escape to cancel. If the browser does not
support screen picking, the standard color fields remain available.

On phones, tap the camera icon beside a color and allow camera access. Aim the
center circle at the surface and pinch to zoom. The swatch shows the average
color inside the circle. **Farbe übernehmen** applies it to the preview.
**Abbrechen** keeps the previous color. **OK** saves the house settings.
Camera access requires HTTPS or localhost. Images stay on the device and
are never saved or uploaded.

Horizontal spacing remains adjustable, including one window per wall at its maximum.
Vertical floor spacing stays fixed. Width ranges
from 10% to 100% of the horizontal spacing. Height ranges from 10% to 100% of
the storey height, with the top edge held fixed while the bottom grows downward.
Shutters and sills follow the window height. Shutters disappear as horizontal gaps close.
**Alles automatisch** clears all overrides. **Fensterläden** is a checkbox. Shutters are procedural surface details, like the windows.
**Fenster** is checked by default. Unchecking it hides all procedural windows,
frames, sills and shutters while retaining their settings for when windows are enabled again.

**OK** saves changes and returns to the previous camera view. **Cancel**
discards the preview and returns to the same view with the saved settings.
If saving fails, the editor stays open with your changes. Contributions require
no account. Building UUIDs keep settings associated across source tile revisions;
otherwise settings belong to the selected source tile and feature.

To match several houses, select a house and click **Kopieren** below
**Haus anpassen**. Select another house and click **Einfügen** to apply and
save the settings immediately. The clipboard stays in the current browser tab
for repeated pastes. It includes the source house's generated colors and window
dimensions when those controls are automatic. Each target keeps its own geometry.

Every saved edit is visible immediately. Each house also has a private backup.
Both start with the normal aerial roof colors and procedural facade settings,
represented by empty overrides. On the first upgrade the existing visible
settings become trusted backups. Future saves and pastes change only the current
settings. Restoring the same settings as the backup clears the review flag.

Open **Ansicht → Debug → Hausänderungen prüfen** and enter the owner key. The local
server reads `FLYTASTIC_OWNER_KEY` or the `owner-key` file in the house data
directory. The hosted app uses `OWNER_KEY`. The owner session lasts eight hours.
**Geänderte Häuser hervorheben** marks changed houses in orange. Select a house
to see its actual colors. **Vergleichen** previews the backup for this viewer,
**Akzeptieren** replaces the backup with the current settings and **Ablehnen**
restores the backup for everyone. **Aktualisieren** loads other contributors'
recent changes. A revision check prevents overwriting or reviewing a newer
edit by accident.

The editor and viewer use `/api/house-appearance`. The public batch contains
only current settings. Private backups are fetched individually on comparison.
The store ignores archived photo and paint records. Local settings live in
`.local/house-textures/` unless you set `FLYTASTIC_TEXTURES`.
The old `/api/house-textures` routes return HTTP 410, including direct links
to photos and painted images.

Try `/house-editor.html?demo=1` for an offline synthetic house. Run
`npm run test:house-appearance` for Chrome checks of the preview, saves, reloads,
Cancel and mobile layout. Screenshots use isolated `.local/house-appearance-browser-*/`
directories. The [archived texturing tools](archive/house-texturing/) are separate from the application.

### House numbers (Swisstopo)

Under **Ansicht**, enable **Häuser und Bäume** and **Hausnummern**, or open
`/?model=swisstopo&detail=1&houseNumbers=1`. Numbers stay fixed two metres
above the roof and disappear beyond 300 m from the camera. Street names and
place labels have priority in the shared limit of 48 labels. Terrain and
buildings can obscure the numbers.

The viewer matches loaded buildings to the
[official directory of building addresses](https://www.swisstopo.admin.ch/en/official-directory-of-building-addresses)
by federal building ID (EGID). A single number uses the model centre.
Buildings with multiple entrances use the individual address coordinates.
Older building tiles, including Stäfa, may lack EGIDs or roof-height metadata.
For these tiles the viewer uses official entrance coordinates and intersects the
rendered roof directly, without assigning addresses to the nearest building.
Entrances without a matching rendered roof stay unlabelled. Roof lookups are
bounded and cached so numbers can appear progressively as buildings load.
The Swiss address tiles load on demand independently of OpenStreetMap.
©swisstopo · [Terms of use](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices).

To refresh the bundled 10 km tiles, run these commands from the repository
root with Python 3.11 or newer in PowerShell. The source archive stays in
`.local`. The [manifest](public/house-numbers/manifest.json) records the source
URL, archive modification date and SHA-256 checksum.

```powershell
New-Item -ItemType Directory -Force .local
$source = (Get-Content -Raw public/house-numbers/manifest.json | ConvertFrom-Json).source
curl.exe --fail --remote-time --output .local/swiss-addresses.csv.zip $source
python scripts/prepare-house-numbers.py
```

Run `npm run test:house-numbers` for Chrome checks and screenshots in
`.local/house-numbers/`.

### Nationwide route layers (Swisstopo)

**Ansicht → Verkehrswege** groups road classes, railways, tunnels and their names.
**Wanderwege**, **Velowege** and **Skipisten** toggle independently. Skipisten are
mapped downhill runs and do not depend on the Winter appearance setting.
Velowege includes bicycle/MTB route relation members, dedicated cycleways and
mapped cycle lanes. Hiking/foot route relation members supplement path tagging.
These are OSM map features, not live opening, safety or accessibility information.
The Geofabrik Switzerland extract includes adjacent border areas.

**Debug → Verkehrswege · Details** contains individual road classes, name controls
and opacity. Route selections and opacity remain in URL parameters, for example
`/?model=swisstopo&osm=primary,cycle,pistes&osmOpacity=85`.

The viewer loads `public/overlays/routes/index.json`, then nearby compressed tiles
on demand, with two concurrent downloads, at most 49 selected tiles and a decoded
cache of 64 tiles. Ways shared across tile borders are deduplicated by OSM way ID.
Distant geometry is replaced as the camera moves; high-altitude views show a bounded
local selection rather than rendering every road in the country.
Data attribution, snapshot time, counts and the input checksum are in the index.
The old Interlaken extract remains only as a regression fixture.

Regenerate from the public [Geofabrik Switzerland PBF](https://download.geofabrik.de/europe/switzerland/index.html):

```powershell
python -m pip install --target .local/osm-python osmium==4.4.0
curl.exe --fail --location --output .local/switzerland-latest.osm.pbf https://download.geofabrik.de/europe/switzerland-latest.osm.pbf
python scripts/prepare-switzerland-routes.py
node scripts/check-route-data.mjs
```

The generator retains complete way coordinates and original way tags, expands
nested hiking/bicycle/piste route relation memberships, excludes indoor features
and area polygons, and writes content-addressed gzip tiles before the new index.
It needs several GB of memory for node locations and extracted geometry.
Publish the index and its referenced tiles together. The static Cloudflare build
copies this directory; the local server serves the same paths.


### Nearby houses and trees (Swisstopo)

**Häuser und Bäume** starts enabled in Swisstopo and can be disabled under
**Ansicht**. Direct links can use `detail=1` or `detail=0`. The layer uses
swisstopo building and vegetation geometry. Roofs keep their SWISSIMAGE
colors. Across Switzerland each building gets a stable
wall color from a 24-color palette, keyed by its source UUID, then its EGID
or tile and feature ID if needed. Colors and windows are simulated. At close
range windows include recessed frames, panes and sills. They fade between
280 and 650 m, or sooner when viewed at a shallow angle.
Buildings marked as sacred buildings or chapels in swisstopo's `OBJEKTART`
get one row of windows with the usual horizontal spacing. The row starts at
the lowest eave of the usable walls and extends down 85% of the wall height
by default. Separately classified church towers have no generated windows.

The scenery uses these defaults for all houses, including those previously
painted or textured. Saved appearance settings override the defaults.

The [May 2026 building index](https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20260520/tileset.json)
stays pinned because saved edits reference tile URLs and feature IDs. For
Gossau ZH the viewer and walking surface also use 422 tiles from the
[November 2026 publication](https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/20261116/sb3_0/tileset.json).
Run `node scripts/check-building-coverage.mjs` to verify that the supplemental
tiles exist and their bounds avoid all original tiles. Add `--print` to
regenerate the coverage rows in `public/near-detail-policy.js`.

In Walk and the default Fly view, nearby trees use four procedural broadleaf
and conifer variants. They inherit swisstopo's position, rotation, scale and
sampled canopy color. The variant is a stable visual choice based on location.
It does not identify the real species. Level 2 extends all the way to the
trunk, with 1,420 triangles per broadleaf tree and 1,948 per conifer.
Under **Ansicht → Debug → Baumdetails · Stufe 2**, set its range from 100 to 1000 m
in 10 m steps. The default is 100 m. The URL saves it as `treeRadius`.

At the default setting Level 2 blends into lighter trees between 75 and
100 m. The lighter meshes group foliage along the same main limbs and use
212 triangles per broadleaf tree and 222 per conifer. They extend to 1500 m,
blending into the original swisstopo trees over the last 10% of that range.
During walking and active flight **Flight scenery radius** also limits the
range (800 m by default). Set it to 1500 m or more for full coverage.
Add `treeDetail=0` to compare with the originals.

The mesh worker builds shared geometry and a foliage cutout on first approach.
The renderer uploads one resource per frame, then draws instanced batches.
The renderer prioritizes the nearest trees, including small trees beside
taller neighbours. Walking, flying and map views share the same limits of
6,144 Level 2 trees and 12,288 replacements in total. In dense forests the
renderer shortens the detail range and blends the distant trees first.
Sustained slow frames gradually reduce these limits, and sustained fast
frames restore them. Fine bark and foliage patterns soften when they become
smaller than a pixel. Active flight with the optional raised-surface terrain
keeps the original trees. Tree detail has no effect on movement.

`npm run test:trees` compares two 10-second flights in Chrome, captures Walk
screenshots and checks toggling the layer. Results go to `.local/tree-detail/`.
The flight test uses a 1500 m scenery radius. Set `TREE_SCENERY_RADIUS=800`
for the viewer default, `TREE_RADIUS=1000` for maximum Level 2 range,
`TREE_FOREST=1` for the 75 m hillside route with Level 2 set to 1000 m
in `.local/tree-forest/`
or `TREE_COLD=1` to start flight as soon as the first tree tile appears.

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
Phones without that extension use Cesium's normal shader compilation while
retaining the same tile admission, readiness and clipping rules; initial shader
compilation may briefly pause a frame. Unsupported Cesium versions still retain
the photographic terrain. Switching the layer off restores model callbacks and
releases unfinished shader preparation.

With nearby detail enabled, expand **Building lighting** to tune the
brightness of both lights together (0–300%), ambient light (0–200%),
and the tint of the generated wall colors. Changes update shader uniforms immediately, including
newly arriving houses, without rebuilding geometry or shaders. Roof photo colors
are retained; the brightness controls affect roofs and walls. Trees keep their
existing appearance. Values are saved in the URL as `houseLights`, `houseAmbient`
and `houseWalls`, survive reloads and detail toggles, and can be restored with
**Reset house appearance**. Percentages scale the default lighting values.

An isolated worker discovers nearby tiles in the source manifests, inspects
model bytes, decodes roof geometry and samples SWISSIMAGE. Roof colors use
area-weighted samples inside the largest roof triangles, rejecting brightness
outliers. The worker groups adjoining vertical triangles into walls and fits
whole window columns and rows below the eaves. Narrow walls, short spans and
parts with ambiguous or oversized wall meshes keep the palette alone. An
RGBA8 lookup for each resident part uses four texels (16 bytes) per feature
and a window coordinate pair per wall vertex. The map and flight renderers
share one request to `/api/house-appearance/batch` per viewer. The response
contains building keys and settings. Each scenery worker looks up saved colors,
window sizes, visibility and shutters during tile preparation. It uses the
saved spacing to calculate the grid before the first draw, including when
aerial colors are cached. A paste refreshes the affected tile's lookup while
keeping its geometry. If the batch is unavailable, the viewer uses automatic
settings so the landscape remains visible.
Trees reuse SwissExplorer's canopy sampling and woodland color
constraints. The shapes remain opaque, with a short ordered-pixel transition;
colors are ready before geometry is revealed. Photo colors use zoom 17, while the existing terrain imagery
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

At most 48 labels share the screen, including depth-tested house numbers.
In Swisstopo Walk mode with 3D scenery enabled, Cesium also depth-tests
village names and flags, mountain peaks, street names and tunnel labels.
Nearby buildings and trees cover the parts behind them. The shared layout
still reserves each label's space so other labels keep their priority.
For settlements and peaks, candidate selection starts up to four times per
second and yields at a 1 ms budget per frame. The previous selection stays
visible and follows the camera while the next one is prepared. A worker
tests sight lines against a copy of the visible Cesium terrain, reusing
unchanged meshes. If the worker is unavailable, checks run incrementally.
Labels avoid each other and controls, use bounded terrain occlusion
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
download does not remove existing municipality flags. Village artwork now loads
in parallel with the municipality sheet and can display independently. Downloads
allow 60 seconds for image sheets and retry transient failures once, so a slow
phone/tunnel connection does not permanently drop the corrected village flag
after 15 seconds. Credits are linked from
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
artwork in both renderers, municipality fallback when the new sheet fails, and
village artwork arriving after a simulated slow phone download.

To regenerate peaks, save the Overpass response from the exact query recorded
in `public/overlays/peaks.json`, then run
`node scripts/prepare-peaks.mjs <response.json> <endpoint>`. Preparation validates
coverage before replacing the public snapshot; it never runs on viewer startup.
Use `node scripts/check-labels.mjs` for browser checks and `.local` screenshots.

Run `npm run test:flight` on an idle machine with hardware-accelerated Chrome
and internet access. It measures the default 20-second flight south from
Interlaken and 60 seconds over Zürich at 180 km/h, including cruise startup
after five seconds of loading. Each route must show labels and cover ground.
The benchmark flags a 99th percentile above 33.34 ms, more than one frame
over 50 ms per ten seconds on average, or any frame over 100 ms.
When upgrading Cesium, verify both the visible-mesh adapter and the gradual
expansion of external Swiss scenery hierarchies with `npm run test:view-streaming`
and the flight benchmark.

Use **Where in Switzerland?** to search for towns, summits and street addresses
through geo.admin.ch, using the search interface from Swiss Explorer. Select a
result with the mouse or arrow keys and Enter. You arrive in flight
300 m south of the destination, 100 m above ground and facing the selected
place. Near the southern map edge the offset is shortened to stay in bounds.
**Mein Standort** places you at your location at a target height of 5 m.
Swisstopo raises the camera as needed to clear
roofs. For municipalities, search prefers the matching town label
within the municipality's bounds. If none is available, it uses a matching
settlement from the search results or keeps the municipality's reference point.
The camera position is saved in the URL.
Search requires internet access, including in the original version.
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
In Cesium, each plain left-button drag keeps a fixed map distance per mouse
pixel until release. A speed cap prevents sudden jumps near the horizon.
On long drags, the point you grabbed may move away from the cursor.
On touch screens, drag to pan or pinch to zoom. A landscape click, drag or wheel
gesture stops flight and controls the map immediately, without a separate pause
or activation click. Map gestures work in both renderers and save the camera in
the URL. Zoom stays above terrain and within the map bounds (up to 20 km altitude).
Typing a search leaves the navigation mode unchanged until you select a result.
Native Cesium camera inputs stay disabled so a shared
terrain-anchored controller can preserve the same camera through every handoff.

### Moving between walking and flying

Use the right slider or Q/E to set height above ground. The top-right box
shows the selected height in metres on the first line. Movement switches
from walking to flying at 50 m, the slider midpoint. Passing over a roof or a slope
does not switch modes. Changing height keeps your heading, camera pitch,
steering input and cruise setting.

| Slider position | Target height | Maximum speed before the user limit |
| --- | ---: | ---: |
| Bottom | 2 m | 20 km/h |
| Quarter | 10 m | 100 km/h |
| Half | 50 m | 500 km/h |
| Three quarters | 500 m | 2,778 km/h |
| Top | 2,000 m | 5,000 km/h |

Maximum speed rises by 10 km/h per metre up to 100 m. It then increases
from 1,000 km/h to 5,000 km/h at 1,000 m. The speed slider limits
both modes. Push the middle stick forward to accelerate. With a 5 m target,
half travel gives 5 km/h and full travel gives 50 km/h. When walking, the
first 20% of sideways travel on either side of centre is ignored.
At 50 m, a full turn while moving banks the camera by 5°. The maximum bank
increases gradually to 10° at 150 m. Over the same range, steering smooths
out, the maximum turn rate drops from 30°/s to 20°/s and throttle becomes linear.

Use A/D to turn, W to advance, S to brake, Space to toggle cruise and Escape
to pause. Arrow keys also control movement when a slider is not focused.
The left slider controls camera pitch from −60° to +60°. Dragging or zooming
the map pauses movement. Choose a departure or Reset view to return.
Movement pauses when the window loses focus.

Swisstopo keeps the walking camera at least 25 cm above the roof height
map, even when 3D scenery is hidden. Trees do not raise the camera.
A worker samples nearby buildings into a 512 × 512 grid. At street level it
covers 128 m at 0.25 m resolution. Faster walking at higher targets expands
coverage. When slowing down in flight at or below 200 m, the viewer starts
loading a street grid at the predicted stopping point. Changing the target
cancels obsolete work. Up to six completed grids (6 MiB) stay available for
return visits. Roof edges include a 40 cm margin. Movement waits if the next
step still lacks ground or building coverage.
Run `npm run test:walk` for Chrome checks in Interlaken.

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


## Rendering

**Ansicht → Debug** has four independent rendering settings. The viewer uses
mobile defaults for a coarse primary pointer or a browser reporting a mobile
device. Resizing a desktop window leaves its settings alone.

| Setting | Mobile | Desktop | URL parameter |
| --- | --- | --- | --- |
| Rendering on demand | On | Off | `renderOnDemand` |
| Reduced resolution | On | Off | `reducedResolution` |
| Ambient occlusion | Off | On if supported | `ao` |
| Antialiasing | Off | On | `antialiasing` |

Only changed settings are written to the URL (`1` for on, `0` for off).
The normal 3D resolution uses the device pixel ratio up to 2. Reduced resolution
uses 75% of the device pixel ratio, capped at 1. The interface and overlay
canvas keep their usual resolution. Swisstopo switches between 4× and single
sampling in place. Original Flytastic restores the camera on reload when
changing antialiasing and has no ambient occlusion stage.

On-demand rendering sleeps after motion and pending scene updates settle.
Input, resizing and arriving data wake the viewer. Both modes reuse unchanged
label layouts, route selections and roof lookups. Run `npm run test:rendering`
for browser checks of both sets of defaults, toggles, idle work and navigation.

Both terrain viewers share a daylight sky in `public/sky.jpg`. It follows
the camera's heading, pitch and bank and stays fixed during translation.
The image contains the whole upper hemisphere in stereographic projection.
Run `npm run prepare:sky` with Chrome and WebGL 2 to regenerate it after
changing the cloud or lighting parameters in `scripts/prepare-sky.mjs`.

## Mobile controls

On phones with fullscreen support, turning to landscape offers **Vollbild
einschalten**. Confirm to hide browser navigation, or choose **Nicht jetzt** to
continue in the page. Returning to portrait exits fullscreen. Dismissal or manual
fullscreen exit does not prompt again until the next landscape transition. The
viewer and photo editor share this behavior; desktop and unsupported browsers
continue normally. Run `npm run test:fullscreen` for the rotation/browser checks.

Search and **Mein Standort** sit at top left, with **Ansicht** below. The top-right
box shows target height, altitude above sea level and speed. Compact flight controls
sit at bottom right. Location requires browser permission and a secure context. The
Swisstopo version starts with nearby detail enabled unless `detail=0` is supplied.
Real-device camera/browser behavior and mobile GPU performance still need field
validation.


`node scripts/check-mobile-houses.mjs` additionally checks a live swisstopo house:
tap selection, the building card and outline, one landscape editor with nearby
houses, portrait layout, and the exact return camera. It uses a separate texture
store and requires live swisstopo access. Viewer regression checks default to Edge;
set `FLYTASTIC_TEST_BROWSER=chrome` to run them with installed Chrome instead.


## Permanent Cloudflare deployment

Live application: **https://flytastic.matthi3010.workers.dev**. This is a separate
Worker in the same Cloudflare account as Jellyfish. Both original Flytastic and
Swisstopo are available; this PC can be switched off.

```powershell
npm test
npm run test:cloudflare
npm run deploy
```

`npm run deploy` builds and publishes the app and vendor assets. It preserves
saved settings. Deployments are manual; a Git push does not
publish. Before deploying, the predeploy script checks for `SESSION_SECRET`
and `OWNER_KEY`. When both Turnstile keys are missing it creates or reuses
the managed **Flytastic house edits** widget for the configured public hostname
and sets `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` using Wrangler. This
requires permission to manage Turnstile widgets and Worker secrets. Existing
key pairs are preserved. Only the site key is sent to guest browsers.

`npm run deploy:preview` runs the Cloudflare runtime locally. Set test-only
`SESSION_SECRET` and `OWNER_KEY` in an ignored `.dev.vars` file and sign in
as owner to edit in this isolated preview. `npm start` runs the loopback
development server without Turnstile.

The Worker serves static assets and the original landscape API. Original imagery
archives live as 32 MiB R2 chunks and are decoded on demand. House settings
use the existing SQLite-backed Durable Object. The house editor
does not access R2. Guest sessions use signed, secure, HTTP-only cookies.
Guest saves and pastes require a fresh server-verified Turnstile token on the
hosted site. The server allows ten changed saves per rolling minute per IP
and per guest session. No hourly quota applies. Review decisions do not count.
The current shared appearance index is intended for the initial deployment.
Nationwide contribution volume will require geographic partitioning.

Initial provisioning used `scripts/configure-cloudflare-secrets.mjs` and
`scripts/upload-cloudflare-data.mjs` for the landscape data. Running secret
configuration again rotates the session-signing secret. Set the private owner
key separately with `wrangler secret put OWNER_KEY`. Ordinary deployments
do not require either script. Local files are excluded from app builds.

`node scripts/check-deployment.mjs` checks the live viewers, landscape data,
appearance index, editor and retirement of the old routes.

## Temporary phone preview

A protected Cloudflare Quick Tunnel can expose the local server over HTTPS while
keeping the app and house settings on this PC. Install the official portable
`cloudflared-windows-amd64.exe` as `.local/tools/cloudflared.exe`, then run:

```powershell
./scripts/start-phone-preview.ps1 -AllowedEmail your-email@example.com
```

The launcher requires a free port (3000 by default), starts hidden tunnel/server
processes, and prints the temporary URL. Cloudflare restricts access to the
specified email through a one-time PIN. The launcher sets
`FLYTASTIC_PUBLIC_ORIGIN` to that exact HTTPS origin so house saves work through the
tunnel. Forwarded proxy headers are not trusted as an origin allowlist. Local HTTP access remains available.

The PC must stay awake with its network connected. Logs and process information
are saved under `.local/`. Close the temporary preview with:

```powershell
./scripts/stop-phone-preview.ps1
```

This uses the existing local texture storage and is separate from the permanent
Workers/R2 deployment. The URL changes whenever a new tunnel starts.


Decoder bundles used by background workers load through `vendor-modules.js`.
It fetches only same-origin `/vendor/` JavaScript with credentials, checks the
response type and size, then imports a temporary Blob URL. This avoids retaining
a failed direct import through an authenticated tunnel. Transient downloads retry
once and failed promises are evicted so later requests can recover. No tunnel
access rules are bypassed. Run `node scripts/check-protected-decoders.mjs` for
worker checks covering authentication, login-page rejection, retry, concurrent
loading, GeoTIFF exports and actual Draco WASM initialization.

The **Ansicht** menu puts attribution under **Info** and advanced controls under
**Debug**. Run `npm run test:menu` for desktop/mobile menu and grouped-control checks
without terrain downloads, and `npm run test:osm` for the live route viewer check.
