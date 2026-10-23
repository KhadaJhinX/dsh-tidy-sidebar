# dsh-tidy-sidebar · 侧栏收纳

A DSH plugin that makes the left sidebar column yours: **drag the rows into the order you want**, **file the rows you rarely touch into a 更多 bucket**, and **keep that arrangement in sync between the desktop app and your phone**.

![sidebar](https://img.shields.io/badge/DSH-%E2%89%A50.2.1--rc.2-blue) ![license](https://img.shields.io/badge/license-MIT-green)

## What it does

- **Drag to reorder.** Grab 插件 / Purge / 记忆系统 / … and drop it above or below another row. A 2px line shows exactly where it will land.
- **更多 bucket.** Drop a row onto 更多 and it moves inside; the row disappears from the column and a 更多 entry takes its place. Click 更多 to expand the bucket in place (the label turns to 收起), click again to close. Drop a filed row back onto an ordinary row to take it out.
- **Newest filed row goes on top** of the bucket, so the thing you just put away is the first thing you see when you open it.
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

Then **restart DSH** — the host half of a plugin is loaded at boot (only the browser bundle hot-reloads).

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

The built-in sidebar row is re-enabled automatically, because this package's patch layer disappears with it.

## Compatibility

The plugin ships a build of the sidebar column taken from DSH `0.2.1-rc.2`, with the arrangement logic added and nothing else changed. A DSH release that changes the sidebar's internal slot or prop contracts may need a matching build of this plugin — if the column ever looks wrong after an update, remove the plugin and the built-in column comes back.

## How it works

| Piece | File | Role |
| --- | --- | --- |
| Host half | `lib/index.js` | Two routes under `/tidy-sidebar`: `prefs` (GET/POST the arrangement) and `watch` (a suspended GET that answers when the arrangement changes). Writes go through a temp file and `rename`, so a half-written file is never read. |
| Browser half | `lib/client.js` | The sidebar column: same markup as the built-in one, plus pointer/hover drag handling, the 更多 bucket, and the sync loop. |
| Patch layer | `cordis.patch.yml` | Switches the built-in `ui-sidebar` row off and mounts this one. |

The arrangement is `{"order": [...ids], "folded": [...ids], "open": false}` — the row order, the rows inside 更多, and whether the bucket is open. Unknown ids are ignored, so a plugin you uninstall simply drops out of the arrangement.

## Storage

`$DSH_HOME/tidy-sidebar/panel-prefs.json` (default `~/.dsh/tidy-sidebar/panel-prefs.json`). If that file does not exist yet, the plugin reads the arrangement left by the pre-package patch at `$DSH_HOME/sidebar-nav/panel-prefs.json` once, so upgrading keeps your order.

## License

MIT. The bundled sidebar build is derived from DSH `@deepseek-ai/dsh-client-ui-sidebar` (MIT, © DeepSeek).
