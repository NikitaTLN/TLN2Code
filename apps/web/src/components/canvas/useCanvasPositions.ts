import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";

import type { CanvasPoint } from "./orchestrationGraph.logic";

const CanvasPositions = Schema.Record(
  Schema.String,
  Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
);
const EMPTY_POSITIONS: Readonly<Record<string, CanvasPoint>> = {};

export function useCanvasPositions(environmentId: EnvironmentId, projectId: ProjectId) {
  const [positions, setPositions] = useLocalStorage(
    `t3:canvas:positions:${JSON.stringify([environmentId, projectId])}`,
    EMPTY_POSITIONS,
    CanvasPositions,
  );
  return {
    positions,
    moveNode: (key: string, position: CanvasPoint) =>
      setPositions((previous) => ({ ...previous, [key]: position })),
  };
}
