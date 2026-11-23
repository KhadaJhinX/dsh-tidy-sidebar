# dsh-tidy-sidebar · 侧栏收纳

A DSH plugin that makes the left sidebar column yours: **drag the rows into the order you want**, **file the rows you rarely touch into a 更多 bucket**, and **keep that arrangement in sync between the desktop app and your phone**.

![sidebar](https://img.shields.io/badge/DSH-%E2%89%A50.2.1--rc.2-blue) ![license](https://img.shields.io/badge/license-MIT-green)

## What it does

- **Drag to reorder.** Grab 插件 / Purge / 记忆系统 / … and drop it above or below another row. The row you are aiming at takes an inset line, drawn the same way in the column and inside the dropdown.
- **更多 bucket.** Drop a row onto 更多 and it moves inside; the row stops showing in the column. Clicking 更多 opens **the column's own dropdown**, and the plugin puts the filed rows above the column's own items, in bucket order. The filed rows can be dragged and reordered like ordinary ones; drop one onto an ordinary row to take it back out — and when the column has no ordinary row left, drop it on the empty space above 更多, which puts it back at the end of the list. The dropdown's own items (浏览更多插件, 创建你的插件) are never touched: they stay at the bottom of the dropdown, cannot be dragged; dropping onto them files the row into the bucket, right above them. Filing washes 更多 and the dropdown and rings them in the business colour, so the drop reads as accepted; the mark paints the surface only, so the labels keep the colour they have outside the gesture.
- **One way into 更多.** A newer Host draws a pin on every row, and a pin inside the dropdown for the rows it filed. That is a second rule for what a drag already does, so both are hidden: only dragging files a row and only dragging takes it out. A filed row keeps its place in the bucket and can still be rearranged by dragging inside the dropdown.
- **The dropdown wins over a mobile drawer.** On a phone the column becomes a drawer that the mobile shell lifts above every normal layer. The dropdown is raised with it, so 更多 opens on top of the drawer instead of behind it.
- **更多 always sits last.** It is only a drop target and never takes part in the order, so no row ends up under it — and it cannot be dragged itself.
- **A filed row goes to the bottom of the bucket.** The rows already filed keep their places and the newest one joins last, so the bucket reads in the order you filed things. Drag a filed row over another filed row to change that order.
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

Then **restart DSH** — the host half of a plugin is loaded at boot (only the browser bundle hot-reloads). Later *updates* through the plugin market need no restart: the market still says "restart to apply" (it judges by the host half, which a plugin cannot change that line), but the browser half is a plain bundle that the market replaces on disk, so a page reload picks it up. Update, reload the page, done.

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
| Head rows | `lib/index.js` | Pushed into every page through `webserver/index-inject`: a style that holds the column's rows out of the first paint (`[data-tidy-boot] [class*="panelList"]>*{visibility:hidden}`) and a script that sets `data-tidy-boot` on `<html>` and drops it again after 1200ms. The browser half clears it as soon as it has arranged the column, so the Host's order is never painted first. |
| Patch layer | `cordis.patch.yml` | A plain `insert` of this package. The built-in `ui-sidebar` row stays enabled, which is what keeps other plugins' sidebar rows — the market's, for one — alive across a reload of this bundle. |

The browser half does not poll. A `MutationObserver` on the document reports the column the moment React draws it — in that same task, before the browser paints — so the rows are already arranged when they become visible. A row React re-renders arrives as a bare node with no id and no `order`; one unranked row is what tells the decorator to draw the column again, which is also why a replaced node cannot keep a stale order.

The arrangement is `{"order": [...ids], "folded": [...ids]}` — the row order and the rows inside 更多. Whether the dropdown is open belongs to the column, so the plugin does not store it. Unknown ids are ignored, so a plugin you uninstall simply drops out of the arrangement.

## Storage

`$DSH_HOME/tidy-sidebar/panel-prefs.json` (default `~/.dsh/tidy-sidebar/panel-prefs.json`). Delete it to fall back to the built-in order.

## License

MIT. The bundled sidebar build is derived from DSH `@deepseek-ai/dsh-client-ui-sidebar` (MIT, © DeepSeek).
