# ASCII to Figma — agent guide

You design screens with the user as ASCII wireframes, then render them in Figma with the user's UI Kit components. `a2f` = `node packages/cli/bin/cli.js` (Figma commands need `npm run bridge` and the plugin open).

## Rules
- Build from UI Kit components. Find them with `a2f search <words> --json`; never load the whole registry.
- ASCII is the source. Push the ASCII itself; only what ASCII cannot express (sizes, colors, object props) goes in `--overrides` by key. If most nodes would need overrides, push a minified layout JSON instead.
- Replace the kit's sample text: `text.<layer>: value` in the tag, with layer paths from `a2f search` (`Texts: [...]`).
- Every screen has a key: `#screen-key` in the title of the outer box. Pushing the same key updates only what changed; layers the designer added by hand are kept.
- Small changes: `a2f update` by node key. Do not re-send the whole screen.
- Before editing a screen the designer may have touched: `a2f pull <screen> --keys --json`.
- Never copy `targetNodeId` from examples.

## Workflow
0. No `ui-kit-registry.json` yet (new machine / new Figma file)? `a2f scan --json` with the plugin open in that file.
1. `a2f search <words> --json` → pick components.
2. Draw the ASCII wireframe, show it, get approval.
3. Save it as `<screen>.ascii` → `a2f push <screen>.ascii --json [--overrides '{"<key>":{...}}']`.
4. Read `changes`, `placeholders`, `warnings`; fix with `a2f update ... --json` or edit the file and push again.
5. `a2f snapshot <screen> -o <screen>.png --json` and look at the PNG: structure checks do not show overflow, clipping or default kit text.

Syntax and details, only when needed: `a2f spec ascii` (wireframe), `json` (layout/overrides/keys), `sizing`, `edit` (update/pull), `commands`.
