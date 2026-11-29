import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "./orchestrationCanvas.css";
import { act, render } from "../../../test/render";
import { CanvasViewport, type CanvasSceneModel } from "./CanvasScene";
import { canvasDomId } from "./canvasSignals";
import { layoutCanvasGraph, type CanvasNode, type CanvasPoint } from "./orchestrationGraph.logic";
import { useCanvasCamera } from "./useCanvasCamera";
import { useCanvasPositions } from "./useCanvasPositions";

const environmentId = EnvironmentId.make("canvas-test");
const projectId = ProjectId.make("drag-positions");
const rootKey = `${environmentId}\u0000root`;
const childKey = `${environmentId}\u0000child`;

function node(key: string, id: string, title: string, parentKey: string | null): CanvasNode {
  return {
    key,
    parentKey,
    kind: parentKey === null ? "orchestrator" : "delegate",
    environmentId,
    threadRef: { environmentId, threadId: ThreadId.make(id) },
    title,
    state: "idle",
    providerInstanceId: null,
    driver: null,
    model: null,
    task: null,
    result: null,
    progress: null,
    messageMark: null,
    commandMark: null,
    order: id,
    updatedAt: "",
    startedAt: null,
    completedAt: null,
    error: null,
  };
}

const nodes = new Map([
  [rootKey, node(rootKey, "root", "Root", null)],
  [childKey, node(childKey, "child", "Child", rootKey)],
]);
const graph: CanvasSceneModel["graph"] = {
  nodes,
  roots: [rootKey],
  roster: [rootKey],
  children: new Map([[rootKey, [childKey]]]),
  rosterNodes: nodes,
  inspectorNodes: nodes,
  messages: [],
  focusKey: rootKey,
};

function Scene({
  onSelect,
  onMove,
}: {
  onSelect: (key: string) => void;
  onMove: (key: string, position: CanvasPoint) => void;
}) {
  const camera = useCanvasCamera({ onBackgroundClick: () => onSelect("background") });
  const { positions, moveNode } = useCanvasPositions(environmentId, projectId);
  const fixturePositions = {
    [rootKey]: { x: 160, y: 160 },
    [childKey]: { x: 300, y: 260 },
    ...positions,
  };
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const scene: CanvasSceneModel = {
    graph,
    layout: layoutCanvasGraph(graph, { focusKey: rootKey, collapsed, positions: fixturePositions }),
    focusKey: rootKey,
    selectedKey: null,
    entries: new Map(),
    onSelect,
    onFocus: () => {},
    onToggleFold: (key, folded) => setCollapsed(folded ? new Set([key]) : new Set()),
  };
  return (
    <div className="h-[400px] w-[600px]">
      <CanvasViewport
        camera={camera}
        scene={scene}
        onNodeMove={(key, point) => {
          moveNode(key, point);
          onMove(key, point);
        }}
      />
    </div>
  );
}

it("drags only the grabbed thread at a panned zoom and leaves click and fold controls usable", async () => {
  const storageKey = `t3:canvas:positions:${JSON.stringify([environmentId, projectId])}`;
  localStorage.removeItem(storageKey);
  using _storage = { [Symbol.dispose]: () => localStorage.removeItem(storageKey) };
  const onSelect = vi.fn();
  const onMove = vi.fn();
  await using screen = await render(<Scene onSelect={onSelect} onMove={onMove} />);
  const rootButton = screen.getByRole("button", { name: "Root, Idle" });
  const root = rootButton.element().closest("[data-canvas-node]")!;
  const child = screen
    .getByRole("button", { name: "Child, Idle" })
    .element()
    .closest("[data-canvas-node]")!;
  const branch = screen.container.querySelector<HTMLElement>(
    `[data-canvas-branch="${canvasDomId(childKey)}"]`,
  )!;
  const viewport = screen.container.querySelector<HTMLElement>("[data-canvas-viewport]")!;
  await act(() => {
    const { x, y } = viewport.getBoundingClientRect();
    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        ctrlKey: true,
        deltaY: Math.log(2) / 0.0048,
        clientX: x,
        clientY: y,
      }),
    );
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaX: -55, deltaY: -35 }));
  });
  const before = root.getBoundingClientRect();
  const childBefore = child.getBoundingClientRect();
  const surface = page.elementLocator(viewport);
  await userEvent.hover(rootButton);
  await commands.pointerDown();
  try {
    await userEvent.hover(surface, { position: { x: 147, y: 115 }, force: true });
    await vi.waitFor(() => expect(root.getBoundingClientRect().x).toBeCloseTo(before.x + 12));
    expect(child.getBoundingClientRect().x).toBeCloseTo(childBefore.x);
    expect(child.getBoundingClientRect().y).toBeCloseTo(childBefore.y);
    const from = branch.getBoundingClientRect();
    const to = child.getBoundingClientRect();
    expect(from.x).toBeCloseTo(before.x + 12);
    expect(parseFloat(branch.style.getPropertyValue("--radius")) / 2).toBeCloseTo(
      Math.hypot(to.x - from.x, to.y - from.y),
    );
    expect(root).toHaveAttribute("data-canvas-moving");
    expect(onMove).not.toHaveBeenCalled();
  } finally {
    await commands.pointerUp();
  }
  await vi.waitFor(() =>
    expect(onMove).toHaveBeenCalledExactlyOnceWith(rootKey, { x: 184, y: 160 }),
  );
  expect(onSelect).not.toHaveBeenCalled();
  expect(root.getBoundingClientRect().x).toBeCloseTo(before.x + 12);
  await vi.waitFor(() => expect(getComputedStyle(root).rotate).toBe("none"));

  await userEvent.hover(screen.getByText("Root", { exact: true }));
  await commands.pointerDown();
  try {
    await userEvent.hover(surface, { position: { x: 180, y: 122 }, force: true });
    await vi.waitFor(() => expect(root).toHaveAttribute("data-canvas-moving"));
    await act(() =>
      viewport.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 })),
    );
    await vi.waitFor(() => expect(root.getBoundingClientRect().x).toBeCloseTo(before.x + 12));
  } finally {
    await commands.pointerUp();
  }
  expect(onMove).toHaveBeenCalledOnce();

  await userEvent.click(rootButton);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(rootKey);
  await userEvent.click(screen.getByRole("button", { name: "Collapse the agents under Root" }));
  await expect.element(screen.getByRole("button", { name: "Child, Idle" })).not.toBeInTheDocument();

  await screen.rerender(<Scene key="reopened" onSelect={onSelect} onMove={onMove} />);
  const reopened = rootButton.element().closest("[data-canvas-node]")!.getBoundingClientRect();
  const reopenedViewport = screen.container
    .querySelector("[data-canvas-viewport]")!
    .getBoundingClientRect();
  expect(reopened.x - reopenedViewport.x).toBeCloseTo(184);
  expect(reopened.y - reopenedViewport.y).toBeCloseTo(160);
});
