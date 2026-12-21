import { createClient } from "@osdk/client";
import { useOsdkAction, useOsdkClient } from "@osdk/react";
import { TestOsdkProvider, fakeObservableClient } from "@osdk/react/testing";
import { ActionForm } from "@osdk/react-components/action-form";
import { FilterList } from "@osdk/react-components/filter-list";
import { ObjectTable } from "@osdk/react-components/object-table";
import { createMockClient, createMockOsdkObject } from "@osdk/unit-testing";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QaFixture } from "./fixture";
import { makeFixtureClient } from "./fixture-client";
import { ItonamiReviewItem } from "./ontology/ontology/objects/ItonamiReviewItem";

vi.mock("@osdk/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@osdk/react")>()),
  useOsdkAction: vi.fn(),
}));

const config = await import("@osdk/react");
const useRealAction = (await vi.importActual<typeof config>("@osdk/react")).useOsdkAction;
const validateAction = vi.fn().mockName("validateAction");
const applyAction = vi.fn().mockName("applyAction");
const valid = { result: "VALID", parameters: {}, sections: {} };
const textbox = () => screen.getByRole("textbox", { name: "評価サマリー" });
const preview = () => screen.getByRole("button", { name: "事前検証" });
const confirm = () => screen.getByRole("button", { name: "実行を確定" });

function renderWithRealProvider(actorKind: "human" | "ai-agent" = "human") {
  const rejectNetwork: typeof fetch = async () => { throw new Error("Unexpected unit-test fetch"); };
  const client = createClient("https://osdk-qa.invalid", "ri.ontology.qa.ontology.fixture", async () => "", undefined, rejectNetwork);
  return render(<QaFixture client={client} actorKind={actorKind} />);
}

beforeEach(() => {
  document.documentElement.removeAttribute("data-bp-color-scheme");
  validateAction.mockReset().mockResolvedValue(valid);
  applyAction.mockReset().mockResolvedValue(undefined);
  vi.mocked(useOsdkAction).mockReturnValue({
    validateAction,
    applyAction,
    data: undefined,
    error: undefined,
    isPending: false,
    isValidating: false,
  });
});

afterEach(cleanup);

it("renders an OSDK object read through the test provider and stubbed client", async () => {
  const client = createMockClient();
  const object = createMockOsdkObject(ItonamiReviewItem, { reviewId: "qa-1", summary: "合成レビュー" });
  client.when((stub) => stub(ItonamiReviewItem).fetchOne("qa-1")).thenReturnObject(object);

  function Readback() {
    const provided = useOsdkClient();
    const [name, setName] = useState("");
    useEffect(() => {
      void provided(ItonamiReviewItem).fetchOne("qa-1").then((row) => setName(row.summary ?? ""));
    }, [provided]);
    return <p role="status">{name}</p>;
  }

  render(<TestOsdkProvider client={client} observableClient={fakeObservableClient}><Readback /></TestOsdkProvider>);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("合成レビュー"));
});

it("loads the OSDK subpath modules through the inline dependency configuration", () => {
  expect(ObjectTable).toBeTruthy();
  expect(FilterList).toBeTruthy();
  expect(ActionForm).toBeTruthy();
});

it.each(["human", "ai-agent"] as const)("shares the confirmation contract for %s", async (actorKind) => {
  renderWithRealProvider(actorKind);
  fireEvent.change(textbox(), { target: { value: " 評価済み " } });
  fireEvent.click(preview());
  expect(await screen.findByRole("dialog")).toHaveTextContent("評価済み");
  expect(validateAction).toHaveBeenCalledExactlyOnceWith({ actorKind, summary: "評価済み" });
  expect(applyAction).not.toHaveBeenCalled();
  fireEvent.change(textbox(), { target: { value: "変更した値" } });
  fireEvent.click(confirm());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("評価済み"));
  expect(applyAction).toHaveBeenCalledExactlyOnceWith(validateAction.mock.calls[0][0]);
});

it.each([{ isComposing: true }, { keyCode: 229 }])("guards Japanese IME Enter (%j)", async (ime) => {
  renderWithRealProvider();
  fireEvent.change(textbox(), { target: { value: "評価中" } });
  fireEvent.keyDown(textbox(), { key: "Enter", ...ime });
  expect(validateAction).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.keyDown(textbox(), { key: "Enter" });
  expect(await screen.findByRole("dialog")).toBeVisible();
});

it.each([undefined, { ...valid, result: "INVALID" }])("rejects non-VALID dry-run results", async (result) => {
  validateAction.mockResolvedValue(result);
  renderWithRealProvider();
  fireEvent.change(textbox(), { target: { value: "入力済み" } });
  fireEvent.click(preview());
  expect(await screen.findByRole("alert")).toHaveTextContent("事前検証に失敗しました");
  expect(textbox()).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(applyAction).not.toHaveBeenCalled();
});

it("rolls back optimistic UI and restores field focus after a failed apply", async () => {
  renderWithRealProvider();
  fireEvent.change(textbox(), { target: { value: "前回の値" } });
  fireEvent.click(preview());
  fireEvent.click(await screen.findByRole("button", { name: "実行を確定" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("前回の値"));

  let reject!: (error: Error) => void;
  applyAction.mockReturnValueOnce(new Promise((_resolve, rejectApply) => { reject = rejectApply; }));
  fireEvent.change(textbox(), { target: { value: "失敗する値" } });
  fireEvent.click(preview());
  fireEvent.click(await screen.findByRole("button", { name: "実行を確定" }));
  expect(screen.getByRole("status")).toHaveTextContent("記録中: 失敗する値");
  reject(new Error("synthetic failure"));
  expect(await screen.findByRole("alert")).toHaveTextContent("記録に失敗しました");
  expect(textbox()).toHaveFocus();
  expect(textbox()).toHaveValue("失敗する値");
  expect(screen.getByRole("status")).toHaveTextContent("前回の値");
  expect(applyAction).toHaveBeenCalledTimes(2);
});

it("sends the two runtime action modes in order with identical parameters", async () => {
  const observe = vi.fn();
  vi.mocked(useOsdkAction).mockImplementation(useRealAction);
  render(<QaFixture client={makeFixtureClient(observe)} />);
  fireEvent.change(textbox(), { target: { value: "記録する値" } });
  fireEvent.click(preview());
  await screen.findByRole("dialog");
  expect(observe).toHaveBeenCalledTimes(1);
  expect(observe.mock.calls[0][0]).toMatchObject({ options: { mode: "VALIDATE_ONLY" } });
  fireEvent.click(confirm());
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("記録する値"));
  expect(observe).toHaveBeenCalledTimes(2);
  expect(observe.mock.calls[1][0]).toMatchObject({
    options: { mode: "VALIDATE_AND_EXECUTE" },
    parameters: observe.mock.calls[0][0].parameters,
  });
});
