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
packing, perspective editing, 4K saves, provisional display, owner review, and
replacement rendering. It remains a local prototype; nationwide spatial indexing,
Cloudflare Workers/R2 deployment, image resolution streaming, and broad mobile
performance testing are follow-up work.

## Two texture slots and approval

Each house has exactly two logical texture slots:

| Slot | Purpose |
| --- | --- |
| Draft | The shared working texture, updated by every successful face save. |
| Rendered | The texture loaded by Flytastic; provisional until the first owner approval. |

An independent `finalized` flag distinguishes having pixels to display from having
an approved texture.

1. The first save creates a draft and copies it to the rendered slot. The house
   is provisional and awaits owner review.
2. While `finalized` is false, every save updates both slots. Contributions appear
   immediately, but this never counts as approval.
3. **Finalize draft** copies the reviewed draft to the rendered slot and sets
   `finalized` to true.
4. Later saves update only the draft. The finalized rendered texture is protected.
5. A later owner approval overwrites the rendered slot with the latest draft.

Pending review means either no approval exists or the draft revision differs from
the rendered revision. The owner sees a review queue, draft/provisional badges,
and separate views of the two retained slots. Approval requires the exact draft
revision the owner reviewed; an intervening contribution produces a conflict and
requires reloading. No third texture or rollback history is retained.

## Contribution experience

1. Enable nearby houses in Flytastic, select **Texture a house…**, and click a
   visible building. The editor opens on that viewing side and selects the face.
2. The left column shows an isolated house and the same house in its surroundings.
   Linked cameras, a resizable divider, bearing indicators, independent camera
   mode, and **Match views** preserve orientation around symmetric buildings.
3. The selected face has a bold yellow outline with a dark border. Hidden edges
   are dashed in the isolated view. Legacy duplicate geometry receives recovered
   display boundaries without changing its saved UV layout.
4. Choose or drop a JPEG, PNG, or WebP photograph. Four handles define a planar
   projective transformation, as in a phone document scanner. The full face
   outline, including concavities and holes, follows the transformation.
5. Pan/zoom the image, adjust handles numerically or by dragging, and switch faces
   freely. The photo stays loaded and working alignment is remembered per face
   for that photo. There are no unsaved-change confirmation dialogs.
6. **Save draft** bakes only the current face into the existing atlas. Other
   staged alignments are not saved. The house views update only after a successful
   save; earlier textured faces remain in the base atlas.
7. Reopening the editor loads the saved draft texture and source geometry, but
   no photograph or alignment. To change a face, load a photograph again.

The **← Flytastic** link restores the lower landscape view's current camera,
including when the isolated view has been moved independently.

## Geometry, UV layout, and identity

The source is a pinned swisstopo publication, tile URL, transform, composite part,
and feature selection. UUIDs normalize brace and `ID_` variants. Roof and wall
features sharing the same UUID within a source tile are one building. Components
across separate source tiles are not assembled in this version.

The Ritterhaus in Uerikon uses roof feature 1 and wall feature 8 in publication
20260520, tile 11/1263/1462. Both selections open the same complete building and
texture. Its 528 source triangles include 264 duplicates.

The preparation worker removes duplicate triangles, recovers connected planar
faces, estimates exterior visibility, and gives exposed walls more texture density
than hidden undersides. xatlas packs the polygon shapes with rotations and
bounded optimization trials. Packing uses a 1024² working grid; the frozen layout
is scaled to 4096², including its padding. A twelve-second packing budget and
45-second preparation timeout bound the work. At most two houses prepare at once;
concurrent preparation of the same house is deduplicated.

Wall/photo coordinates follow geographic up. Roofs use uphill or north as an
orientation reference. The face's physical editing frame is independent of the
island's atlas rotation. Existing triangles render non-convex surfaces and holes;
the application does not retriangulate a face for each handle adjustment.
Vertices on different faces can share a 3D position while having separate UVs
at texture seams.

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
- Frozen UV transforms, planar projection frames, face membership, and compact
  source-triangle identifiers.
- Slot revision numbers, approval state, dates, and supplied photo attribution.

Building vertices, copied source tiles, original photographs, and photograph
alignment handles are not persisted. Source vertices are re-extracted from
swisstopo and matched to the compact layout when an editor or custom model loads.
Unmatched source geometry fails rather than silently applying the wrong texture.

A save draws the existing JPEG into a canvas and replaces the selected island.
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
unapproved houses also update their provisional rendered slot, and finalized
rendered textures change only after owner approval. There is no special `root`
account and no contributor account-creation step.

Status: the local app currently accepts contributor saves without a guest
identity and authenticates owner actions with the owner key. Guest sessions,
per-visitor rate limits, Turnstile, Cloudflare Access, the Worker API/storage port,
and the nationwide geographic index are agreed deployment work, not implemented
features. R2 storage can grow with coverage; its capacity is separate from the
Workers/static-asset deployment.

## Milestones

1. **Building selection and geometry:** select complete revisioned buildings and
   recover editable planes. Implemented, including roof/wall UUID grouping.
2. **UV generation and rendering:** freeze a compact polygon layout and render a
   replacement building. Implemented with xatlas and source geometry reloading.
3. **Perspective editor:** face outlines, image navigation, drag/drop, four-point
   mapping, and save-only texture updates. Implemented.
4. **Durable texture workflow:** 4K texture-only saves, provisional rendering,
   protected finalization, two slots, and restart persistence. Implemented locally.
5. **Validation and performance:** unit and Chrome pipeline tests exercise these
   paths. Broader building/mobile surveys, texture streaming, and GPU compression
   remain to be measured and developed.
6. **Community deployment:** account-free contribution and hosting-owner review
   are implemented locally. Next implement the agreed automatic guest sessions,
   Worker API/R2 storage, owner-email Access policy, and contribution limits/bot
   checks. Port or offload preparation jobs, add geographic indexing at national
   scale, and measure real storage and delivery costs before broad rollout.

Run `npm run test:house-textures` for the offline demo pipeline. Set `LIVE_HOUSES=1`
to add live source extraction, return-camera checks, complete Ritterhaus grouping,
and landscape replacement rendering. Test stores are isolated from user edits.
