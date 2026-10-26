# dsh-tidy-sidebar · 侧栏收纳

A DSH plugin that makes the left sidebar column yours: **drag the rows into the order you want**, **file the rows you rarely touch into a 更多 bucket**, and **keep that arrangement in sync between the desktop app and your phone**.

![sidebar](https://img.shields.io/badge/DSH-%E2%89%A50.2.1--rc.2-blue) ![license](https://img.shields.io/badge/license-MIT-green)

## What it does

- **Drag to reorder.** Grab 插件 / Purge / 记忆系统 / … and drop it above or below another row. The row you are aiming at takes an inset line, drawn the same way in the column and inside the dropdown.
- **更多 bucket.** Drop a row onto 更多 and it moves inside; the row stops showing in the column. Clicking 更多 opens **the column's own dropdown**, and the plugin simply puts the filed rows above the column's own items, in bucket order — the column's own items (浏览更多插件, 创建你的插件, …) stay right below, none of them hidden. The filed rows can be dragged and reordered like ordinary ones; drop one onto an ordinary row to take it back out. The dropdown's own items are never touched: they stay at the bottom of the dropdown, cannot be dragged, and show no drop mark of their own — dropping onto them files the row into the bucket, right above them.
- **The dropdown wins over a mobile drawer.** On a phone the column becomes a drawer that the mobile shell lifts above every normal layer. The dropdown is raised with it, so 更多 opens on top of the drawer instead of behind it.
- **更多 always sits last.** It is only a drop target and never takes part in the order, so no row ends up under it — and it cannot be dragged itself. The same holds for the dropdown's own items below the filed rows: the bucket is always the last thing in the column, and its own actions are always the last thing in the dropdown.
- **A filed row goes to the bottom of the bucket.** The rows already filed keep their places and the newest one joins last, so the bucket reads in the order you filed things and the column's own actions always stay at the very bottom. Drag a filed row over another filed row to change that order.
- **One arrangement across devices.** The order is stored on the Host (`$DSH_HOME/tidy-sidebar/panel-prefs.json`), not in page storage. Reorder on the desktop and your phone — connected through dsh-pocket, LAN or tunnel — follows within a moment, and the other way round. A change made on either side arrives without a refresh.
- **Touch drag on the phone.** Long-press a row for ~0.3s to start dragging; a quick swipe still scrolls.
- **Costs nothing when idle.** Each open page holds one suspended request to the Host; the Host answers only when the arrangement actually changes. No polling loop.

## Install

```bash
dsh plugin --profile desktop add git+https://gitee.com/KhadaJhinX/dsh-tidy-sidebar.git
```

or from a local checkout:

```bash
dsh plugin --profile desktop add file:/path/to/dsh-tidy-sidebar
```

Swap `desktop` for whatever profile you boot (`web`, `tui`, …).

Then **restart DSH** — the host half of a plugin is loaded at boot (only the browser bundle hot-reloads). From 0.1.5 on, later *updates* through the plugin market need no restart: the market still says "restart to apply" (it judges by the host half, which a plugin cannot change that line), but this plugin's host half watches `lib/client.js` on disk, and when a newer build lands it shows a small notice with a 刷新 button in the corner — one click applies it, nothing reloads behind your back — so that notice can be ignored. From 0.2.3 the page also compares the version it was built for with the one the Host reports as installed, so the notice appears even if the file watch misses a replacement. (Updating *to* 0.1.5 itself still needs one restart, because that is the release which swaps in the half doing the watching.)

## Updating

For a `git+https://` install on a non-GitHub host the market compares the **commit** recorded in the profile lockfile against the remote `HEAD`, so any push to `master` shows up as an update (its cache is 30 minutes). The version number is not what triggers it — but bumping it keeps releases readable and is what a registry or GitHub install compares, so one command does the whole ritual:

```bash
npm run release          # 0.1.1 -> 0.1.2: bump, run the tests, commit, tag, push
npm run release -- 0.2.0 # explicit version
```

## Uninstall

```bash
dsh plugin --profile desktop remove dsh-tidy-sidebar
```

The built-in column keeps running the whole time — this plugin only decorates it — so removing the plugin leaves you with the plain sidebar and nothing to repair.

Disabling it in the market behaves the same way: once the host half's routes disappear, the decorator tears itself down within a few seconds (clearing the inline `order`, `display`, the drag attribute and the injected stylesheet), with no restart and no page reload. If the column looks unchanged after disabling, the disable did not persist — check the `disabled` list in `.dsh-market/state.json`.

## Compatibility

The plugin does not build a column of its own: it finds the one the built-in sidebar renders and decorates it in place. Rows are matched by the stable tail of their css-module class names (`panelList`, `panelRow`, `panelTitle`, `panelGlyph`), and ordering uses flex `order` plus `display: none` for filed rows, so no DOM node is ever moved and React never has to know. If a DSH release renames those classes the decoration simply does not attach and you get the ordinary sidebar — nothing breaks, nothing to uninstall. The dropdown is recognised the same way, through `moreAnchor`, `moreMenu`, `itemWrap`, `itemIcon` and `itemLabel`; a release that renames those only costs you the bucket, never a hidden row.

## How it works

| Piece | File | Role |
| --- | --- | --- |
| Host half | `lib/index.js` | Two routes under `/tidy-sidebar`: `prefs` (GET/POST the arrangement) and `watch` (a suspended GET that answers when the arrangement changes). Writes go through a temp file and `rename`, so a half-written file is never read. |
| Browser half | `lib/client.js` | The decorator: tags each row with its panel id, applies the arrangement, mirrors the filed rows into the column's own dropdown, and owns the drag, touch and sync behaviour. |
| Patch layer | `cordis.patch.yml` | A plain `insert` of this package. The built-in `ui-sidebar` row stays enabled, which is what keeps other plugins' sidebar rows — the market's, for one — alive across a reload of this bundle. |

The arrangement is `{"order": [...ids], "folded": [...ids], "items": [...ids]}` — the row order, the rows inside 更多, and the order of the dropdown's own items. Whether the dropdown is open belongs to the column, so the plugin does not store it. Unknown ids are ignored, so a plugin you uninstall simply drops out of the arrangement.

## Storage

`$DSH_HOME/tidy-sidebar/panel-prefs.json` (default `~/.dsh/tidy-sidebar/panel-prefs.json`). Delete it to fall back to the built-in order.

## License

MIT. The bundled sidebar build is derived from DSH `@deepseek-ai/dsh-client-ui-sidebar` (MIT, © DeepSeek).
