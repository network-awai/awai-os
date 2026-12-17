import { fixtureError, objectFixtureRoutes, type FixtureObjectType, type FixtureRow, type FixtureRoute } from "../../src/osdk/index.ts";

/** Wire description of the synthetic FixtureNote type. */
export const fixtureNoteType: FixtureObjectType = {
  apiName: "FixtureNote",
  primaryKey: "noteId",
  titleProperty: "title",
  displayName: "Fixture note",
  pluralDisplayName: "Fixture notes",
  properties: { noteId: "string", title: "string", state: "string", itemCount: "integer" },
};

/** Synthetic rows. They describe no real person, organisation, market or device. */
export const fixtureNoteRows: readonly FixtureRow[] = [
  { noteId: "fixture-1", title: "Sample note A", state: "draft", itemCount: 3 },
  { noteId: "fixture-2", title: "Sample note B", state: "reviewed", itemCount: 1250 },
  { noteId: "fixture-3", title: "Sample note C", state: "draft", itemCount: 0 },
];

export const noteRoutes = {
  ready: (): FixtureRoute[] => objectFixtureRoutes(fixtureNoteType, fixtureNoteRows),
  empty: (): FixtureRoute[] => objectFixtureRoutes(fixtureNoteType, []),
  loading: (): FixtureRoute[] => objectFixtureRoutes(fixtureNoteType, [], { list: "pending" }),
  denied: (): FixtureRoute[] => objectFixtureRoutes(fixtureNoteType, [], { list: fixtureError(403, "ObjectSetPermissionDenied") }),
  error: (): FixtureRoute[] => objectFixtureRoutes(fixtureNoteType, [], { list: fixtureError(500, "InternalServerError") }),
  /** No routes at all: every request fails inside the transport. */
  unavailable: (): FixtureRoute[] => [],
};
