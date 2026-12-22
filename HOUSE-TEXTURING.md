> Archived workflow: photo uploads, surface painting and UV editing are disabled. See [the house appearance controls](README.md#customize-a-house) for the current workflow. Existing files remain stored offline. The application no longer serves or loads them.

# Community house texturing

## Goal and current scope

The long-term goal is photographic coverage of all Switzerland. Users select a
swisstopo building, align photographs to its planar faces, and contribute to a
shared texture. Contribution requires no account or registration. The hosting
owner reviews and finalizes the shared draft.

Nationwide coverage is the capacity target. Texture assets are still created on
demand when a house is edited; the application does not allocate atlases for
every untouched building in advance.

The local implementation covers selection, complete-building extraction, UV
packing, perspective editing, 4K saves, public draft display, owner review/discard, and
replacement rendering. The permanent Workers/R2 deployment supports the same
workflow with browser preparation and persistent cloud storage. Nationwide
spatial indexing, image resolution streaming, and broad mobile performance
testing are follow-up work.

## Two texture slots and approval

Each house retains exactly two logical texture slots:

| Slot | Purpose |
| --- | --- |
| Draft | Shared working texture, updated by every successful save and displayed publicly. |
| Rendered / approved | Last owner-approved texture, retained as a fallback. Before first approval it follows the draft provisionally. |

Every contribution is visible immediately, including changes to an already
approved house. The public landscape loads the draft slot. Approval does not
control visibility; it establishes a trusted fallback.

1. The first save creates both slots, marked provisional.
2. Until first approval, saves update both slots.
3. Owner approval copies the reviewed draft to the approved slot and sets
   `finalized` to true.
4. Later saves change only the publicly visible draft; the approved slot remains.
5. Discarding changes to an approved house restores the approved texture as the
   shared draft. Discarding a never-approved house removes its custom texture,
   restoring the source building appearance.

The owner review queue lists never-approved houses and houses whose draft differs
from the approved revision. **Entwurf** and **Freigegeben** let the owner inspect
both retained textures in the landscape. **Freigeben** and **Änderungen verwerfen**
require the exact reviewed revision and concurrency token. Intervening edits
produce a conflict. Discard advances the concurrency token, including a compact
revision tombstone for removed houses, so old editors cannot resurrect rejected
changes. No third texture or rollback history is retained.

## Contribution experience

The main viewer uses compact floating controls: search and location at top left,
**Ansicht** below, altitude above sea level and speed at top right, and flight
controls at bottom right. Ansicht contains version, scenery, labels, winter,
flight settings, and the owner's **Texturen prüfen** link. Nearby detail is enabled
by default for Swisstopo and can be disabled. Address matching is deferred.

1. Tap a visible house to highlight it and open its building card. Choose
   **Texturieren**. Flight pauses and the editor opens in the same tab; closing
   returns to the previous landscape position and display settings.
2. One landscape view orbits the textured house. Tap a roof or wall to select
   it; clicking a selected face deselects it. Shift-click toggles without clearing
   other selections. Shift-drag selects faces if its first face was unselected,
   or deselects them if it was selected. The operation stays fixed throughout the
   stroke, including when revisiting a face, and does not move the camera or
   reset alignment. The circular brush has a 20 CSS-pixel radius and sweeps the
   area between pointer events. Projected triangle intersection catches subpixel
   borders; reciprocal-depth checks exclude surfaces hidden by the building.
   A ring appears while Shift is held over the house, or during a stroke.
   **Select all** selects only faces with normal dot
   viewing direction below -0.15. **Deselect all** clears selection. Orange
   highlights mark selected faces in both panels. Both panels show visible roof
   ridges, eaves, and wall corners for alignment.
3. Landscape and photo occupy the left and right panes in landscape orientation,
   or top and bottom in portrait. Drag their divider to resize.
4. **Kamera** requests a new photo using the outward-facing camera;
   **Datei** chooses an existing JPEG, PNG, or WebP. Files above 30 MiB are rejected;
   large photos are reduced in the browser to a maximum 4096-pixel edge. Native
   HEIC conversion is not implemented. Loading another photo retains Set work.
5. Four handles surround the projected bounds of the selected faces, including
   their combined bounds for a multi-face selection. An empty selection has no
   handles. Changing the selection updates this boundary without resizing the
   mesh or changing the shared transform. Selecting faces does not move the 3D
   camera. The unadjusted outline has the
   same CSS-pixel width and height as the left mesh, centered in the photo panel.
   Camera zoom and pane resizing retain this match without panel-fit scaling.
   Drag the photo to
   pan and pinch or scroll to zoom beneath the fixed handles. Individual handles
   adjust perspective. Orbiting updates the house projection and frame aspect
   without resetting perspective adjustments or the photo view. Choosing a different face starts with a fresh
   transform, centered photo, and initial zoom, retaining the loaded photo and
   every already Set face. Shift-click and selection buttons preserve alignment.
   Hidden edges and triangulation diagonals are omitted.
6. **Set** bakes only the selected camera-facing faces into a local 4K working
   atlas, keeps the editor open, and updates the house in place. A 2048-square
   building depth buffer protects hidden portions, including on partially visible
   faces. Faces must have normal dot viewing direction below -0.15. Other faces
   and out-of-photo regions retain their pixels. Repeated Set replaces that face
   without affecting other Set work. Between Sets the atlas remains a canvas,
   avoiding repeated JPEG encoding of staged pixels. No Set operation uploads
   a photo or texture. **Speichern** encodes the final JPEG at quality 0.92,
   uploads only the explicitly Set face IDs and atlas with the opening concurrency
   token, and exits. Unset alignment changes are not committed. A save conflict
   or network failure leaves the editor and its local working atlas available.
7. **Verwerfen** restores the cached opening texture locally and exits without
   a write. It discards all local Set work for this editing session, and cannot
   roll back another contributor's intervening save. Escape also discards.
8. Original photographs and working handles are not persisted. Reopening loads
   the saved draft geometry and texture. Other public landscape sessions load the
   newest draft when their detail session loads; there is no cross-visitor push.

Owner controls are separate from the contribution interface.
`/house-editor.html?review=1` opens owner sign-in and the queue. Selecting an entry
opens that house for comparison and moderation; authenticated owners can tap the
selected-face badge to reopen the review controls after viewing a texture.

## Geometry, UV layout, and identity

The source is a pinned swisstopo publication, tile URL, transform, composite part,
and feature selection. UUIDs normalize brace and `ID_` variants. Roof and wall
features sharing the same UUID within a source tile are one building. Components
across separate source tiles are not assembled in this version.

The Ritterhaus in Uerikon uses roof feature 1 and wall feature 8 in publication
20260520, tile 11/1263/1462. Both selections open the same complete building and
texture. Its 528 source triangles include 264 duplicates.

The preparation worker removes duplicate triangles, recovers connected planar
faces for selection, and welds coincident source positions into an indexed mesh.
Version 4 uses xatlas to unwrap connected surfaces, including curved roofs,
independently of those editable faces. Adjacent faces can share UV vertices;
chart cuts duplicate UV vertices where needed, even within an editable face.
Exposed walls receive higher density than roofs and hidden surfaces. Overlapping
source triangles are separated into charts instead of shrinking the entire atlas
until overlaps fall below the validation grid. Unsaved caches from the earlier
version-4 algorithm regenerate; saved texture layouts remain frozen.
The old 800-planar-face packing limit does not apply to these layouts; the
50,000-source-triangle limit remains. xatlas packs the charts with rotations and
bounded heuristic trials, with brute-force placement disabled. Packing uses a
1024² working grid; the frozen layout is scaled to 4096², including its padding.
The search stops after its fixed trial count, with twelve seconds as a safety
ceiling rather than a target runtime. Existing cached/saved layouts remain frozen.
A 45-second preparation timeout bounds the work. At most two houses prepare at once;
concurrent preparation of the same house is deduplicated.

Wall/photo coordinates follow geographic up. Roofs use uphill or north as an
orientation reference. The face's physical editing frame is independent of the
island's atlas rotation. Existing triangles render non-convex surfaces and holes;
the application does not retriangulate a face for each handle adjustment.
Texture baking rasterizes each UV triangle and interpolates its actual source
position for photo projection and visibility. Padding grows only into empty
atlas space, preserving neighbouring editable faces in the same chart.

Layouts are frozen across edits and restarts. Resolution changes scale pixel
coordinates while retaining normalized UVs. Explicit **Optimize texture layout**
transfers saved texture pixels between the old and new physical face frames;
source photographs are not needed. This transfer resamples existing detail and
does not recover detail already lost at a lower resolution.

Building IDs and layouts are tied to the pinned source release. Matching an
updated swisstopo release or changed geometry is an explicit future migration;
there is no automatic cross-release identity or UV migration today.

## Persistent data and retention

Large persisted assets are only JPEG texture atlases. Each new save is 4096 × 4096,
currently encoded at JPEG quality 0.92. The draft and rendered slots use
content-addressed asset URLs and share a file when their contents match. Replaced
drafts and rendered files are removed after committing their replacements.

Small metadata records contain:

- Building identity and its pinned source locator.
- Frozen UV vertices, triangle UV indices and chart IDs for version 4; affine UV
  transforms for older layouts; planar projection frames, face membership, and
  compact source-triangle identifiers. UV indices share vertices within charts.
- Slot revision numbers, approval state, dates, and supplied photo attribution.

Building vertices, copied source tiles, original photographs, and photograph
alignment handles are not persisted. Source vertices are re-extracted from
swisstopo and matched to the compact layout when an editor or custom model loads.
Unmatched source geometry fails rather than silently applying the wrong texture.

A save draws the existing JPEG into a canvas and replaces selected surface pixels.
Unchanged regions pass through JPEG encoding again; without originals, repeated
saves cannot be rebuilt from lossless photo sources. This is the accepted storage
tradeoff for this version.

Startup migration converts old full geometry records to compact UV metadata,
preserves the current draft and published texture (or uses the draft
provisionally), and removes old originals, account records, and extra versions.
Existing 1K JPEGs remain viewable with the same normalized mapping and become 4K
on the next save; upscaling alone does not add photographic detail.

## Nationwide capacity and rendering budgets

Use approximately 3.4 million building objects as an initial capacity-planning
baseline. This figure comes from swisstopo's April 2025 presentation describing
swissBUILDINGS3D 2.0; it is not an exact count of unique buildings in the current
3D tiles after our roof/wall grouping. That count remains to be measured.
[Swisstopo presentation, page 15](https://www.swisstopo.admin.ch/dam/de/sd-web/soHQCQXhr5Kb/Kolloquium_swissBUILDINGS3D_20250425.pdf)

The following are illustrative JPEG size assumptions, not measurements of a
representative set of fully textured houses. 4K is the selected save resolution;
the smaller rows provide context for the earlier resolution discussion. Figures
use decimal MB/TB and assume complete national coverage.

| Atlas resolution | Assumed JPEG per slot | One unique texture per house | Two distinct slots per house | R2 storage/month for two slots |
| --- | ---: | ---: | ---: | ---: |
| 1024 × 1024 | 0.2 MB | 0.68 TB | 1.36 TB | ~$20 |
| 2048 × 2048 | 0.8 MB | 2.72 TB | 5.44 TB | ~$82 |
| 4096 × 4096 | 3 MB | 10.2 TB | 20.4 TB | ~$306 |

At the illustrative 4K average, identical draft/rendered slots across all houses
would use approximately 10.2 TB, or $153/month in storage. Two distinct slots
everywhere would double that. Actual usage depends on JPEG detail/compression and
how many houses have a distinct pending draft. Measure complete example houses
before treating these estimates as a deployment budget.

The estimates use R2 Standard pricing of $0.015/GB-month, checked on
29 November 2026. Internet egress is free under the documented R2 pricing; reads
and writes are metered separately. The estimates exclude request charges,
computation, metadata/index storage, backups, tax, and any future additional
delivery resolutions. They also ignore the small free storage allowance.
[Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)

Original photographs were deliberately excluded: an illustrative four 4 MB
photographs per house would add about 54.4 TB nationwide. Source photos and an
unbounded revision history are outside the agreed retention policy.

JPEG file size does not determine GPU memory. A 4096² RGBA8 texture with a full
mipmap chain occupies about 85.3 MiB; sixteen resident textures alone can require
about 1.33 GiB. The direction for future delivery is smaller textures at a
distance and 4K close up, using the same normalized UVs, with GPU compression
such as KTX2 evaluated as part of performance work. Resolution streaming and
GPU-compressed delivery are not implemented, and no extra resolution files are
currently persisted. Their storage/retention implications need to be settled
before adding them.

## Local hosting owner access

There are no contributor accounts or special usernames. Only an owner session can
finalize a draft or list all pending reviews. The owner key is configured through
`FLYTASTIC_OWNER_KEY` in the server/hosting environment. Local runs generate an
`owner-key` file in the texture storage directory if that setting is absent.
The key is entered under **Owner controls** and exchanged for an HttpOnly session
cookie. Sessions expire after a day and do not survive a server restart. The key
and storage directory are not served as public static assets.

Storage defaults to `.local/house-textures/`; `FLYTASTIC_TEXTURES` overrides it.
The server remains bound to loopback. This owner-key flow is the current local
implementation; the deployment decision below uses Cloudflare Access for owner
sign-in instead.

## Agreed Cloudflare deployment approach

Use the same Cloudflare platform/account as the Jellyfish application in
`D:/GIT/jellyfish`, with the additional backend and storage services needed for
contributions. Jellyfish currently deploys static assets through Workers;
Flytastic's uploads and finalizations require a Worker API and persistent storage.
The existing disk backend and Node preparation workers require adaptation or
offloading; a static-only deployment does not provide this workflow.

| Component | Deployment decision |
| --- | --- |
| Public app and editor | Cloudflare Workers/static assets; no contributor registration or login screen. |
| Guest identity | Automatically create a server-controlled guest session cookie. |
| Save API | A Worker validates uploads and applies guest-session/IP limits and bot protection as needed. |
| Persistent assets | R2 stores draft/rendered texture objects and essential UV/layout objects. |
| Building lookup | An appropriate database/geographic index locates nearby textured buildings. |
| Owner review and finalization | Cloudflare Access restricted to the hosting owner's email. |

Contributors should open a house, load a photo, and save immediately. Guest
sessions are created silently and do not grant ownership of a house or create
separate private drafts: every contributor edits the same shared draft. These
sessions identify a browser session, not a verified person, and may be reset when
browser data is cleared. They support request limits without requiring accounts;
they do not prevent abuse on their own.

Funstats (`D:/GIT/funstats`) uses Firebase anonymous authentication in the
background to satisfy its Firestore write rules. Flytastic will use its own
guest session/backend flow on Cloudflare. Firebase anonymous authentication and
a Firebase dependency are not part of this deployment decision.

Apply limits to contribution and expensive preparation requests. Where Turnstile
is used, the backend must validate its token before accepting the protected
operation; a client-side widget alone is insufficient. The exact limits and
challenge policy remain deployment configuration decisions.
[Turnstile server-side validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)

Only the hosting owner signs in for moderation. Configure Cloudflare Access to
allow the owner's email and protect both the review interface and finalization
API. The backend must validate owner authorization; hiding an owner button is
not authorization. Owning the hosting account does not automatically identify a
visitor to the app, so this Access policy must be configured explicitly.
[Cloudflare Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/)

Deployment preserves the existing two-slot rules: guest saves update the draft,
all public views load the latest draft; unapproved houses also update their
provisional rendered slot, and approved fallback textures change only after
owner approval. Owner discard restores that fallback or removes unapproved
custom textures. There is no special `root`
account and no contributor account-creation step.

Deployment status (1 December 2026): the app is deployed at
`https://flytastic.matthi3010.workers.dev` in the Jellyfish Cloudflare account.
The Worker API uses R2 for baked atlases and SQLite-backed Durable Object storage
for texture records and frozen layouts. It retains the two-slot approval and
discard semantics and adds signed guest sessions plus session/IP request limits.
Preparation runs in a browser worker using the same xatlas optimizer. The three
existing saved houses were migrated together with their approval fallback.
The first deployment retains owner-key sign-in because Cloudflare Access is not
enabled in the account. Access email sign-in, Turnstile, and a partitioned
nationwide geographic index remain follow-up work. Local Node hosting remains
available with its existing disk storage and Node preparation workers. See
README.md for deployment, provisioning, and verification commands.

## Milestones

1. **Building selection and geometry:** select complete revisioned buildings and
   recover editable planes. Implemented, including roof/wall UUID grouping.
2. **UV generation and rendering:** freeze a compact polygon layout and render a
   replacement building. Implemented with xatlas and source geometry reloading.
3. **Perspective editor:** face outlines, image navigation, drag/drop, four-point
   mapping, local single-face Set operations, and explicit save/cancel. Implemented.
4. **Durable texture workflow:** 4K texture-only saves, provisional rendering,
   public drafts, protected approval fallback, revision-checked discard, two slots, and restart persistence. Implemented locally.
5. **Validation and performance:** unit and Chrome pipeline tests exercise these
   paths. Broader building/mobile surveys, texture streaming, and GPU compression
   remain to be measured and developed.
6. **Community deployment:** Worker API/R2 storage, durable metadata, automatic
   guest sessions, request limits, and browser preparation are deployed. Owner
   review retains key-based sign-in for the first deployment. Add owner-email
   Access, bot challenges where appropriate, and geographic indexing at national
   scale; measure costs and performance before broad rollout.

Run `npm run test:house-textures` for the offline demo pipeline. The browser pipeline checks phone layouts, perspective saves, owner comparison,
and stale discard conflicts using an offline demo house. Test stores are isolated
from user edits. Real-device camera capture and broad live-building/mobile GPU
surveys remain manual validation work.


`node scripts/check-mobile-houses.mjs` additionally checks a live swisstopo house:
tap selection, the building card and outline, one landscape editor with nearby
houses, portrait layout, and the exact return camera. It uses a separate texture
store and requires live swisstopo access. Viewer regression checks default to Edge;
set `FLYTASTIC_TEST_BROWSER=chrome` to run them with installed Chrome instead.


## Temporary phone preview

A protected Cloudflare Quick Tunnel can expose the local server over HTTPS while
keeping the app and texture files on this PC. Install the official portable
`cloudflared-windows-amd64.exe` as `.local/tools/cloudflared.exe`, then run:

```powershell
./scripts/start-phone-preview.ps1 -AllowedEmail your-email@example.com
```

The launcher requires a free port (3000 by default), starts hidden tunnel/server
processes, and prints the temporary URL. Cloudflare restricts access to the
specified email through a one-time PIN. The launcher sets
`FLYTASTIC_PUBLIC_ORIGIN` to that exact HTTPS origin so photo saves and owner
sessions work through the tunnel; forwarded proxy headers are not trusted as an
origin allowlist. Local HTTP access remains available.

The PC must stay awake with its network connected. Logs and process information
are saved under `.local/`. Close the temporary preview with:

```powershell
./scripts/stop-phone-preview.ps1
```

This uses the existing local texture storage and is separate from the permanent
Workers/R2 deployment. The URL changes whenever a new tunnel starts.
