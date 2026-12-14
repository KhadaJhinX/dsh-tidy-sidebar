# Changelog

## 0.3.39 — 2026-12-14

- The dropdown row's halves are found by shape instead of by name, so a release that renames them no longer needs a release of this plugin. 0.3.37 matched `itemIcon` / `itemLabel` *and* `entryIcon` / `entryTitle` on their stable suffix; DSH 0.3.0-rc.1 moved the dropdown out of the sidebar bundle into `@deepseek-ai/dsh-client-ui-primitives` and dropped the `entry*` spelling entirely, so half of that list was dead weight and the list could never name the next rename. A mirror now reads the icon from the sample's first child and the label from the deepest last descendant — an icon, then a label, sometimes inside a flex parent that reserves room for the pin, which is the shape every release has kept. The old names are still matched, but only as a fallback for a release that nests the halves somewhere unexpected.
- The label lookup reached the wrong element on the shipped column. The column wraps its label in a flex parent (`entryName` / `itemName`), so "the sample's last child" was that wrapper, not the label: copying its class would have styled a mirror's text with the wrapper's class and left the label bare. Reading through the wrapper is what the name match had been quietly doing, and the shape check now does it on its own.
- Tests: the rename fixture no longer spells any shipped class name, so a mirror that still matched names would find nothing and fail. Two new cases cover the shipped nesting — the label is reached through its wrapper, the wrapper's class never lands on the mirror, and a label-only row still yields its text.

## 0.3.37 — 2026-11-19

- The dropdown row's icon and label class names moved in DSH 0.2.2-rc.5: a filed row is now drawn as a panel entry, so its icon is `entryIcon` and its text `entryTitle` instead of `itemIcon` / `itemLabel`. A mirror borrows whatever the column itself draws, and both names are matched on their stable suffix, so the same build styles filed rows on either Host and nothing changes on the older one.

## 0.3.38 — 2026-11-23

- The column used to move on every page load, and again each time the plugin was switched back on: it was painted in the Host's order, then re-ordered, and sometimes re-ordered a second time when the Host's copy of the arrangement arrived. It is now held out of the first paint and revealed already arranged. The Host half injects the hold into every page's `<head>` — a style that hides the column's rows while `[data-tidy-boot]` is set, and a script that sets that attribute before the page draws and drops it again after 1200ms as a fallback; the browser half clears it the moment it has actually arranged the column, and also on teardown.
- The first arrangement is drawn once. It waits for the Host's copy (400ms at most) before ranking anything, so a page that reaches the Host a moment later no longer draws one order and then another.
- The 400ms re-scan is gone. A `MutationObserver` reports the column the moment React draws it — in the same task, before the browser paints — so the rows are arranged as they appear rather than up to 400ms later, which was the jump left over from the old scan and the reason a freshly enabled plugin shuffled twice.
- What triggers a redraw is now the nodes themselves. React hands back a bare row on every re-render: no id, no `order`. One unranked row is enough to draw the column again, so a replaced node can no longer keep the order it used to have — the old signature counted rows and could not see a replacement.
- The bucket's mirror pass is skipped when the dropdown has not been re-rendered, so mutations elsewhere in the page no longer rebuild every mirror for nothing.
- Tests: the stand-in document reports mutations the way a browser does, and new cases cover a re-drawn column arranged in a single delivery, a replaced row ranked again, one mirror per filed row across a re-render, the hold surviving until the first arrangement and being released after it, and the 1200ms fallback that shows a column nothing ever arranged.

## 0.3.36 — 2026-11-16

- Dragging is the one way into and out of 更多. A row dropped on 更多 files at the top of the bucket; a filed row dropped on an ordinary row comes back at that spot, and one dropped on the column's empty space comes back at the end — the only way out once every row has been filed. The Host's own pin is hidden, so filing has one mechanism instead of two that disagree.
- A newer Host draws a pin on every column row, and an entry per filed row inside the dropdown. This plugin used to draw a mirror of that row one line above the Host's entry, without the pin, so a pinned row looked like it had lost its button. With the pin hidden the mirror is the only copy, and it keeps the row's icon, its label and its drag handle.
- A drop into the bucket washes 更多 and the dropdown in the hover surface and rings them in the business colour. It is paint on the surface only: the labels keep the colour they have outside the gesture, and the mark is gone the moment the gesture ends.
- The bucket row is never read as a panel row. The Host lists panels it does not always render, so rows and panels do not always line up; matching the bucket row by position gave it a panel id, and when that id was filed it hid 更多 itself with no way back.
- Marks are swept off both surfaces by class before every change: a row the Host re-renders is a different node, and the old one kept its mark — which is how two drop lines, or a row left faded, survived a gesture.
- The arrangement (order + folded) is written by the host half and watched by every open page, so a desktop window and a phone share one sidebar; a page adopts the Host's copy and uploads its own only once.

## 0.3.17 — 2026-11-15

- Dropping a row on 更多 missed the bucket whenever the pointer landed a few pixels high or the dropdown was already open: the drop resolved to whatever ordinary row (or dropdown mirror) sat under the edge, so the row was re-ordered — it looked like it jumped **up** the column instead of being put away. The bucket now claims a zone around its 更多 row plus the whole open dropdown: any drag that starts in the column and ends there files the row at the top of the bucket. A drag that starts inside the dropdown still re-orders the bucket, so the two gestures stay distinct.

## 0.3.16 — 2026-11-15

- A row dropped on 更多 now joins the **top** of the bucket instead of the bottom: what you just put away is the first thing offered when you open the dropdown again, which is where you look right after filing it. The column's own actions stay last either way, and dropping on a row inside the bucket still re-orders it.

## 0.3.15 — 2026-11-15

- The column a newer Host renders wraps every panel row in a flex child (`panelEntry`), and the row scan only ever looked at the column's direct children - so it found no rows at all. Everything downstream broke at once: no row was marked draggable (the sidebar could not be dragged), `order`/`display` were written onto an element that is not the flex child (filed rows stayed in the column), and a dropdown mirror had no row to read its label from, so 更多 listed ids such as `xmanrui-dsh-im` and `dsh-context` instead of the names the column shows. Rows are now resolved through a wrapper, the arrangement is written onto the flex child that actually holds the row, and a mirror falls back to the row's title text when the row carries no `aria-label`. A flat column behaves exactly as before; `test/render.test.mjs` covers the wrapped layout.

## 0.3.14 — 2026-11-06

- A filed row's icon now keeps its own ids when it rides in the dropdown. An inline SVG's ids are document-global, so the copy collided with the row it stood in for - still in the column, only hidden - and url(#id) resolved into that hidden subtree; a mask that resolves there stops clipping, so an icon painted from a full-viewBox rect came out as one solid block (上下文洞察's sheet glyph did exactly that). The mirror renames every id it copies and every reference to one, so a mask, gradient, clip path or filter keeps resolving to the icon it belongs to.

## 0.3.13 — 2026-10-26

- Housekeeping for the final cut, with no behaviour change: the label bookkeeping that nothing ever read is gone, the sync branch that decided ownership of the arrangement in two places now states it once, and the bundle body is indented like the factory it lives in. The README no longer describes the dropdown's own actions as draggable — they are not, and dropping onto them files a row into the bucket.

## 0.3.12 — 2026-10-26

- On a phone, 更多 no longer opens behind the sidebar drawer. The mobile shell turns the column into a drawer and lifts it above every normal layer (dsh-pocket puts it at z-index 1200), which left the dropdown — portalled to the page at 1100 — painted behind the drawer, with only a sliver showing past its edge. The dropdown is lifted to 1300, still below the fixed banners and toasts that must stay on top. Nothing changes on the desktop, where the drawer never exists.

## 0.3.10 — 2026-10-26

- A row filed into 更多 joins the bottom of the bucket instead of the top, so what you filed last is the last thing listed above the dropdown's own actions (浏览更多插件, 创建你的插件), which still close the list.

## 0.3.8 — 2026-10-25

- The retry cadence for the held connection is 1 s instead of 1.2 s, so a page whose held request could not be opened still picks up a change made elsewhere within about a second.

## 0.3.7 — 2026-10-25

- The dropdown's own actions (浏览更多插件, 创建你的插件) stay at the bottom and can no longer be dragged, so 更多 is always the last thing in the column and its own actions are always the last thing in the dropdown; dropping onto them files the row into the bucket. The drop mark is now the same inset line everywhere — the column, the dropdown and the 更多 row itself — and the row you picked up fades on a touch drag too. An arrangement emptied on the Host is obeyed instead of being refilled, a page shown again fetches what it missed, and a change made in another tab of the same browser arrives at once.

## 0.3.6 — 2026-10-25

- The column's own dropdown actions now move: the dropdown draws plain copies of them that this plugin owns, so a drag is never cancelled by the column re-rendering the item under the pointer, and pressing a copy presses the item it stands for so navigation is unchanged.

## 0.3.5 — 2026-10-25

- Releasing a dropdown item now moves it: the drag lands from the drag end when the browser never delivers the drop, and only the escape key cancels one, because a browser also reports an undelivered drop as a cancel. An item move also starts from the order the dropdown is showing, so passing over another item no longer drops it.

## 0.3.4 — 2026-10-25

- The drop mark inside the dropdown is now drawn once: the wrapper around a mirrored row no longer also paints the square line it used to stack under the item's rounded one, so a dropdown drop looks exactly like a drop in the column.

## 0.3.3 — 2026-10-25

- An emptied Host arrangement is adopted instead of being refilled by whichever page still holds the old copy, a page shown again fetches what it missed while it was hidden, a drag that loses its drop target still lands, and moving one dropdown item past another no longer drops the item it passed over.

## 0.3.2 — 2026-10-25

- The dropdown's own items (browse, create) can now be dragged like the rows, and their order is stored with the rest of the arrangement. The drop marker inside the dropdown is the same self-fitting inset line the column uses, and the update notice is gone.

## 0.3.1 — 2026-10-25

- Rows inside the dropdown can be dragged again: the drop target is read from the drop itself instead of a hover state the browser wipes first, and the drop line is drawn on the mirrored rows too.

## 0.3.0 — 2026-10-25

- Hands 更多 back to the column: the plugin no longer draws its own dropdown, it mirrors the filed rows into the column's own menu, newest first, so the column's items (浏览更多插件, 创建你的插件) are visible again.

## 0.2.4 — 2026-10-25

- The rows inside the 更多 dropdown drag again: 0.2.3 moved the dropdown onto the body, which took it out of the element the drag listeners were bound to, so the listeners now follow it there.

## 0.2.4 — 2026-10-25

- The rows inside the 更多 dropdown drag again: the dropdown moved to the body in 0.2.3, which left it outside the column the drag listeners were bound to. The same listeners are now bound to the dropdown as well, so a filed row can be reordered inside the menu and dragged back out onto an ordinary row.

## 0.2.3 — 2026-10-24

- The 更多 dropdown is now drawn the way the column's own menu is: a frosted surface on the body, 16px corners, 34px items carrying each row's own icon and label, and it stays glued to its row while the page scrolls.
- The update notice now also fires when the Host reports an installed version newer than the one the page loaded, so it appears even if the file watch misses a replaced bundle.

## 0.2.2 — 2026-10-24

- The 更多 bucket is now a dropdown that opens under its row, and the rows inside it can be dragged and reordered like ordinary ones. A newer build of the browser bundle now raises a notice with a 刷新 button instead of reloading the page by itself.

## 0.2.1 — 2026-10-24

- 更多 is a drop target only and always sits last, so a row it holds never ends up below it.

## 0.2.0 — 2026-10-24

- Adopts the column's own 更多 instead of adding a second one, and lets the 更多 row itself be dragged to a new position (the spot syncs across devices).

## 0.1.9 — 2026-10-24

- The decoration now retires itself when the prefs route answers 404 twice, so disabling the plugin takes effect within seconds instead of after a restart or reload.

## 0.1.8 — 2026-10-23

- Drops the one-time read of the arrangement the pre-package patch left behind: the package now has exactly one storage path, $DSH_HOME/tidy-sidebar/panel-prefs.json. Upgrading to this version needs one restart, because the host half that watches the bundle is what this update replaces.

## 0.1.7 — 2026-10-23

- Drops the locale files: nothing read them, and their text described the built-in sidebar rather than this plugin. The package now ships only the host half, the browser half, the patch, the icon and the docs.

## 0.1.6 — 2026-10-23

- Two audit trims and a docs correction: the empty-bucket path recorded what it drew instead of clearing the signature, so the 400ms re-scan stops redrawing a settled column, and apply is the decoration function rather than a wrapper. README now states that updating *to* 0.1.5 is the one update that still needs a restart.

## 0.1.5 — 2026-10-23

- A newer build of the browser bundle now reloads the open page once, so an update through the market no longer needs a restart: the host half watches lib/client.js on disk and wakes every held watch with the new build stamp, and the page compares it with the one it loaded.

## 0.1.4 — 2026-10-23

- The newest row filed into 更多 now sits at the top of the bucket. Bucket rows take their flex order from the filing order instead of the slot order, so the row you just moved is the first one you see when the bucket opens. Also folds six duplicated code paths into shared helpers (one prefs parser, one drag-end, one layout signature) and fixes the signature mismatch that made the 400 ms re-scan repaint the column every tick.

## 0.1.3 — 2026-10-23

- The plugin no longer builds its own sidebar column. It decorates the one the
  built-in sidebar renders: rows are matched by the stable tail of their
  css-module class names, ordering uses flex `order`, and filed rows use
  `display: none`. Nothing in the DOM is moved and no slot is registered.
- That makes the patch layer a plain `insert`, which has two consequences the
  earlier builds could not offer: the plugin market can hot-mount an update, so
  it lands after a page refresh instead of a full restart; and the built-in
  `ui-sidebar` row keeps owning `sidebar` / `sidebar.panellist`, so other
  plugins' sidebar rows — the market's own row above all — no longer disappear
  when this bundle reloads.
- Folded ids that are not on screen any more (another profile, a removed
  plugin) are ignored, so the 更多 row never sits there empty.
- `dsh.client.inject` drops to the renderer package, which is the only browser
  dependency the decorator uses.

## 0.1.2 — 2026-10-23

- The held watch now answers with the arrangement itself, so a woken page needs one request instead of two; the client asks for the arrangement only when an older host answers the revision alone.

## 0.1.1 — 2026-10-23

- Release 0.1.1.

## 0.1.0 — 2026-10-23

- First packaged release: the sidebar column with drag reordering, the 更多
  bucket, touch drag and one arrangement shared by every open page.
- Host half keeps the arrangement at `$DSH_HOME/tidy-sidebar/panel-prefs.json`
  and holds a suspended `watch` request instead of polling.
- Reads `$DSH_HOME/sidebar-nav/panel-prefs.json` once when the new file does not
  exist yet, so upgrading from the pre-package patch keeps the order.
