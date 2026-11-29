import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import type { Locator } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import {
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "~/questionAttachments";

const state = vi.hoisted(() => ({
  canOperate: true,
  reply: vi.fn(),
  dismiss: vi.fn(),
  approve: vi.fn(),
  requests: null as unknown,
  config: null as unknown,
}));

vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { text: string }) => <p>{text}</p>,
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShell: () => ({ hasPendingUserInput: true, hasPendingApprovals: true }),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => state.canOperate,
  readEnvironmentScope: () => state.canOperate,
}));
vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  return {
    ...original,
    serverEnvironment: { ...original.serverEnvironment, configValueAtom: () => state.config },
  };
});
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { pendingRequestsAtom: () => state.requests },
  threadEnvironment: {
    respondToUserInput: state.reply,
    dismissUserInput: state.dismiss,
    respondToApproval: state.approve,
  },
}));

import { InspectorPendingRequests } from "./InspectorPendingRequests";

const selected = { environmentId: EnvironmentId.make("remote"), threadId: ThreadId.make("child") };
const other = { ...selected, environmentId: EnvironmentId.make("local") };
const requestId = RuntimeRequestId.make("question");
const approvalId = RuntimeRequestId.make("approval");

function setup({ feedback = false } = {}) {
  state.canOperate = true;
  state.reply.mockReset();
  state.dismiss.mockReset();
  state.approve.mockReset();
  usePendingUserInputAnswers.setState({}, true);
  usePendingUserInputQuestionIndex.setState({}, true);
  state.config = Atom.make(null);
  state.requests = Atom.make<PendingThreadRequests>({
    approvals: [
      {
        requestId: approvalId,
        requestKind: feedback ? "command" : "mcp-elicitation",
        detail: feedback ? "Run the script?" : "Allow the app to continue?",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
        ...(feedback ? { supportsFeedback: true } : {}),
      },
    ],
    userInputs: [
      {
        requestId,
        createdAt: "2026-11-01T00:00:01.000Z",
        responseCapability: "message",
        dismissible: true,
        questions: [
          { id: "note", header: "Note", question: "Add a note", multiSelect: false, options: [] },
          {
            id: "scope",
            header: "Scope",
            question: "Which parts?",
            allowCustomAnswer: false,
            multiSelect: true,
            options: [
              { label: "Tests", value: "test", description: "" },
              { label: "Docs", value: "doc", description: "" },
            ],
          },
        ],
      },
    ],
  });
}

function requestsFor(threadRef: typeof selected) {
  return (
    <InspectorPendingRequests
      key={threadRef.environmentId}
      title="Child agent"
      threadRef={threadRef}
    />
  );
}

async function clickButton(locator: Locator) {
  const button = locator.element();
  if (!(button instanceof HTMLButtonElement)) throw new Error("Expected a native button");
  await act(() => button.click());
}

async function fillAnswer(locator: Locator, value: string) {
  const textarea = locator.element();
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!(textarea instanceof HTMLTextAreaElement) || !setValue)
    throw new Error("Expected a textarea");
  await act(() => {
    setValue.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("restores a remote request's draft and submits the exact answers after a retry", async () => {
  setup();
  const retry = Promise.withResolvers<ReturnType<typeof AsyncResult.success<void>>>();
  state.reply
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Connection dropped"))))
    .mockReturnValueOnce(retry.promise);
  await using screen = await render(requestsFor(selected));
  await fillAnswer(
    screen.getByRole("textbox", { name: "Type your answer" }),
    "Keep schema compatibility",
  );
  await clickButton(screen.getByRole("button", { name: "Next question" }));
  await clickButton(screen.getByRole("button", { name: "Tests" }));
  await clickButton(screen.getByRole("button", { name: "Docs" }));

  await screen.rerender(requestsFor(other));
  await expect.element(screen.getByRole("textbox", { name: "Type your answer" })).toHaveValue("");
  await screen.rerender(requestsFor(selected));
  const submit = screen.getByRole("button", { name: "Submit answers" });
  await clickButton(submit);
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Connection dropped");
  await screen.rerender(requestsFor(other));
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await screen.rerender(requestsFor(selected));
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Connection dropped");
  await clickButton(submit);

  await screen.rerender(requestsFor(other));
  await screen.rerender(requestsFor(selected));
  await expect.element(screen.getByRole("button", { name: "Submitting..." })).toBeDisabled();
  const expected = {
    environmentId: selected.environmentId,
    input: {
      threadId: selected.threadId,
      requestId,
      answers: { note: "Keep schema compatibility", scope: ["test", "doc"] },
    },
  };
  expect(state.reply.mock.calls).toEqual([[expected], [expected]]);
  await act(() => retry.resolve(AsyncResult.success(undefined)));
});

it("keeps approval, submission, and dismissal disabled without the target's operate grant", async () => {
  setup();
  state.canOperate = false;
  await using screen = await render(requestsFor(selected));
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect.element(screen.getByRole("textbox", { name: "Type your answer" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Next question" })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Dismiss question without answering" }))
    .toHaveAttribute("aria-disabled", "true");
  expect(state.approve).not.toHaveBeenCalled();
  expect(state.dismiss).not.toHaveBeenCalled();
  expect(state.reply).not.toHaveBeenCalled();
});

it("retains feedback for the selected request and declines only that approval", async () => {
  setup({ feedback: true });
  state.approve.mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(requestsFor(selected));
  const feedback = screen.getByRole("textbox", { name: "Send feedback to decline this request" });
  await fillAnswer(feedback, "Ask for calendar access only");
  await screen.rerender(requestsFor(other));
  await expect.element(feedback).toHaveValue("");
  await screen.rerender(requestsFor(selected));
  await clickButton(screen.getByRole("button", { name: "Decline with feedback" }));
  expect(state.approve).toHaveBeenCalledExactlyOnceWith({
    environmentId: selected.environmentId,
    input: {
      threadId: selected.threadId,
      requestId: approvalId,
      decision: "decline",
      feedback: "Ask for calendar access only",
    },
  });
});
