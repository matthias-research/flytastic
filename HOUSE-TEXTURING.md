# Community house texturing

Status: first implementation available. See the README's texture workshop
instructions for a walkthrough and the repeatable browser pipeline check.

## First-version scope

The implementation spans the functional path in all six milestones: source
instance selection and planar extraction; deterministic UV packing; a manual
perspective editor with 3D views of the saved texture; durable saves and published delivery;
an automated pipeline check; and local contributor accounts with owner review,
history, stale-write protection, and rollback.

Simple choices keep this version testable: the editor opens a selected building
in its own tab, atlas size is fixed at 1024², islands use xatlas polygon packing,
and storage consists of atomic JSON records and content-addressed images on disk.
The first local account is the owner. The server remains bound to loopback.
Contributors are therefore a local collaboration prototype rather than an
internet-hosted community service. Geometry identity uses the exact pinned source
tile, transform, composite part, and feature index; no cross-release identity or
automatic migration is claimed.

Milestone 5's broad building/GPU survey, larger atlas
options, public community deployment, and automatic image alignment remain
follow-up work. The checks exercise the workflow rather than establish production
scale or quality across all Swiss buildings.

Verification performed during implementation: all 61 unit tests passed, the
existing live nearby-detail regression passed, and the new Chrome workflow passed
with demo geometry and live Zurich geometry (including a source building with
644 planar groups and 3,828 triangles). The workflow checks multiple face saves,
contributor permissions, stale writes, owner publication, rollback, cold restart,
and published replacement rendering. The actual grouping count depends on which
building is picked and the current geometry; it is not a quality guarantee for
every recovered plane.

The editor now has linked, stacked isolated/landscape views, shared face outlines,
an adjustable divider, independent camera mode, matching, and bearing indicators.
The isolated view outlines the current face in bold yellow with a dark border,
with dashed lines when the face is hidden. Legacy outlines obscured by duplicate
triangles are recovered for display without altering their frozen UV layouts.
Photographs remain loaded when switching faces, and working alignments are kept
per face for the current photograph. There are no unsaved-change confirmation
dialogs. Only **Save draft** applies the current face to the atlas and house views;
other working alignments stay temporary and are not included in that save.
It opens on the viewing side and face clicked in Flytastic. New UV layouts use
geographic up for walls, uphill for sloping roofs, and north for nearly horizontal
surfaces. Face/photo coordinates are separate from atlas packing transforms.
Legacy layouts can be explicitly upgraded as a new draft, retaining original
images and remapping their alignment; publication and old revisions stay intact.
Returning through the editor's Flytastic link carries the lower landscape camera
back to the main viewer, including its position, bearing, pitch, and roll, even
with unlinked panes.

Building selection now normalizes swisstopo UUIDs and groups the associated roof
and wall features, including components in different composite parts of the same
source tile. The Ritterhaus regression verifies that roof feature 1 and wall
feature 8 in publication 20260520, tile 11/1263/1462, open the same 34-face building
and share one saved atlas. Its 528 source triangles contain 264 duplicates, removed
during optimized preparation. Missing UUIDs retain the single-feature
fallback; components across separate source tiles are not assembled in this version.
Grouped buildings have a revisioned UUID-based storage key so legacy component-only
records are retained rather than overwritten. Once a whole-building atlas is
published, it replaces any overlapping legacy component atlases in the landscape.

## Purpose

Let a user add photographic textures to the swisstopo buildings displayed in
Flytastic. Initially there is one editor: the project owner. Later, community
contributors should be able to supply and improve textures through the same
workflow.

Each edited building has a uniquely indexed server record, UV coordinates, and
one published texture atlas containing imagery for its faces. Generate these
assets on demand for edited buildings rather than for every building in
Switzerland. Buildings without custom textures retain their current appearance.

## User experience

1. Enable nearby houses and trees in the Swisstopo viewer and enter editing mode.
2. Click a building face. Highlight the selected planar surface and its boundary.
3. Upload a photograph or image showing that surface.
4. Overlay the face outline, including edges and corners, on the image.
5. Adjust the alignment using a document-scanner-style interaction: four handles
   control a perspective transformation, and the entire outline follows it.
6. Inspect the selected boundary over the photo, with image zoom and pan for
   accuracy. Switch faces freely without changing the saved house texture.
7. Save. Rectify the photograph into the face's plane, clip it to the face
   boundary, and bake it into the assigned region of the building's texture atlas.
8. Repeat for other walls and roofs, using different photographs as needed.

Saving one face must preserve previously textured faces. Unedited regions retain
a defined fallback appearance. Reopening a face should restore its source image
and alignment so the user can correct it without starting again. Working photo
alignments are local to the open editor and are discarded when it is closed or
**Reload saved** is pressed, without a confirmation dialog.

The alignment resembles a phone document scanner, but the surface boundary need
not be rectangular. A gabled wall or a non-convex church facade follows the same
mapping as a rectangular wall.

## Perspective alignment

Use a planar projective transformation (homography), rather than an affine
transformation. Photographs taken obliquely contain perspective convergence that
an affine transformation cannot remove.

Four point correspondences in a non-degenerate arrangement determine a
homography. The initial UI should use four handles at the corners of a rectangular
frame in the flattened face's coordinate system. Users position their image
counterparts; every boundary point then moves according to the same mapping.
The handles can lie outside the polygon and do not need to coincide with its
vertices. The editor must leave enough surrounding space to manipulate them.

Do not let users drag every polygon vertex independently: that would allow
inconsistent local deformations. Later, explicit correspondences on recognizable
features such as window corners could provide another alignment method.

Reject singular or nearly singular configurations and mappings whose projective
horizon crosses the face. Show alignment errors without damaging saved work.

A single homography applies to one plane. Recessed walls, projecting towers,
sloping roofs, and curved surfaces cannot generally share it. One source photo
may be reused for multiple faces, each with its own mapping. Lens distortion,
occluding trees, balconies, and shadows are not automatically corrected by this
operation. Automatic alignment is a later enhancement; manual alignment is the
initial requirement.

## Geometry and editable faces

The current streamed building geometry is already triangulated. Retain those
triangles for rendering. Recover editable faces by grouping connected triangles
belonging to the same building that are approximately coplanar, using explicit
position and normal tolerances. Do not merge disconnected surfaces merely
because they share a plane.

Each editable face needs:

- A stable identifier within a particular building geometry revision.
- Membership of its source triangles.
- A local planar coordinate system expressed in physical units.
- Boundary loops, including concavities and holes where present.
- A transform from its local coordinates into its atlas region.

Non-convex outlines do not require a separate image-alignment method. Transform
and clip against their boundaries or retained triangles. There is no need to
retriangulate the polygon for every edit. Detect faces that exceed the planarity
tolerance and split them or leave them unsupported in the first version.

UV seams are allowed: the same geometric position can have different UVs on
different faces. Duplicate render vertices where necessary to represent separate
UVs. Within a planar face, derive UVs consistently from its local coordinates.

## Texture atlas

Generate the complete building's UV layout when its first face is edited, then
freeze that layout for the geometry and layout revision. Later face uploads
should not rearrange islands or invalidate existing textures.

Start with one 1024 x 1024 opaque JPEG atlas per edited building. Treat this as a
default, with the design allowing larger atlases for complex buildings later.
Allocate island space approximately in proportion to physical surface area so
walls and roofs have comparable texel density.

Version 3 layouts remove duplicate triangles at millimetre precision and rebuild
face boundaries before packing. A BVH visibility sampler considers viewpoints
around the isolated building at street, middle, and roof heights. Exposed walls
receive the highest texel density; roofs and partially exposed undersides receive
less; inaccessible floor and internal cap surfaces retain small editable islands.
Classification is approximate and does not consider occlusion by neighboring
buildings. No geometry is removed on visibility grounds.

xatlas receives the existing planar UV charts rather than re-unwrapping the
building. Its shape masks permit bounding boxes to overlap while the actual
polygons and three-pixel gutters stay separate. A fast initial candidate is
followed by brute-force placement trials at different densities and axis-alignment
settings, with a 12-second optimization budget and a 45-second worker timeout.
The highest-density valid candidate is retained; global optimality is not claimed.
Validation checks bounds, shape overlap, gutter clearance, and excessive stretch.
The baking and rendering paths share each face's affine atlas transform, keeping
photo alignment independent of packing rotation.

The server persists a prepared layout before any photo is saved. Repeated requests
and restarts reuse that exact layout. Concurrent requests for one building share
one job, with at most two building jobs running in the server process. Existing
saved layouts only change through **Optimize texture layout**, producing a new
draft with retained source images and remapped face alignments. Physical geometry
is checked independently of duplicate triangle count, and older revisions remain
available. Optimized layouts are frozen against accidental changes on face saves.

`npm run measure:house-atlas` creates a reproducible before/after Ritterhaus report
under `.local/house-atlas-benchmark/`, including polygon coverage, facade pixel
dimensions, and elapsed time. The older shelf packer remains available for this
baseline comparison and legacy layout handling.

Fill untouched islands with the existing roof/wall appearance or an equivalent
defined fallback. Baking an image must affect only the selected face's region
and its padding.

The atlas is a generated delivery asset, not the sole editable master. Retain
original uploads and alignment records, and rebuild from those sources to avoid
quality loss from repeated JPEG recompression. If atlas dimensions or packing
change later, create a new layout revision and rebake.

JPEG saves download and server storage space, but does not determine GPU memory
usage. A 1024 x 1024 texture decoded to RGBA8 with a full mip chain uses about
5.3 MiB. Limit resident custom textures alongside the existing detail budgets;
consider GPU-compressed delivery only after measuring the initial implementation.

## Identity and server storage

Keep a permanent application building ID separate from its source locator.
Inspect the actual streamed metadata for upstream identifiers before selecting
the matching strategy. Do not assume that EGID is available everywhere, maps
one-to-one to a streamed feature, or identifies individual faces.

For an exact source instance, retain the dataset publication, tile URI, composite
part, and feature index. The current decoder uses tile-local feature indices;
these alone are not permanent building IDs. Pin edits to a source geometry
revision and geometry fingerprint. Match future upstream revisions explicitly;
do not silently reuse UVs on changed geometry.

Suggested logical records:

| Record | Contents |
| --- | --- |
| Building | Application ID, optional upstream IDs, location, source locator, geometry revision and fingerprint |
| UV layout | Layout revision, face IDs, triangle membership, local frames, atlas placement and dimensions |
| Source image | Original file, dimensions, uploader, provenance and attribution where supplied |
| Face edit | Face ID, source image reference, alignment correspondences or homography, author and edit revision |
| Published texture | Atlas asset, building and layout revisions, publication revision and timestamp |

Store large images and generated assets in server-managed file or object storage,
with structured records in a database or equivalent index. The precise backend
is an implementation choice to settle after the proof of concept.

Publish the atlas and its matching UV/layout metadata as a consistent revision.
Use revisioned asset URLs for caching. Failed saves must leave the previous
published revision usable. Record authorship and revisions from the start, even
while there is only one editor, to support later collaboration and rollback.

## Integration with the existing viewer

Relevant modules today:

- `public/near-detail-worker.js`: revisioned source discovery, model fetching,
  and photo-color preparation.
- `public/near-detail-models.js`: building triangle decoding and feature grouping
  currently used for roof sampling.
- `public/near-detail.js`: detail primitives, shaders, appearance, and lifecycle.
- `public/renderers/cesium.js`: enabling and disabling the detail layer.
- `server.mjs`: existing server entry point; persistence and upload behavior
  would need to be designed and added.

The present decoder samples roofs rather than exposing every editable surface;
it needs an explicit all-surface extraction path. The existing custom shader
produces colors and lighting rather than sampling a building atlas. Both geometry
preparation and rendering therefore need changes.

Source tiles contain batches of buildings. Prove how a selected building can
receive its UVs and atlas without duplicating its visible source geometry or
creating excessive draw calls. A separate renderable for an edited building is
one candidate, provided its original representation can be suppressed reliably.
Do not assume that adding a JPEG alone is sufficient.

Preserve altitude gating, bounded loading, asynchronous preparation, and cleanup
when detail is disabled. Fetch custom assets only for relevant nearby buildings.
If custom assets fail to load, retain the existing building appearance. The
Original Flytastic renderer is outside this sub-project's scope.

## Suggested milestones

### 1. Prove building identity and face extraction

Inspect representative source tiles and their metadata. Extract all surfaces
for a simple house and a complex building. Recover planar faces and demonstrate
picking from a rendered triangle to its building and editable face.

Exit criteria: repeatable source identification, documented identity limitations,
visible face boundaries, and correct handling of a non-convex planar example.
If the Grossmuenster geometry is available and suitable, use it as a complex case;
otherwise use a representative source building and a controlled geometry fixture.

### 2. Prove UV generation and textured rendering

Create a deterministic atlas layout for one building and render a diagnostic
checkerboard or labeled texture. Resolve how edited buildings coexist with the
batched source renderer before building the full editor.

Exit criteria: correct UV seams and orientation, no overlapping islands, padding,
no duplicate building surfaces, and acceptable rendering cost for a small group
of edited buildings.

### 3. Build the manual perspective editor

Implement image upload into a local editing session, four perspective handles,
the complete face outline, image navigation, and a building view updated on Save. Bake
several photos into the same in-memory atlas. No server persistence is required
for this milestone.

Exit criteria: a gabled wall and a non-convex planar face align correctly;
invalid handle arrangements are rejected; editing one face preserves others.

### 4. Add durable saves and viewer delivery

Persist building identity, UV layouts, originals, alignments, and generated
atlases. Add owner-only editing, revisioned publication, reload, and correction
of previously saved faces. Ensure concurrent or stale saves cannot silently
overwrite newer work, including edits from two tabs.

Exit criteria: a building survives a complete server/browser restart with the
same appearance; a saved edit can be reopened; a failed save preserves the last
published version; untextured buildings and asset failures use the fallback.

### 5. Validate the owner-only workflow at realistic scale

Texture a varied sample of houses and complex buildings. Measure atlas occupancy,
visual quality, source-image storage, download volume, GPU memory, draw calls,
and flight responsiveness. Check detail toggles, altitude transitions, eviction,
and repeated editing. Exercise geometry revision mismatch detection.

Exit criteria: a usable owner-only release with documented limits and measured
budgets. Decide from evidence whether larger atlases, better packing, or different
delivery formats are needed.

### 6. Open contributions to the community

Extend the owner workflow with contributor accounts, edit attribution, image
permission/provenance fields, drafts, review and publication roles, revision
history, rollback, and clear conflict handling. Define retention and upload
limits before opening contribution broadly.

Exit criteria: contributors can submit edits without overwriting each other's
work, and the owner can review, publish, and revert contributions.

## Open decisions

- Which upstream identifiers are actually present in the pinned building tiles?
- What planarity and connectivity tolerances recover useful faces reliably?
- Can source building rendering be selectively replaced within current budgets?
- What is the minimum useful detail at 1024 x 1024 for a complex building?
- Should later tools support partial-face painting or several photos per face?
- Which backend best fits the deployment and expected original-image storage?
- How should existing edits migrate when swisstopo changes building geometry?

Automatic photo alignment, photographic occlusion removal, and
automatic migration across geometry changes are future enhancements. The first
release should establish accurate manual alignment and reliable saved assets.
