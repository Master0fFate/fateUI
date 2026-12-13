---
name: Fate UI
description: A calm, local-first graphical workbench for the real Pi coding agent.
colors:
  canvas: "#0d0e10"
  panel: "#131518"
  raised: "#1c1f24"
  border: "#2b2f36"
  text: "#f1f2f4"
  muted: "#9299a3"
  accent: "#79a7ff"
  success: "#66c993"
  warning: "#d6ae61"
  danger: "#e67882"
typography:
  title:
    fontFamily: "Noto Sans, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.25
  body:
    fontFamily: "Noto Sans, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Noto Sans, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
  code:
    fontFamily: "JetBrains Mono, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  control: "7px"
  surface: "12px"
  composer: "18px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "transparent"
    textColor: "{colors.accent}"
    rounded: "{rounded.control}"
    height: "34px"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "34px"
---

# Design System: Fate UI

## Overview

The Default skin is a joined workbench for sustained coding. The session, current target and next action should be identifiable at a glance. Give the conversation the most space. Keep the same controls in the same places as a request moves through setup, execution and review.

The values above describe the default Graphite palette. Use theme tokens in the renderer so a change of palette, density or font preserves the chosen skin. Optional skins may change presentation while preserving the same workflows, trust decisions and keyboard behavior.

## Home

- Give the draft one starting point. Clicking the heading focuses the editor.
- Put folder, branch, access, model and reasoning next to the draft. Hide controls that have no applicable target. Highlight the next setup action and keep Full access distinct.
- Enter and the action icon follow the same sequence. The folder icon opens the native chooser. A key opens the provider picker. Only the arrow submits a prepared request. Completing a setup step never submits the draft.
- Show rates and context details on demand. Distinguish published rates from an unknown provider plan. Keep important permission and checkout consequences at the decision itself.
- Preserve the draft and caret through setup, cancellation and navigation. Leave failures next to the affected control with a direct route to retry. Keep unsent work scoped to its session.

**Fate Compact** applies to all skins. Enable it in **Settings → General → Density → Compact mode** (`data-compact-mode`). Compact mode toggles Compact sessions with it. You can still change Compact sessions independently. See [Fate Compact](design/COMPACT.md).

## Optional skins

**Angelcore** uses a terminal-inspired interface. Its component presentation uses text actions, selected-row markers, command-style input, labeled transcript entries, and a textual context gauge. It remains a clickable GUI, rendered in the selected code font. Shared header geometry and single-pixel separators keep its pale edges deliberate. It adds no inferred religious or gothic subject matter, animated noise, blanket glow, or metaphorical control names. Useful text remains readable, semantic states retain labels, and the manual terminal stays visibly separate from Pi tools.

**M3 Expressive** uses a continuous indigo-toned shell with square pane junctions, a rounded recessed conversation field, emphatic navigation capsules, and a floating outlined composer. Its named companion palette remains optional and independent. See [`docs/m3-expressive.md`](docs/m3-expressive.md).

Skins define structure. Themes define palettes. Angelcore derives all color from the selected `--theme-*` tokens and must work with dark, light, custom Fate, and trusted-project Pi themes. Selecting a skin keeps the palette independent and resolves appearance from base preferences, the skin's defaults, and per-skin user overrides. Font selectors show the effective choice. UI text uses the interface font, while literal code and the terminal use the code font. See [`docs/skins.md`](docs/skins.md).

## Color and type

Use the accent for focus, selection, progress and the primary action. Reserve semantic colors for state. Check light and dark palettes at normal and compact density. Aim for 4.5:1 contrast for body text and 3:1 for essential icons against their actual backgrounds.

Use the interface font for controls, navigation and conversation. Reserve monospace for code, paths, terminal output, shortcuts and measured data. The Home heading is the only display-scale type.

## Layout

At 840 CSS pixels and above, the workbench has resizable sessions and resources on the left, a fluid conversation in the center and a Work, Run and System inspector on the right. The sidebar can collapse to a 64px rail. Run opens on Agents by default. Activity holds tool events. The manual terminal occupies a bounded lower panel.

Between 600 and 839 CSS pixels a 44px rail opens navigation over the workspace. Below 600 CSS pixels the inspector also opens as a drawer. Dismissal returns focus to the opener. Navigation places focus at the destination. Restoring the wide layout restores the user's pane choices.

Virtualized lists own their scroll regions. When vertical space runs short, scroll the queue and task list above the editor. Anchor slash suggestions to the editor so the first entry stays visible. Show a temporary check on the refresh action when Git status is current. Streaming and multiline input should preserve the outer grid and keep Send, Queue and Stop reachable. Check a 600 × 620 desktop, a 320 CSS pixel viewport at 200% zoom, long paths, long model names and an open inspector.

## Components

- **Editor and actions.** Use a transparent input surface with a quiet rounded outline and a distinct focus ring. Center outline-only icons with their labels. Use 16 px icons for primary navigation and settings. Give actions descriptive accessible names, visible keyboard focus and at least 24 × 24 CSS pixel hit targets. Reserve short labels for decisions and values.
- **Conversation.** Place user messages on the right and replies on the left. The model name identifies the speaker. Reserve the Fate mark for the app. Keep tool input and output available through disclosure. Show token details from the context percentage.
- **Navigation.** Join panes with one-pixel separators. Distinguish current tabs with weight and contrast. Use a check for the current choice in a list and a chevron for the open file. Keep paths and identifiers inspectable even when the middle is elided.
- **Overlays.** Use elevation only for menus, popovers and dialogs. Focus search on entry when available. Support keyboard navigation and Escape. Return focus without opening a fresh tooltip. Tooltips supplement names and never carry the only warning.
- **Motion.** Full, Reduced and Minimal are mutually exclusive per skin. Honor reduced motion and avoid layout movement on hover.
- **Terminal and hosts.** Keep the manual terminal distinct from agent tools. Keep host, workspace, controller status and permissions visible. Preserve uncertainty and explicit review when an action cannot be confirmed.
