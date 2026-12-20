// Domain guards and Functions (query types) for the Awai Files user ontology.
import type { ActionApiName } from "./constants.mts";
import {
  byNumberDesc,
  byString,
  byTimeDesc,
  compareText,
  qBool,
  qInt,
  qLong,
  qObjects,
  qStr,
  type QueryDefinition,
} from "./query-types.mts";
import type { ActionGuard, GuardContext, StoredRecord } from "./rules.mts";

const isActive = (r: StoredRecord) => r.lifecycleState === "active";

function nameTakenInFolder(ctx: GuardContext, folderId: unknown, name: unknown, selfId: unknown): boolean {
  return ctx
    .list("Entry")
    .some((e) => isActive(e) && e.folderId === folderId && e.entryName === name && e.entryId !== selfId);
}

function folderNameTaken(ctx: GuardContext, volumeId: unknown, parentFolderId: unknown, name: unknown, selfId: unknown): boolean {
  return ctx
    .list("Folder")
    .some(
      (f) =>
        isActive(f) &&
        f.volumeId === volumeId &&
        (f.parentFolderId ?? "") === (parentFolderId ?? "") &&
        f.folderName === name &&
        f.folderId !== selfId,
    );
}

function folderOnVolume(ctx: GuardContext): string | undefined {
  const folder = ctx.get("Folder", String(ctx.merged.folderId));
  if (folder && folder.volumeId !== ctx.merged.volumeId) {
    return `Folder ${String(ctx.merged.folderId)} is not on volume ${String(ctx.merged.volumeId)}`;
  }
  return undefined;
}

const entryPlacement: ActionGuard = (ctx) =>
  folderOnVolume(ctx) ??
  (nameTakenInFolder(ctx, ctx.merged.folderId, ctx.merged.entryName, ctx.merged.entryId)
    ? `An entry named "${String(ctx.merged.entryName)}" already exists in folder ${String(ctx.merged.folderId)}`
    : undefined);

const folderPlacement: ActionGuard = (ctx) => {
  const m = ctx.merged;
  const parent = typeof m.parentFolderId === "string" && m.parentFolderId ? ctx.get("Folder", m.parentFolderId) : undefined;
  if (parent && parent.volumeId !== m.volumeId) return `Parent folder ${String(m.parentFolderId)} is on another volume`;
  if (folderNameTaken(ctx, m.volumeId, m.parentFolderId, m.folderName, m.folderId)) {
    return `A folder named "${String(m.folderName)}" already exists there`;
  }
  return undefined;
};

export const ACTION_GUARDS: Partial<Record<ActionApiName, ActionGuard>> = {
  "deactivate-source-provider": (ctx) =>
    ctx.list("Volume").some((v) => v.providerId === ctx.params.providerId && v.mountState === "mounted")
      ? "Eject the provider's mounted volumes first"
      : undefined,
  "create-folder": folderPlacement,
  "rename-folder": folderPlacement,
  "restore-folder": folderPlacement,
  "delete-folder": (ctx) => {
    const id = ctx.params.folderId;
    if (ctx.list("Entry").some((e) => e.folderId === id)) return "Folder still holds entries";
    if (ctx.list("Folder").some((f) => f.parentFolderId === id)) return "Folder still holds subfolders";
    return undefined;
  },
  "index-entry": entryPlacement,
  "rename-entry": entryPlacement,
  "move-entry": (ctx) =>
    ctx.existing?.folderId === ctx.params.folderId ? "Entry is already in that folder" : entryPlacement(ctx),
  "copy-entry": entryPlacement,
  "restore-entry": entryPlacement,
  "grant-folder-access": (ctx) =>
    Date.parse(String(ctx.params.expiresAt)) <= Date.parse(String(ctx.params.issuedAt))
      ? "expiresAt must be after issuedAt"
      : undefined,
};

const activeEntries = (list: (t: string) => readonly StoredRecord[], includeHidden: boolean) =>
  list("Entry").filter((e) => isActive(e) && (includeHidden || e.isHidden !== true));

export const QUERIES: readonly QueryDefinition[] = [
  {
    apiName: "listFolder",
    displayName: "List Folder",
    description: "Active entries in a folder, sorted by name. Hidden entries are left out unless includeHidden is true.",
    parameters: {
      folderId: { dataType: qStr(), required: true, description: "Folder to list" },
      includeHidden: { dataType: qBool(), required: false, description: "Include hidden entries" },
    },
    output: qObjects("Entry"),
    run: (ctx, p) =>
      activeEntries(ctx.list, p.includeHidden === true)
        .filter((e) => e.folderId === p.folderId)
        .sort(byString("entryName")),
  },
  {
    apiName: "listSubfolders",
    displayName: "List Subfolders",
    description: "Active folders directly inside a folder, sorted by name.",
    parameters: { folderId: { dataType: qStr(), required: true, description: "Parent folder" } },
    output: qObjects("Folder"),
    run: (ctx, p) =>
      ctx
        .list("Folder")
        .filter((f) => isActive(f) && f.parentFolderId === p.folderId)
        .sort(byString("folderName")),
  },
  {
    apiName: "largeFiles",
    displayName: "Large Files",
    description: "Active entries at or above a size, largest first, optionally limited to one volume and a count.",
    parameters: {
      minSizeBytes: { dataType: qLong(), required: true, description: "Smallest size to include, in bytes" },
      volumeId: { dataType: qStr(), required: false, description: "Only this volume" },
      limit: { dataType: qInt(), required: false, description: "Maximum number of entries" },
    },
    output: qObjects("Entry"),
    run: (ctx, p) => {
      const rows = activeEntries(ctx.list, true)
        .filter((e) => Number(e.sizeBytes) >= Number(p.minSizeBytes) && (p.volumeId === undefined || e.volumeId === p.volumeId))
        .sort((a, b) => byNumberDesc("sizeBytes")(a, b) || byString("entryName")(a, b));
      return typeof p.limit === "number" ? rows.slice(0, p.limit) : rows;
    },
  },
  {
    apiName: "duplicateFiles",
    displayName: "Duplicate Files",
    description: "Active entries whose content hash and size match at least one other active entry, grouped by hash.",
    parameters: {},
    output: qObjects("Entry"),
    run: (ctx) => {
      const groups = new Map<string, StoredRecord[]>();
      for (const e of activeEntries(ctx.list, true)) {
        const key = `${String(e.contentSha256)}:${String(e.sizeBytes)}`;
        groups.set(key, [...(groups.get(key) ?? []), e]);
      }
      return [...groups.entries()]
        .filter(([, rows]) => rows.length > 1)
        .sort(([a], [b]) => compareText(a, b))
        .flatMap(([, rows]) => rows.sort((a, b) => byString("entryName")(a, b) || byString("entryId")(a, b)));
    },
  },
  {
    apiName: "trashedEntries",
    displayName: "Trash",
    description: "Entries in the trash, most recently trashed first.",
    parameters: {},
    output: qObjects("Entry"),
    run: (ctx) => ctx.list("Entry").filter((e) => e.lifecycleState === "trashed").sort(byTimeDesc("trashedAt")),
  },
];
