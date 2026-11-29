import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import appCss from "~/index.css?inline";

import { render } from "../../../test/render";
import { AgentInspector } from "./AgentInspector";
import type { CanvasNode } from "./orchestrationGraph.logic";

const node: CanvasNode = {
  key: "agent",
  parentKey: "parent",
  environmentId: EnvironmentId.make("env-local"),
  title: "Completed agent",
  kind: "subagent",
  threadRef: null,
  state: "done",
  providerInstanceId: null,
  driver: null,
  model: null,
  task: "Inspect a result",
  result: null,
  progress: null,
  messageMark: null,
  commandMark: null,
  order: "0",
  updatedAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  completedAt: null,
  error: null,
};

const storageKey = "t3code.canvasInspectorWidth";

it("resizes the inspector, preserves canvas space, and restores the chosen width", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1200, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const saved = localStorage.getItem(storageKey);
  localStorage.removeItem(storageKey);
  using _storage = {
    [Symbol.dispose]: () => {
      if (saved === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, saved);
    },
  };
  const workspace = (width: number, open = true) => (
    <>
      <style>{appCss}</style>
      <div className="relative flex h-96" style={{ width }}>
        <div data-testid="canvas" className="min-w-0 flex-1" />
        {open ? (
          <AgentInspector
            node={node}
            entries={new Map()}
            canFocus={false}
            onFocus={() => {}}
            onOpenThread={() => {}}
            onClose={() => {}}
          />
        ) : null}
      </div>
    </>
  );
  await using screen = await render(workspace(1000));
  const panel = screen.getByRole("complementary", { name: "Agent inspector" });
  const handle = screen.getByRole("separator", { name: "Resize agent inspector" });
  const canvas = screen.getByTestId("canvas");

  expect(panel.element().getBoundingClientRect().width).toBe(384);
  await userEvent.hover(handle);
  await commands.pointerDown();
  try {
    await userEvent.hover(canvas, { position: { x: 32, y: 40 }, force: true });
    await vi.waitFor(() => expect(panel.element().getBoundingClientRect().width).toBe(680));
  } finally {
    await commands.pointerUp();
  }
  expect(canvas.element().getBoundingClientRect().width).toBe(320);

  await screen.rerender(workspace(500));
  await vi.waitFor(() => {
    expect(panel.element().getBoundingClientRect().width).toBe(500);
    expect(canvas.element().getBoundingClientRect().width).toBe(500);
  });
  await screen.rerender(workspace(1000, false));
  await screen.rerender(workspace(1000));
  expect(panel.element().getBoundingClientRect().width).toBe(680);

  (handle.element() as HTMLElement).focus();
  await userEvent.keyboard("{Home}");
  await vi.waitFor(() => expect(panel.element().getBoundingClientRect().width).toBe(280));
});
