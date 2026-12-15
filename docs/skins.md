# Interface skins and community packs

Use **Settings → Skins** to select a component skin, choose colors and fonts, import/export packs, and configure a personal background.

**Default** is the only built-in selection. **Angelcore** and **M3 Expressive** are optional official presets. Angelcore keeps its ruled command field and open terminal transcript; M3 Expressive brings its outlined, rounded composer and tonal controls to Start as well as the workspace. Both keep the execution controls separate from the prompt and use the same selected backdrop across Start and the workspace. The app still ships the trusted component implementations so older profiles and local packs render offline. No UI code is downloaded. The matching **M3 Expressive** color theme is an independent selection. See [M3 Expressive design and verification](m3-expressive.md).

## Official presets (`.json`)

Fate UI desktop looks in this repository's [`skins/`](../skins) catalog once per app run when you open **Settings → Skins**. The first-party GitHub index points only to supported preset names. This is a read-only request for bounded JSON, with no account, credentials, project information, or tracking ID attached. Presets can set documented appearance, layout, and style values. They cannot carry scripts, stylesheets, fonts, images, remote URLs, or other executable content.

Select a preset to preview it. **Save changes** makes it current and stores its validated JSON in the separate `fateGUI/official-skins/` cache for future offline use. Closing Settings without saving leaves the previous selection and does not cache a preview. Saved presets keep their local copy; discovery does not overwrite it or touch managed packs. If GitHub is unreachable or `PI_OFFLINE` is set, you see Default and any usable local or cached choices without a network warning. Profiles already using `dreamcore` (Angelcore) or `m3-expressive` retain their selection and overrides even without a cached preset. Discovery does not replace that active legacy selection. To opt in to the official version of the same skin, save another skin first, then select and save the official preset.

For a manual offline install, download [`angelcore.json`](../skins/angelcore.json) or [`m3-expressive.json`](../skins/m3-expressive.json) from this repository. Save it as `skin.json` in an empty folder, change its `id` to a new ID such as `my-angelcore` or `my-m3`, then import that folder as described below. It becomes a separate local pack; it does not replace the official preset or its saved preferences.

## Create a pack in Settings

Start with a skin and fonts you like. In **Settings → Skins**, click the pencil next to **Import skin folder**. Give the skin a name.

- Choose a swatch or move through the 20 colors with the arrow keys. Click its color well or type six hex digits. The curved arrow resets that color. Choose the light or dark tone to match your palette. A warning appears if your text and canvas or panel have a contrast ratio below 4.5 to 1.
- Choose **Wave**, **Dither** or **Static**. Set the rail color, or clear it to follow the skin. Wave and Dither also have a cycle time. With reduced motion, the rail keeps its color and stays still.
- Click the checkmark to install the skin and preview its palette. **Save changes** makes the pair active on future launches. Closing Settings without saving returns to your previous look. The installed skin stays available.
- The download icon exports a folder instead. Choose a destination and Fate creates a subfolder with an editable `skin.json`. Both actions derive the folder ID from the name and leave existing folders untouched.

The [designer](../persistence-update/qa/persistence/skin-creator-after.png) copies the component base, palette, layout, surface styles, built-in fonts, compact choices and pulse. Personal wallpaper, files, account data, third-party font binaries and operational settings stay local. To copy an installed pack with its original assets and licenses, use that pack’s own export control. [Quiet Orbit](../examples/skins/quiet-orbit) is a complete example.

## Import a pack

1. Download or create a pack folder containing `skin.json` and any declared assets.
2. Click **Import skin folder** in Settings → Skins and choose that folder—not its parent.
3. The installed pack appears in the Skin dropdown and the pack list. Click **Preview**, or select it in the dropdown.
4. **Save changes** keeps the selection. Closing Settings without saving restores the previous appearance.

Imports make a managed copy under:

- Windows: `%USERPROFILE%\.pi\fateGUI\skins\<pack-id>\`
- macOS/Linux: `~/.pi/fateGUI/skins/<pack-id>/`
- With a custom data root: `$FATE_GUI_DATA_DIR/skins/<pack-id>/`

This is user data, not the application installation directory. Expand **Skin sources** to see the configured path. **Open skins folder** opens it directly. **Refresh packs** reloads edited manifests. Invalid packs are skipped with diagnostics; a missing saved pack falls back to Default without resetting unrelated settings.

Import, export, and removal act on disk immediately. Preview/Save/Cancel affect selection, not installation. Removal asks for confirmation and resets a selected pack to Default; if its optional palette was selected, the palette also falls back. An existing ID is never silently overwritten: remove the old version or use a new ID. Exports create a new `<pack-id>` folder at the chosen destination.

## Appearance defaults and your overrides

Angelcore defaults its interface font to **JetBrains Mono**; M3 Expressive defaults to the bundled **Roboto Flex**. Neither changes your code font, palette, or density. The Interface font picker shows the effective font, not the unused base preference. Choosing another interface font really changes navigation, settings, conversation text, and the composer; Code & terminal remains a separate choice for literal code, tool output, diffs, and xterm.

Appearance resolution is: saved base preferences → component-base defaults → pack defaults → your overrides for that skin. Font, density, and motion overrides are stored per skin in `skinAppearanceOverrides`. Switching skins does not destroy another skin's choices. The **Use skin defaults** icon clears the current skin's overrides. Save and Cancel still apply. Integrations reading raw settings should use `resolveSkinAppearance` from `src/shared/skinAppearance.ts` to obtain the effective values.

Packs can supply appearance defaults, not operational settings: permissions, providers, models, project trust, Memory Learning, audio playback, and tool policy are not pack-configurable. Safety confirmations keep a bundled, known typeface. Native OS dialogs, embedded web pages, and file/image contents are not rewritten by a skin.

## Make a version 1 pack

Start with [`examples/skins/ashen-terminal`](../examples/skins/ashen-terminal). It is an importable test pack, not a built-in preset. The example contains a synthetic light study; no external art or font is required.

Minimal `skin.json`:

```json
{
  "schemaVersion": 1,
  "id": "my-terminal",
  "name": "My Terminal",
  "version": "1.0.0",
  "description": "A quiet terminal workbench.",
  "base": "dreamcore",
  "layout": {
    "contentWidth": 840,
    "contentPadding": 32,
    "controlRadius": 0,
    "ruleContrast": "strong"
  }
}
```

Required fields are shown above except `layout`, which is optional. `author` is optional too. IDs are 2–32 lowercase letters/digits/hyphens, starting with a letter. Built-in names and Windows device names are reserved. Installed IDs are internally namespaced as `pack:<id>`, so they cannot shadow built-ins. `version` uses `major.minor.patch` with an optional lowercase prerelease suffix. `schemaVersion` must be 1.

Allowed layout values:

- `contentWidth`: integer 720–1120 pixels. Caps the Start content column, and for local packs also the conversation and empty-workspace composer.
- `contentPadding`: integer 16–48 pixels for the Start and empty-workspace gutters; compact mode caps the Start gutter at 16 pixels.
- `controlRadius`: integer 0–8 pixels.
- `ruleContrast`: `subtle` or `strong`, derived from the active palette.

`base` is `default` (Default) or `dreamcore` (Angelcore). Version 2 also supports `m3-expressive` (M3 Expressive). The `dreamcore` identifier is retained for settings and pack compatibility; the skin is named Angelcore in the app. Packs select existing component implementations; they cannot introduce React components, arbitrary layout trees, CSS selectors, hidden controls, scripts, or new font loaders.

### Optional palette

Add `palette: { "tone": "dark", "colors": { ... } }`, using the color tokens in [Themes](themes.md). It appears separately in the color picker as the pack's name, with ID `pack-<id>`. Importing or selecting a skin never forces its palette. Existing Fate/Pi/custom colors remain independent.

### Personal wallpaper

In **Settings → Skins → Conversation background**, choose a PNG, JPEG or WebP up to 128 MB. Click the image to inspect the center at actual size. Use **Preview in workspace** to adjust the pattern directly over a new chat or an open conversation. Escape returns to Settings.

- **Density** controls spacing. Move left for fewer, larger marks. Each effect remembers its own value from 1% to 100%. The default is 34%.
- **Strength** controls opacity from 0% to 100%. New images start at 8%. Existing images keep their strength. At higher settings a soft fade under the text and controls protects readability.
- **Reset background adjustments** restores the current effect's density and the shared strength. **Remove background** clears the personal cache and reveals the selected skin's background, if it has one.

| Effect | Appearance |
|---|---|
| Mono dither | An ordered dot pattern tinted with the current palette’s text color |
| Color dither | A 64-color ordered pattern with a shared threshold for neutral grays |
| Halftone | Separated round dots that grow with local brightness |
| Diamond | A grid of diamonds with open space between them |
| ASCII | Glyphs selected by the average brightness of each character cell |
| Scanlines | Soft horizontal bands spaced 3 to 16 CSS pixels apart, 9 by default |
| Original | Smoothly scaled source with no pattern or density control |

The local preview updates during a drag. Releasing the control saves the result independently of skin and palette changes. Strength edits store a number. The effect and source are separate so changing the pattern does not rewrite the source. Scanlines and Original use the same source directly. There is no background drawing loop after editing.

A temporary worker resizes and re-encodes the source locally. Each working image has at most 2,073,600 pixels and 2,560 pixels on its longest side. Only the resized source and the selected effect are retained. The first launch after this upgrade refreshes a saved effect once if the source is available. To restore detail lost to the previous 960-pixel limit, choose the original file again. Older masks with no source continue to display.

### Optional background

Add a PNG named `background.png` and:

```json
"background": { "file": "background.png", "opacity": 0.1 }
```

The pack importer accepts a source PNG up to **4 MB / 8 megapixels**. It validates and converts it into a deterministic binary-alpha dither, at most **640 pixels per side / 128 KB**, before saving the managed copy. Exports contain this processed PNG, not the original source image. Supported opacity values are `0.06`, `0.1`, and `0.16`. The background is tinted by the selected palette. A personal background takes precedence; removing the personal image reveals the pack background again.

For version 1, the supported folder entries are `skin.json`, declared `background.png`, optional `README.md`, and optional `LICENSE`. Each text file is limited to 32 KB. Operating-system metadata files are ignored. Subfolders, links/junctions, hard-linked files, SVG, HTML, JavaScript, CSS, external URLs, unsupported manifest keys, and path traversal are rejected. At most 16 packs load. Keep the original source folder if you want to retain editable source artwork.

## Version 2: full surface styling, fonts, and embedded images

Version 1 packs continue to work. Use `"schemaVersion": 2` for the following optional additions. They are declarative data, not executable extensions.

### Bundled fonts and defaults

```json
"fonts": [
  { "id": "body", "name": "My Interface", "file": "body.woff2", "monospace": false },
  { "id": "mono", "name": "My Terminal", "file": "mono.woff2", "monospace": true }
],
"appearance": {
  "interfaceFont": "local:body",
  "codeFont": "local:mono",
  "compactMode": false,
  "compactSessions": true,
  "reduceMotion": true
}
```

A pack can contain two WOFF/WOFF2 files, up to **256 KB each**, with a maximum declared expanded size of **8 MB**. Keep filenames to lowercase letters, digits, and hyphens followed by `.woff` or `.woff2`; IDs use the same characters without the extension. Include the fonts' redistribution licenses in `LICENSE`. Variable fonts can cover multiple weights in one file.

All installed pack fonts appear in Interface font; those marked `monospace` also appear in Code & terminal. Internally they are namespaced as `skin-font:<pack-id>:<font-id>`. Defaults refer to a pack-bundled font with `local:<font-id>` or use a built-in font ID. For example, `"appearance": { "interfaceFont": "roboto-flex" }` uses the app's offline Roboto Flex without embedding a font file. Angelcore's `jetbrains-mono` is also bundled. Creators supplying their own fonts still declare `fonts` plus `local:` references as above; the same size, type, namespace, and licensing rules apply. Fonts load locally through the browser's font parser, are cached for reuse, and fall back with a visible warning if loading fails. Removing a pack removes references to its fonts without changing operational settings.

The only supported `appearance` keys are `interfaceFont`, `codeFont`, `compactMode`, `compactSessions`, `reduceMotion`, `performanceMode`, `holyShitMode`, `persistence`, `promptWheel`, and `transcriptFade`. Unknown keys are rejected.

### Surface styles

```json
"styles": {
  "normal": {
    "global": { "controlRadius": 0, "surfaceRadius": 0, "padding": 10, "rowHeight": 30, "fontSize": 12 },
    "music": { "surface": "panel", "padding": 12 },
    "modelPicker": { "border": "borderStrong" },
    "tooltips": { "surfaceRadius": 0, "padding": 8 }
  },
  "compact": { "global": { "padding": 6, "rowHeight": 26, "fontSize": 11 } },
  "compactSessions": { "sidebar": { "rowHeight": 26, "controlRadius": 0 } }
}
```

`global` supplies fallbacks. Surface-specific values take precedence. Normal styles are overlaid with compact styles when Compact mode is on, then compact-session styles when Compact sessions is on. Component-base styles are inherited. The newer Start, execution rail, picker and attachment entries below override their own base design directly rather than taking the generic `global` fallback. Packs that omit them still work.

| Entry | UI covered |
| --- | --- |
| `shell`, `sidebar` | Workspace chrome, navigation, project/session rows, compact sessions |
| `conversation`, `composer`, `queue` | Transcript, input, tools menu, queued/held messages |
| `home`, `contextRail`, `contextPicker` | Start prompt and recovery controls, execution metadata below Start/chat input, shared portal pickers |
| `attachments` | Draft image chips and message image tiles |
| `questionnaire` | Current question card, answer options, and custom answer field |
| `tasks` | Personal tasks and the assistant’s progress strip |
| `agents` | Agent library/editor, teams, child sessions, controls, transcripts, workspace review dialog |
| `tools`, `activity`, `notifications` | Tool cards/output chrome, activity filters/timeline, toasts/notices/error banners |
| `context`, `resources` | Context metrics, token charts, resource groups and rows |
| `music` | Dock, transport, local/remote source input, populated playlist |
| `settings`, `dialogs` | Settings sections, selectors, general popovers/dialogs and confirmations |
| `modelPicker`, `tooltips` | Model/reasoning/provider pickers, the reasoning effort slider, options, app tooltips and native-title tooltips |
| `hyp3rc0d3` | The Hyp3rc0d3 chip beside the `Reasoning` disclosure |
| `files`, `changes` | File tree, preview chrome, review controls, Git rows |
| `browser` | Tab strip, new/close tab buttons, address field, Back/Forward/Reload, local-file/annotation/device controls; not the Chromium page itself |
| `learning`, `automations` | Memory library/review forms; `automations` remains a legacy pack key with no current UI target |

Allowed properties are `controlRadius` (0–12 px), `surfaceRadius` (0–16 px), `padding` (4–24 px), `rowHeight` (24–48 px minimum), `fontSize` (11–16 px base), `surface` (`canvas`, `panel`, `raised`), and `border` (`border`, `borderStrong`, `textSoft`). Colors always come from the selected palette. Controls and metadata retain their no-wrap/truncation rules; compact action labels may stay smaller than body text. Long messages, code, descriptions, and warnings remain readable rather than being forced onto one line.

The chat input groups the tools, dictation, prompt improvement, and send/stop actions separately from execution metadata. The metadata can truncate long names in the middle and wrap at narrow widths. Skins cannot remove actions, change Send into a different shape, or disable these layout protections.

### Start, execution controls, and pickers

Add these entries to a version 2 manifest. They work with each component base; the example changes the Start field without painting over its shared workspace backdrop. For an older app that predates these entries, omit them: older validators reject unknown surface names.

```json
"styles": {
  "normal": {
    "home": { "surface": "raised", "border": "borderStrong", "surfaceRadius": 12, "padding": 12, "fontSize": 14 },
    "contextRail": { "fontSize": 12, "rowHeight": 28, "controlRadius": 6 },
    "contextPicker": { "surface": "panel", "border": "borderStrong", "surfaceRadius": 12, "controlRadius": 6, "padding": 8, "rowHeight": 32, "fontSize": 12 },
    "attachments": { "surface": "panel", "border": "borderStrong", "surfaceRadius": 12, "controlRadius": 6 }
  },
  "compact": {
    "home": { "padding": 8, "surfaceRadius": 8 },
    "contextRail": { "rowHeight": 24, "fontSize": 11 },
    "contextPicker": { "padding": 6, "rowHeight": 28 },
    "attachments": { "surfaceRadius": 8 }
  }
}
```

- `home` styles `.execution-compose` (fill, outline, corner radius and padding), its prompt text (`fontSize`), and the recovery buttons in `.execution-notice` (`controlRadius`). `layout.contentWidth` sets the column cap. The Start mark, notices, review copy, backdrop, and Send keep their own presentation. `rowHeight` does not apply to the prompt.
- `contextRail` covers `.execution-rail` on Start and `.composer-session-context` in chat, including Work in, folder/branch, model, and access controls. Use `fontSize`, `rowHeight` (control minimum), `padding` (horizontal spacing, capped at narrow widths), and `controlRadius`. The rail has no separate background, border, or outer radius. Status colors and access warnings still come from the palette.
- `contextPicker` styles the shared `.context-picker` used by Work in (`.work-in-picker`), Start access/model (`.execution-settings-picker`), and chat branch, permission, and model/reasoning popovers. `padding` controls the row/search gutters, `rowHeight` the option minimums, and `controlRadius` the options and controls. `surface`, `border`, `surfaceRadius`, and `fontSize` apply to the popover. The pickers are portaled outside the rail; setting `contextRail` does not style them. Explicit `contextPicker` properties take precedence over `modelPicker` on shared model popovers. `modelPicker` still applies independently to the provider dialog.

### Prompt wheel and transcript

The floating wheel on the left follows the selected accent in every built-in skin. Hover a mark to preview a prompt, click to jump, or scrub with a drag or the mouse wheel. With keyboard focus, the arrow keys move one stop, Page Up and Page Down move five, and Home and End reach the ends of the conversation. A long reply with fewer than two prompts uses page stops. Reduced motion disables coasting and smooth jumps.

Version 2 packs can set these optional values inside `appearance`.

```json
{
  "promptWheel": { "color": "#b5c5c6", "spacing": 17, "thickness": 2 },
  "transcriptFade": 0.25
}
```

Omit `color` to follow the current accent. A fixed color takes six hex digits with a leading `#`. Spacing accepts 14–22 pixels, and thickness accepts 1–3 pixels, both whole numbers. `transcriptFade` sets the remaining message opacity behind the input, from 0.1 to 0.5. The transcript fades to zero at the bottom. The editor, session controls and wallpaper keep their own opacity.

### Effort and Persistence

Select a supported effort with the arrow keys or drag the slider. End selects Persistence when the chat is available. The final stop can run even on a model with no reasoning setting. The dropdown and slider use the same list. Only the current level is shown on the rail.

For a version 2 pack, put these options inside `appearance`. All are optional.

```json
{
  "persistence": {
    "pulse": "wave",
    "color": "#47c8ba",
    "periodMs": 3700
  }
}
```

- `wave` sends two crests toward the center of the whole rail. `dither` uses Angelcore's stationary pixel mask. `static` disables the animation.
- `color` accepts a six-digit hex color. Omit it for the palette-derived treatment.
- `periodMs` is an integer from 1,600 to 9,000. The default is 2,850.
- Preview a different treatment under **Settings → Skins → Persistence**. The personal override keeps the pack's color and timing. Reduced motion, forced colors and reduced effects take priority.

These choices only change the visual treatment. Starting work still requires the user to select [Persistence](persistence.md) and send an objective. Custom skins inherit the current component base. Only declared layout overrides replace its dimensions.

### Hyp3rc0d3 chip

Hyp3rc0d3 is a text button on the `Reasoning` row, immediately left of the slider/dropdown arrow. It reads as plain theme text while off; while on the glyphs carry a static hue ramp, so each theme tints the word with its own accent, success, warning and danger colours. There is no background panel and no animation. Turning it on does not change the reasoning level — every level works, and the slider stays where you put it.

Hooks: `.hyp3rc0d3-toggle` (`aria-pressed` reflects the state, `data-active` is present only while on, `disabled` when the next model has no reasoning or the host cannot change it). One property drives the look: `--hyp3rc0d3-ramp`, the gradient painted through the text, defaulting to `accent`, `accentHover`, `success`, `warning` and `danger`.

With reduced motion or **Visual effects** set to **Reduced** or **Minimal**, the word uses the solid palette accent. Nothing runs while the popover is closed.

Skins style it through the `hyp3rc0d3` surface entry: `padding` sets its hit area and `controlRadius` shapes the focus ring, while colours always come from the palette. Angelcore sets it in its interface type with tighter padding; M3 Expressive widens it.

### Questionnaire field

The questionnaire uses one `.question-card` at a time, anchored above the composer without moving the main input. Its scoped hooks are `.question-card-progress`, `.question-card-question`, `.question-card-options`, `.question-card-option`, `.question-card-custom` (the fourth-row input), and `.question-card-error`. Option buttons submit immediately; the custom field submits a nonempty answer with Enter. Long questions and choices wrap; excessive height scrolls inside the card. Keyboard focus and disabled states remain visible.

Use `styles.normal.questionnaire` to override global surface defaults for this field. Use `styles.compact.questionnaire` for Compact mode overrides. For example:

```json
"styles": {
  "normal": { "questionnaire": { "surface": "panel", "padding": 10, "controlRadius": 4 } },
  "compact": { "questionnaire": { "padding": 6, "rowHeight": 26 } }
}
```

The field inherits the active palette and interface font. The `questionnaire` surface supplies its `--surface-*` spacing, radius, row-height, background, and border variables, with global and theme fallbacks. These selectors document application-owned styling; packs still cannot inject arbitrary CSS.

### Image attachments

Pasted or attached images use draft chips in `.composer-attachments`; the chip grid wraps as available space changes. Images grouped in sent or received messages use `.chat-image-grid` with `.chat-image-trigger` tiles and a View badge. Set `attachments.surface`, `border`, and `surfaceRadius` to style both. `controlRadius` shapes the message badge and caps the thumbnail and remove-button corners in the draft; the preview image is clipped to the same inner radius. Draft-only controls are `padding` for chip inset, `rowHeight` for preview/action size, and `fontSize` for the clipped filename. Without a draft `surfaceRadius` override, `layout.controlRadius` continues to work. Tool-output image geometry and the full-size viewer are not affected.

### Embedded image

Instead of a separate image file, version 2 can contain raw PNG base64:

```json
"background": { "data": "<PNG base64, without a data: prefix>", "opacity": 0.1 }
```

Use `data` or `file`, not both. A source version-2 manifest can be up to **6 MB** to accommodate a **4 MB** PNG. Import validates and dithers the image, writes the processed `background.png`, and removes the base64 payload from the managed manifest. Export remains a portable folder. The user can override it with a personal image through Background settings. Normalized manifests and other text files remain limited to 32 KB; no remote image or font URLs are loaded.

Older app versions do not understand these v2 fields or per-skin overrides. Keep a settings backup before downgrading.

## Implementation boundary

- `src/shared/skins.ts`, `skinFonts.ts`, `skinStyles.ts`, `skinAppearance.ts`: versioned contracts, font IDs, surface styles, and effective preference resolution.
- `src/main/settings/SkinPackService.ts`: main-owned validation, copying, discovery, export, and removal.
- `src/main/settings/registerSkinIpc.ts`: native folder pickers behind the existing trusted-main-frame IPC guard. Renderer requests cannot supply filesystem paths.
- `src/renderer/skin.ts`: active identity, approved CSS variables, base selection, and bounded prepaint snapshot.
- `src/renderer/skins/`: typed component slots with Default/Angelcore/M3 Expressive implementations.
- `src/renderer/skins/surfaces.ts`: typed selector inventory for generic surface fallbacks. Start, execution controls, pickers, and attachments read their scoped tokens directly.
- `src/renderer/skins/NativeTitleTooltips.tsx`: styled hover/focus hints for owned native titles, restored on cleanup.
- `src/renderer/styles/skins/`: frame geometry, terminal components, whole-surface styling, and constrained pack overrides.

Feature components retain buttons, handlers, input refs, drafts, and scroll containers. Only presentation leaves change. Pack identity is separate from its component base, and palette identity remains separate from both. Full custom component code is intentionally unsupported in both versions.

The session/inspector headers share geometry, resize targets paint one separator, and plugin status occupies layout below the header. Pack settings cannot alter these invariants or session permissions.

## Personal dithered backgrounds

[Personal wallpaper](#personal-wallpaper) describes the seven effects, controls and local cache. On a new chat the image extends behind the window controls. An active session keeps its header, and the transcript fades behind the composer.

The visual regression journey captures populated queues/tasks, the Persistence slider, agent trees/previews, Context, Resources, model pickers, tooltips, music playlists, and browser chrome, including compact states and Memory-on narrow toolbars. Browser tests also check that the page's own font and background are unchanged. Local-file history can still revisit an expired page capability; this pre-existing browser limitation is separate from the skin and its security policy is not relaxed here.

See [Angelcore coverage and screenshot gallery](angelcore-coverage.md) for the exercised surfaces and exact checks.

Native macOS/Linux integration uses the normal cross-platform CI matrix. Simulated platform layout attributes on Windows are not native verification.
