# ASCII to Figma — agent reference

Load one section at a time: `a2f spec ascii | json | sizing | edit | commands` (`a2f` = `node packages/cli/bin/cli.js`).

## ascii · Wireframe syntax

- Component tag: `[Component: Prop: Value | Prop: Value]`. A bare value is the label: `[Button: Save]`.
- Key: `[Card#order-1001: Title: Order 1001]` (letters, digits, `_ - .`). Give keys to repeated items (cards, rows) that may be inserted, removed or reordered.
- Plain text outside tags becomes a TEXT node.
- Items on the same line form a row. 8+ spaces between them push them apart; items of similar width become equal columns.
- Boxes become containers. Title and `#key` in the top edge are optional; keep a space around the title:

```text
+-- Orders #orders ----------------------------------------------------+
| [Navbar: BrandName: ShopAdmin]                                       |
| +-- Pending #pending -----------------+  +-- Filters #filters -----+ |
| | [Card#o1001: Title: Order 1001]     |  | Status                  | |
| | [Card#o1002: Title: Order 1002]     |  | [Button: Label: Filter] | |
| +-------------------------------------+  +-------------------------+ |
+----------------------------------------------------------------------+
```

- The outer box around everything is the screen: its title is the screen name, its `#key` the screen key.
- Side-by-side boxes form a row: similar widths share it equally, otherwise the widest fills and the others keep their width.
- An untitled box around a single item is only a frame (no container is created).
- Keep box edges aligned. Up to 2 columns off is tolerated (with a warning); more breaks the box. Same-length text edits keep alignment.
- Icons are not tags: use the `icon` property (`icon: add`). A label starting with `+` gets the `add` icon.
- Text inside a component that no prop exposes: `text.<layer>: value`, e.g. `[Page header#head: Search: false | text.Title: Đơn hàng | text.Caption: 12 đơn mới]`. `a2f search` lists each component's layers as `Texts: [Title="Table header", …]`; use those paths exactly (`Header/Title` when a name repeats, `Text@2` for the 2nd of identical ones). Set every visible text the screen needs, otherwise the kit's sample text stays.
- ASCII carries structure, component names, string/number/boolean props and keys. Sizes, colors, gaps and object/array props go in overrides (see `json`).

## json · Layout JSON and overrides

Schema v2.0 (what `compile` produces and `pull --format json` returns):

```json
{"version":"2.0","screen":{"name":"Orders","key":"orders","width":1440,"height":960,"bg":"#F8FAFC","layoutMode":"VERTICAL"},
 "layout":{"type":"SCREEN","direction":"VERTICAL","padding":[32,40,32,40],"gap":16,"children":[
   {"componentName":"Navbar","properties":{"BrandName":"ShopAdmin"},"sizing":{"horizontal":"FILL"}},
   {"type":"ROW","gap":16,"children":[{"componentName":"Card","key":"o1001","properties":{"Title":"Order 1001"}}]}]}}
```

- Containers: `type` CONTAINER | ROW | COLUMN, `name`, `key`, `direction`, `gap`, `padding` [top,right,bottom,left], `alignItems` START|CENTER|END|BASELINE|STRETCH, `justifyContent` START|CENTER|END|SPACE_BETWEEN, `bg`, `cornerRadius` (n, or `[tl, tr, br, bl]` e.g. a bottom sheet `[16,16,0,0]`), `strokeColor` (+ `strokeWeight`), `shadow` (`{x,y,blur,spread?,color:"#RRGGBBAA"}`, one drop shadow), `clipsContent` (default: only containers with `cornerRadius` clip, so kit cards' outside borders/shadows are not cut), `sizing`, `children`.
- Components: `componentName` (exact UI Kit name), `key`, `nodeId` (only for duplicated names), `properties` (props and variants, e.g. `{"Size":"Large","Label":"Save"}`), `sizing`, `texts` (`{"<layer path>": "text"}`, see `ascii`), `tint` (recolor an icon: `"#F59E0B"`), `name` (layer name, e.g. so a component's text paths read `Company/Label`), `isFallback: true` (plugin placeholder on purpose).
- Text: `type: "TEXT"`, `text`, `textStyle` (a Text Style of the file, e.g. `"Caption large/Medium"` — see `a2f styles`; it sets font, size, line height, so `fontSize`/`fontWeight` are then ignored), or `fontSize`, `fontWeight`; `color`, `textAlign`. Raw texts whose font/weight/size exactly match a Text Style are linked to it after each push; the others are reported (`screen.linkTextStyles: false` turns this off).
- Colors: `#RRGGBB`, or `#RRGGBBAA` for a translucent fill (dim overlay behind a sheet).
- `"position": "ABSOLUTE"` + `x`, `y` (and FIXED sizing): the node floats over its auto-layout parent — e.g. a dim layer with a sheet over the screen content.
- Reusable parts (header, card… repeated on many screens): push a board — `"screen": {"type": "SECTION", …}` makes it a Figma Section (children FIXED width, stacked with the layout's padding/gap; existing ones stay where the designer moved them; a frame board converts in place, keeping its components) — whose containers have `"component": true` and a `name` (`"QLBT/Header"`) — they become main components, updated in place on every push; a component that has instances is never deleted. Inside one, `"toggle": "Cảnh báo"` (or `{"name": "…", "default": false}`) binds a layer's visibility to a boolean property. Give text layers a `name` (their `text.<name>` path). Then `a2f scan --scope page --merge` and use them like kit components: `[QLBT/Thẻ bản tin#n1: Cảnh báo: false | text.Title: …]`.
- Keys without an explicit `key` are derived: `c.<component-slug>.<n>`, `f.<name-slug>.<n>` (`f.<n>` unnamed), `t.<n>` — counted among siblings. `pull --keys` / `preview --keys` show them all.
- Overrides (`push --overrides`, `compile --overrides`): `{"<key or key path>": {partial node}, "@screen": {partial screen}, "@layout": {root padding/gap/align}}`. Mobile screen: `"@screen": {"width": 393, "height": "HUG"}` (as tall as its content), `"@layout": {"padding": 0, "gap": 0}`. A key path may be its end (`pending/o1001`). `null` removes a field; objects merge; arrays replace; `children` cannot be overridden.
- Schema v1.0 (absolute): `screen.layoutMode: "NONE"` and a flat `instances` list with `x`, `y`, `width`, `height`.

## sizing · Sizing rules

- `sizing`: `{"horizontal": FIXED|HUG|FILL, "vertical": ..., "width": n, "height": n}`. FIXED needs the size.
- FILL needs room from the parent on that axis: the parent must be FILL or FIXED there. A HUG parent with a FILL child on its main axis is a conflict (warned).
- Cross axis: FILL inside a HUG parent works only if a sibling is HUG/FIXED (it defines the size).
- `alignItems: "STRETCH"` gives FILL on the cross axis to children without explicit sizing.
- Containers default to HUG; components keep their natural size unless sized.

## edit · Editing existing screens

- Same screen key → only differences are applied: kept nodes keep their id, comments and prototype links; new nodes are inserted; nodes removed from the layout are deleted (not with `"mode":"patch"`); changing `componentName` swaps the instance; props removed from the layout go back to the component default. Layers the designer added by hand are always kept.
- Small change → `a2f update <screen> <nodeKey> Prop=Value text.<layer>=Chữ [--text T] [--patch '{"sizing":{...}}']`, or several nodes: `--set '[{"key":"o1001","properties":{"Title":"X"},"texts":{"Caption":"Y"}},{"key":"t.0","text":"Z"}]'`. `"texts":{"<layer>":null}` puts the component's own text back; texts removed from a pushed layout do too. `a2f texts <screen> <nodeKey>` lists the layers of a placed component. The patch is applied on top of the node's current state in Figma, so the designer's other changes stay.
- The designer may have edited the screen: start from `a2f pull <screen> --keys` (ASCII with every key) or `--format json`.
- Screens are matched by key, then by exact name among screens this tool created. A hand-made frame is replaced only when targeted explicitly (`screen.targetNodeId` or `"target":"selection"`); never copy `targetNodeId` from examples.

## commands · CLI

Add `--json` for one line of JSON; exit code 1 when `ok` is false.

With several plugins open (the Design System file and the file that uses it) every Figma command needs `--file <name>` (or `A2F_FILE`; a part of the name is enough), otherwise the bridge refuses it and nothing is built anywhere. `a2f files` lists the open ones.

| Command | Returns |
| --- | --- |
| `scan [--scope all\|page\|selection] [--merge]` | `{ok, components, pages, file, warnings, merged}` — scans the file open in the plugin into `./ui-kit-registry.json`; run it first. `--merge` keeps the registry and adds/replaces what was scanned (a board of local components) |
| `search <words> [--limit N] [--icons]` | registry lines of matching components |
| `styles [words]` | Text Styles of the file (`name · font size/line-height`), names for `"textStyle"` |
| `push <file.ascii\|file.json\|-> [--overrides JSON\|file] [--key k] [--name n] [--no-wait]` | `{ok, screen, changes, components, placeholders, warnings}` |
| `update <screen> <nodeKey> Prop=Value ... [--text T] [--patch JSON]` / `--set JSON` | same as push, plus `notFound` |
| `pull [screen\|nodeId] [--keys] [--format json] [-o file]` | `{ok, screen, ascii \| layout, jsonOnly, warnings}` |
| `snapshot [screen\|nodeId] [-o file.png] [--scale N]` | `{ok, screen, file, width, height}` — PNG to look at the rendered screen |
| `colors [screen\|nodeId] [--link]` | `{ok, screen, report:{uiRawCount, boundVarLayersCount, styledLayersCount, …}, linked?}` — how many layers still carry a raw color; `--link` links them to the library Paint Styles (a push already does it; use it on hand-made frames) |
| `files` | `{ok, files:[name]}` — Figma files that have the plugin open (the names for `--file`) |
| `tokens [-o file] [--pages "A,B"] [--no-survey]` | `{ok, file, variables, textStyles, paintStyles, effectStyles, fonts, pages}` — design tokens of the open file into `./ui-kit-tokens.json`: Variables (every mode, aliases resolved), Paint/Text/Effect/Grid Styles, missing fonts, and per page a survey of the colors, radii, gaps, paddings, shadows and type actually used (for a DS drawn as swatches instead of Variables) |
| `inspect [nodeId] [--depth N] [--detail]` | `{editor, api, node}` — describes any node (no id = the selection). `--detail` adds how it looks: fills / strokes with their Style or Variable, radius, auto layout, shadow, text style, instance props — to learn a design language from finished screens |
| `text-styles <styles.json>` | `{ok, created, updated, errors}` — creates / updates local Text Styles of the open file from `[{name, family, style, size, lineHeight, letterSpacing?}]` (a file that cannot edit its library's styles can carry its own font) |
| `move <positions.json>` | `{ok, moved, missing}` — moves screens on the canvas by key, `[{key, x, y}]` (no rebuild) |
| `remove <nodeId>` | `{ok, removed:{id,name,type}}` — deletes one loose top-level node of the page (leftover of a failed build); refuses a node inside a frame, or one whose main components still have instances elsewhere |
| `link <links.json\|JSON>` | `{ok, links, hyperlinks, starts, cleared, missing}` — prototype interactions `[{screen, node\|nodeId, to, trigger?}]`. `screen` / `to` may be the node id (`160:15229`) of a top-level frame a2f did not build; `nodeId` is an exact layer, also inside an instance. Links only reach frames of the same page |
| `texts <screen> <nodeKey>` | `{ok, texts:[{path,text,hidden}]}` — text layers of a placed component |
| `screens [delete <key>]` | `{ok, screens:[{key,name,page}]}` |
| `compile <file.ascii> [--overrides] [-o]` / `preview <file.json> [--keys]` / `validate <file.json>` | offline |

`-r <registry.json>` selects the registry (default `./ui-kit-registry.json`; `search`, `compile` and ASCII `push` fail without one). `jsonOnly` lists what the ASCII view leaves out.
