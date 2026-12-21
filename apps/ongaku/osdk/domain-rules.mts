// Validation rules for every Ongaku action. Declared parameter types, required flags and allowed
// values are enforced from ontology.json by ontology-runtime.mts; these rules add the checks that
// need the current state (fail-closed, one RuleError code per reason).
import { assertConsent } from "./consent.mts";
import { assertNoContactData, fail, ms, type DomainRule, type Row, type StoreView } from "./ontology-runtime.mts";

export const MAX_DISCS = 99;
export const MAX_TRACKS_PER_DISC = 999;
export const MIN_COUNTED_PLAY_MS = 30_000;
export const MAX_PLAYLIST_LENGTH = 5000;

/** Library order: disc, then track. */
export const sequenceKey = (disc: number, trackNo: number) => 1000 * disc + trackNo;

/** A capability is held while an active grant for it exists (any active grant of the owner). */
export function hasCapability(v: StoreView, owner: unknown, capability: "library-read" | "audio-output"): boolean {
  return v.list("LibraryGrant").some((g) => g.ownerHandle === owner && g.capability === capability && g.state === "active");
}
const anyLibraryRead = (v: StoreView) => v.list("LibraryGrant").some((g) => g.capability === "library-read" && g.state === "active");
const needLibraryRead = (v: StoreView) => {
  if (!anyLibraryRead(v)) fail("LIBRARY_READ_NOT_GRANTED");
};
const get = (v: StoreView, type: string, id: unknown, code: string): Row => v.get(type, String(id)) ?? fail(code);
const playable = (v: StoreView, trackId: unknown) => {
  const t = get(v, "Track", trackId, "TRACK_NOT_FOUND");
  if (t.playbackState !== "playable") fail("TRACK_PLAYBACK_DENIED");
  return t;
};
const discTrack = (disc: number, n: number, totalDiscs: number) => {
  if (disc < 1 || disc > Math.min(MAX_DISCS, totalDiscs)) fail("DISC_OUT_OF_RANGE");
  if (n < 1 || n > MAX_TRACKS_PER_DISC) fail("TRACK_NUMBER_OUT_OF_RANGE");
};
const noDuplicatePosition = (v: StoreView, album: unknown, key: number, self?: unknown) => {
  if (v.list("Track").some((t) => t.albumId === album && t.sequenceKey === key && t.trackId !== self)) fail("DUPLICATE_DISC_TRACK");
};
const runningSession = (v: StoreView, id: unknown) => {
  const s = get(v, "PlaybackSession", id, "SESSION_NOT_FOUND");
  if (s.state === "stopped") fail("SESSION_STOPPED");
  return s;
};
const year = (y: unknown) => {
  if (y !== undefined && ((y as number) < 1800 || (y as number) > 2100)) fail("RELEASE_YEAR_OUT_OF_RANGE");
};

// The current generated SDK exposes six governance-shaped Action contracts;
// these rules enforce the declared create contracts without inventing
// undeclared objects or actions.
export const RULES: Record<string, DomainRule> = {
  "register-artist": (p, v) => {
    if (!String(p.name ?? "").trim()) fail("ARTIST_NAME_REQUIRED");
    if (v.list("Artist").some((a) => a.name === p.name)) fail("ARTIST_NAME_TAKEN");
    return { updatedAt: p.createdAt };
  },
  "catalog-album": (p, v) => {
    if (!String(p.title ?? "").trim()) fail("ALBUM_TITLE_REQUIRED");
    if (p.artistId && !v.get("Artist", String(p.artistId))) fail("ARTIST_NOT_FOUND");
    return { totalTracks: p.totalTracks ?? 0, updatedAt: p.createdAt };
  },
  "create-playlist": (p) => {
    if (!String(p.name ?? "").trim()) fail("PLAYLIST_NAME_REQUIRED");
    return { trackCount: p.trackCount ?? 0, updatedAt: p.createdAt };
  },
  "start-playback-session": (p, v) => {
    if (!v.list("LibraryGrant").some((g) => g.capability === "audio-output" && g.isActive === true)) fail("AUDIO_OUTPUT_NOT_GRANTED");
    if (!v.get("Track", String(p.currentTrackId))) fail("TRACK_NOT_FOUND");
    if (v.list("PlaybackSession").some((s) => s.state === "playing")) fail("DEVICE_BUSY");
    return { totalPlayCount: p.totalPlayCount ?? 1, updatedAt: p.startedAt };
  },
  "grant-library-access": (p, v) => {
    if (v.list("LibraryGrant").some((g) => g.grantId === p.grantId)) fail("DUPLICATE_PRIMARY_KEY");
    return { isActive: true, updatedAt: p.createdAt };
  },
  "revoke-library-grant": (p, v) => {
    const target = v.get("LibraryGrant", String(p.grantId));
    if (!target) fail("GRANT_NOT_FOUND");
    if (target!.isActive === false) fail("GRANT_NOT_ACTIVE");
    return { isActive: false, revokedAt: p.revokedAt ?? p.updatedAt ?? p.createdAt };
  },
};

function notBefore(later: unknown, earlier: unknown) {
  if (earlier !== undefined && ms(later) < ms(earlier)) fail("TIME_BEFORE_START");
}
