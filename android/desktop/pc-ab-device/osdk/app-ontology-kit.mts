// Shared helper for the ontologies of the apps listed in app-ontologies.mts (AWAI-4687). The other apps in this
// repository have ontologies that do not use it.
//
// The app directories have no node_modules, so <app>/osdk/ontology.mts imports this file by relative path and
// @osdk/maker resolves from here. Object types and state-changing operations go into the compiled ontology.json.
// @osdk/maker compiles functions only with a separate Foundry package that this repository does not have, so reads
// and hand-offs to another screen are typed lists exported beside it. Every operation names the source symbol that
// implements it; app-ontologies.test.mts checks that the symbol is still there.
import { defineCreateObjectAction, defineDeleteObjectAction, defineLink, defineModifyObjectAction, defineObject } from "@osdk/maker";

export type PropertyKind = "string" | "boolean" | "integer" | "long" | "double" | "timestamp";

/** "repo/relative/path.java#symbol", and with `literal` a text the same file must contain (a dispatched operation name). */
export type Source = `${string}#${string}`;

/** Who lets an operation run. */
export type Approval =
  /** The app's own screen; no separate confirmation. */
  | "user-gesture"
  /** A dialog of the app that names this one operation. */
  | "dialog-each-time"
  /** Android's own confirmation or permission screen. */
  | "android-confirmation"
  /** The Kotoba client-runtime broker's consent dialog, for this one operation. */
  | "each-operation"
  /** An approval given earlier that expires and can be withdrawn. */
  | "standing-approval"
  /** Another app, checked by package and signing certificate or by a signature permission. */
  | "signed-caller"
  /** A setting the user can switch off; there is no question before each run. */
  | "setting"
  /** The app runs it without asking. */
  | "none";

export interface Bound {
  name: string;
  description: string;
  source: Source;
  literal?: string;
  approval: Approval;
}
export interface AppAction extends Bound { kind: "create" | "modify" | "delete"; object: string }
/** A read: it changes nothing. */
export interface AppFunction extends Bound { returns: string }
/** Opens another app or an Android screen; this app's own data does not change. */
export interface AppHandoff extends Bound { opens: string }

export interface ExternalOperation {
  capability: string;
  service: string;
  operation: string;
  method: string;
  origin: string;
  path: string;
  data: readonly string[];
  consent: Approval;
  /** The file that declares or sends it. */
  source: Source;
  literal?: string;
  /** Texts the source file must contain. Defaults to the operation name and the origin. */
  declares?: readonly string[];
}
/** Something the code enforces, and the text in the code that does it. */
export interface Fact { statement: string; file: string; text: string }
/** An ontology or catalog that another file or repository owns. `path` is set when it is in this repository. */
export interface Reference { what: string; owner: string; path?: string }

/** Where the app's Android permissions are written: a manifest file, or a kind that android/build.py generates. */
export type ManifestSource = { file: string } | { buildKind: "home" | "store" | "torihiki" | "yotei" };

export interface AppHeader {
  /** Ontology name, e.g. "awai-home-host". */
  name: string;
  directory: string;
  packageId: string;
  manifest: ManifestSource;
  /** Repository that owns the product. */
  owner: string;
}

type Obj = ReturnType<typeof defineObject>;

export function appOntology(header: AppHeader) {
  const objects: string[] = [];
  const actions: AppAction[] = [];
  const functions: AppFunction[] = [];
  const handoffs: AppHandoff[] = [];
  const external: ExternalOperation[] = [];
  const facts: Fact[] = [];
  const references: Reference[] = [];
  const names = new Set<string>();
  const claim = (name: string) => {
    if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name) || names.has(name)) throw new Error(`${header.name}: operation name ${name} is malformed or used twice`);
    names.add(name);
  };

  return {
    ...header, objects, actions, functions, handoffs, external, facts, references,

    /** The first property is the primary key. */
    object(apiName: string, displayName: string, description: string, properties: Record<string, PropertyKind>, title?: string): Obj {
      objects.push(apiName);
      const key = Object.keys(properties)[0];
      return defineObject({
        apiName, displayName, pluralDisplayName: `${displayName} (all)`, description,
        primaryKeyPropertyApiName: key, titlePropertyApiName: title ?? key,
        // maker adds display metadata to the descriptor in place, so each property gets its own.
        properties: Object.fromEntries(Object.entries(properties).map(([id, type]) => [id, { type }])),
      });
    },

    /** One `one` has many `many`; `foreignKey` is the property of `many` that holds the key of `one`. */
    link(apiName: string, one: Obj, toMany: string, many: Obj, toOne: string, foreignKey: string) {
      defineLink({
        apiName,
        one: { object: one, metadata: { apiName: toMany } },
        toMany: { object: many, metadata: { apiName: toOne } },
        manyForeignKeyProperty: foreignKey,
      });
    },

    /** `sets` lists the properties the operation writes. A create without it writes all of them. */
    action(kind: AppAction["kind"], object: Obj, action: Bound & { sets?: readonly string[] }) {
      const { sets, ...bound } = action;
      claim(bound.name);
      const all = Object.keys(object.properties ?? {});
      const key = object.primaryKeyPropertyApiName as string;
      for (const p of sets ?? []) if (!all.includes(p)) throw new Error(`${bound.name}: ${object.apiName} has no property ${p}`);
      if (kind === "modify" && !sets?.length) throw new Error(`${bound.name}: a modify action names what it sets`);
      const common = {
        objectType: object, apiName: bound.name,
        displayName: bound.name[0].toUpperCase() + bound.name.slice(1).replaceAll("-", " "),
        description: `${bound.description} Approval: ${bound.approval}. Source: ${bound.source}${bound.literal ? ` (${bound.literal})` : ""}.`,
      };
      const excludedProperties = sets ? all.filter((p) => p !== key && !sets.includes(p)) : [];
      if (kind === "create") defineCreateObjectAction({ ...common, primaryKeyOption: "userInput", excludedProperties });
      else if (kind === "modify") defineModifyObjectAction({ ...common, excludedProperties });
      else defineDeleteObjectAction(common);
      actions.push({ ...bound, kind, object: object.apiName });
    },

    read(fn: AppFunction) { claim(fn.name); functions.push(fn); },
    handoff(h: AppHandoff) { claim(h.name); handoffs.push(h); },
    calls(op: ExternalOperation) { external.push(op); },
    fact(statement: string, file: string, text: string) { facts.push({ statement, file, text }); },
    refersTo(what: string, owner: string, path?: string) { references.push({ what, owner, ...(path ? { path } : {}) }); },
  };
}
export type AppOntology = ReturnType<typeof appOntology>;

/**
 * The shared Android host (HostActivity) of Home, the online Store and Torihiki can fetch the threat list at start and
 * every 6 hours, then the delta it names from /ipfs/<cid>. It is off until the person turns it on; only Home has the
 * switch, so the Store and Torihiki do not connect (AWAI-4687). The local-only egress setting stops it as well.
 */
export const kikenSaitoPull: ExternalOperation = {
  capability: "kiken-saito", service: "yataverse", operation: "pull-threat-list", method: "GET", origin: "https://yataverse.com",
  path: "/ontology/v2/kiken-saito/latest", data: ["request-ip"], consent: "setting",
  source: "android/shared/src/network/awai/platform/KikenSaitoDeltaPuller.java#pull",
  declares: ["https://yataverse.com", '"/ontology/v2/kiken-saito/latest"'],
};
