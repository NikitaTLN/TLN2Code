# Canvas

The canvas shows a project's agents as a live graph. Open it from the sidebar or with
**Open canvas** in the command palette. T3 Code opens on it once you have a project.

## Read the graph

The agent in the center is the orchestrator: the thread you are talking to. Around it are the
agents it drives: tasks it delegated to other providers, its provider's own subagents, and workflow
members. Other active threads in the project sit further out, folded until you expand them.

Every light on the canvas is a real event. A pulse travels out when an agent hands work or a
message to a child, and back when the child's result returns. A working agent ripples when it
produces output and holds still when it does not. Nothing moves while your agents are idle.

Finished agents from before the current request fold into **Earlier work**. Expand it to see their results.

## Talk to the orchestrator

Type in the bar at the bottom, or dictate with the microphone, then send. Dictation fills the bar
and waits for you to send it, as it does [everywhere else](./voice-input.md). While you record,
the orchestrator shows the live transcript when it is the recipient. Switching recipients restores that recipient’s draft.

The menu in the bar chooses where the request goes: the orchestrator, or a new agent on the
project's default model or on a provider you pick. A new agent becomes the orchestrator.

To make another thread the orchestrator, double-click it, or pick it under **Threads**.

## Inspect an agent

Select an agent to see its task and result in **Overview**. **Activity** shows recent messages and
tool calls, newest first. **Changes** shows uncommitted files in the selected checkout, including
edits by anyone sharing it. If the thread works across repositories, use the repository picker
to choose the checkout to review. Recorded turns show the changes captured for that agent. Select
**Review changes** to open the corresponding diff in the thread.

Select **Needs approval** to review the request before sending more instructions.
You can approve, decline, or stop work from the inspector. Open the thread to answer a question or read the full conversation.

## Move around

Drag the background to pan, or drag a thread’s icon or title to place it anywhere on the canvas.
Your placements are saved for that project on this client. Pinch, or hold `mod` and scroll, to zoom.
**Fit agents to view** frames the orchestrator's agents again, and the canvas keeps them framed until
you move it yourself. Switch projects from the project name in the header.

The canvas is on web and desktop. Mobile does not have it yet.
