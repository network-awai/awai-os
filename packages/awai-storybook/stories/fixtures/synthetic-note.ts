/**
 * Synthetic object type used only by this package's own stories and tests.
 * It is not part of any Awai or Itonami ontology and is not exported.
 * Apps seed their own generated types through the same fixture contract.
 */
import type { ObjectMetadata as $ObjectMetadata, ObjectTypeDefinition, PropertyDef, PropertyValueWireToClient as $PropType, ObjectSet as $ObjectSet, Osdk } from "@osdk/client";

export namespace FixtureNote {
  export type PropertyKeys = "noteId" | "title" | "state" | "itemCount";
  export interface Props {
    readonly noteId: $PropType["string"];
    readonly title: $PropType["string"] | undefined;
    readonly state: $PropType["string"] | undefined;
    readonly itemCount: $PropType["integer"] | undefined;
  }
  export type StrictProps = Props;
  export interface ObjectSet extends $ObjectSet<FixtureNote, FixtureNote.ObjectSet> {}
  export type OsdkInstance = Osdk.Instance<FixtureNote>;
}

export interface FixtureNote extends ObjectTypeDefinition {
  osdkMetadata: { extraUserAgent: string };
  type: "object";
  apiName: "FixtureNote";
  primaryKeyApiName: "noteId";
  primaryKeyType: "string";
  __DefinitionMetadata?: {
    objectSet: FixtureNote.ObjectSet;
    props: FixtureNote.Props;
    linksType: {};
    strictProps: FixtureNote.StrictProps;
    requiredProps: "noteId";
    apiName: "FixtureNote";
    description: "Synthetic fixture";
    displayName: "Fixture note";
    icon: { type: "blueprint"; color: "#1e50a2"; name: "document" };
    implements: [];
    interfaceMap: {};
    inverseInterfaceMap: {};
    links: {};
    pluralDisplayName: "Fixture notes";
    primaryKeyApiName: "noteId";
    primaryKeyType: "string";
    properties: {
      noteId: PropertyDef<"string", "non-nullable", "single">;
      title: PropertyDef<"string", "nullable", "single">;
      state: PropertyDef<"string", "nullable", "single">;
      itemCount: PropertyDef<"integer", "nullable", "single">;
    };
    rid: "ri.ontology.fixture.object-type.fixture-note";
    status: "EXPERIMENTAL";
    titleProperty: "title";
    type: "object";
    visibility: "NORMAL";
  };
}

export const FixtureNote = {
  type: "object",
  apiName: "FixtureNote",
  osdkMetadata: { extraUserAgent: "@awai/storybook-fixture/0" },
  primaryKeyApiName: "noteId",
  primaryKeyType: "string",
} satisfies FixtureNote as FixtureNote;

export type _Unused = $ObjectMetadata;
