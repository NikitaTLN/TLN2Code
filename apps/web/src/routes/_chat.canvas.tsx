import { createFileRoute } from "@tanstack/react-router";

import {
  OrchestrationCanvasPage,
  canvasSearchFromUrl,
} from "../components/canvas/OrchestrationCanvasPage";

export const Route = createFileRoute("/_chat/canvas")({
  validateSearch: canvasSearchFromUrl,
  component: OrchestrationCanvasPage,
});
