// Domain guards and Functions (query types) for the Awai Photos user ontology.
import type { ActionApiName } from "./constants.mts";
import { ORIENT_DEGREES } from "./enums.mts";
import { byString, byTimeDesc, qObjects, qStr, qTs, type QueryDefinition } from "./query-types.mts";
import type { ActionGuard, GuardContext, StoredRecord } from "./rules.mts";

const SHA256_HEX = /^[0-9a-f]{64}$/;
const isActive = (r: StoredRecord | undefined) => r?.lifecycleState === "active";

const granteeShape: ActionGuard = (ctx) => {
  const kind = ctx.params.granteeKind;
  const person = ctx.params.granteePersonId;
  if (kind === "person" && (typeof person !== "string" || !person)) return "A share with a person needs granteePersonId";
  if (kind === "link" && person !== undefined) return "A link share has no granteePersonId";
  return undefined;
};

const albumHasPhoto = (ctx: GuardContext, albumId: unknown, photoId: unknown) =>
  ctx.list("AlbumItem").some((i) => i.albumId === albumId && i.photoId === photoId);

export const ACTION_GUARDS: Partial<Record<ActionApiName, ActionGuard>> = {
  "import-photo": (ctx) => (SHA256_HEX.test(String(ctx.params.contentSha256)) ? undefined : "contentSha256 must be 64 lowercase hex characters"),
  "delete-photo": (ctx) => {
    const id = ctx.params.photoId;
    if (ctx.list("AlbumItem").some((i) => i.photoId === id)) return "Remove the photo from its albums first";
    if (ctx.list("FaceTag").some((t) => t.photoId === id)) return "Remove the photo's face tags first";
    if (ctx.list("Share").some((s) => s.photoId === id && s.shareState === "active")) return "Stop sharing the photo first";
    return undefined;
  },
  "set-album-cover": (ctx) =>
    albumHasPhoto(ctx, ctx.params.albumId, ctx.params.coverPhotoId) ? undefined : "The cover photo must be in the album",
  "delete-album": (ctx) => {
    const id = ctx.params.albumId;
    if (ctx.list("AlbumItem").some((i) => i.albumId === id)) return "Album still has photos";
    if (ctx.list("Share").some((s) => s.albumId === id && s.shareState === "active")) return "Stop sharing the album first";
    return undefined;
  },
  "add-photo-to-album": (ctx) =>
    albumHasPhoto(ctx, ctx.params.albumId, ctx.params.photoId) ? "The photo is already in the album" : undefined,
  "link-face-group-to-person": (ctx) =>
    ctx
      .list("FaceGroup")
      .some((g) => g.renrakusakiPersonId === ctx.params.renrakusakiPersonId && g.faceGroupId !== ctx.params.faceGroupId)
      ? "Another person (face group) is already linked to that contact"
      : undefined,
  "tag-face": (ctx) =>
    ctx.list("FaceTag").some((t) => t.faceGroupId === ctx.params.faceGroupId && t.photoId === ctx.params.photoId)
      ? "That person is already tagged in the photo"
      : undefined,
  "share-photo": granteeShape,
  "share-album": granteeShape,
  "apply-edit": (ctx) => {
    const kind = ctx.params.editKind;
    const degrees = ctx.params.rotationDegrees;
    if (kind === "orient" && !ORIENT_DEGREES.includes(degrees as (typeof ORIENT_DEGREES)[number])) {
      return "An orient edit rotates by 90, 180 or 270 degrees";
    }
    if (kind !== "orient" && degrees !== 0) return "Only an orient edit rotates the photo";
    if (kind === "filter" && !ctx.params.filterName) return "A filter edit needs filterName";
    return undefined;
  },
};

const activePhotos = (list: (t: string) => readonly StoredRecord[]) => list("Photo").filter(isActive);
const photosTaggedWith = (ctx: { list: (t: string) => readonly StoredRecord[] }, groupIds: ReadonlySet<unknown>) => {
  const photoIds = new Set(ctx.list("FaceTag").filter((t) => groupIds.has(t.faceGroupId)).map((t) => t.photoId));
  return activePhotos(ctx.list)
    .filter((p) => photoIds.has(p.photoId))
    .sort((a, b) => byTimeDesc("capturedAt")(a, b) || byString("photoId")(a, b));
};

export const QUERIES: readonly QueryDefinition[] = [
  {
    apiName: "photosByDateRange",
    displayName: "Photos by Date Range",
    description: "Active photos captured at or after start and before end, newest first.",
    parameters: {
      start: { dataType: qTs(), required: true, description: "Inclusive start" },
      end: { dataType: qTs(), required: true, description: "Exclusive end" },
    },
    output: qObjects("Photo"),
    run: (ctx, p) => {
      const start = Date.parse(String(p.start));
      const end = Date.parse(String(p.end));
      return activePhotos(ctx.list)
        .filter((photo) => {
          const at = Date.parse(String(photo.capturedAt));
          return at >= start && at < end;
        })
        .sort((a, b) => byTimeDesc("capturedAt")(a, b) || byString("photoId")(a, b));
    },
  },
  {
    apiName: "albumContents",
    displayName: "Album Contents",
    description: "Active photos in an album, in album order.",
    parameters: { albumId: { dataType: qStr(), required: true, description: "Album to open" } },
    output: qObjects("Photo"),
    run: (ctx, p) =>
      ctx
        .list("AlbumItem")
        .filter((i) => i.albumId === p.albumId)
        .sort((a, b) => Number(a.position) - Number(b.position) || byString("albumItemId")(a, b))
        .map((i) => ctx.get("Photo", String(i.photoId)))
        .filter((photo): photo is StoredRecord => isActive(photo)),
  },
  {
    apiName: "photosOfPerson",
    displayName: "Photos of a Person",
    description: "Active photos in which a person (face group) is tagged, newest first.",
    parameters: { faceGroupId: { dataType: qStr(), required: true, description: "Person (face group)" } },
    output: qObjects("Photo"),
    run: (ctx, p) => photosTaggedWith(ctx, new Set([p.faceGroupId])),
  },
  {
    apiName: "photosOfContact",
    displayName: "Photos of a Contact",
    description: "Active photos of the face groups linked to a renrakusaki Person, newest first.",
    parameters: { personId: { dataType: qStr(), required: true, description: "renrakusaki Person primary key" } },
    output: qObjects("Photo"),
    run: (ctx, p) =>
      photosTaggedWith(
        ctx,
        new Set(ctx.list("FaceGroup").filter((g) => g.renrakusakiPersonId === p.personId).map((g) => g.faceGroupId)),
      ),
  },
  {
    apiName: "favoritePhotos",
    displayName: "Favorites",
    description: "Active favorite photos, most recently favorited first.",
    parameters: {},
    output: qObjects("Photo"),
    run: (ctx) =>
      activePhotos(ctx.list)
        .filter((photo) => photo.isFavorite === true)
        .sort((a, b) => byTimeDesc("favoritedAt")(a, b) || byString("photoId")(a, b)),
  },
  {
    apiName: "trashedPhotos",
    displayName: "Trash",
    description: "Photos in the trash, most recently trashed first.",
    parameters: {},
    output: qObjects("Photo"),
    run: (ctx) =>
      ctx
        .list("Photo")
        .filter((photo) => photo.lifecycleState === "trashed")
        .sort((a, b) => byTimeDesc("trashedAt")(a, b) || byString("photoId")(a, b)),
  },
];
