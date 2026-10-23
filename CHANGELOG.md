# Changelog

## 0.1.3 — 2026-10-23

- Decorates the built-in sidebar instead of rebuilding it: the patch layer is now a plain insert, so market updates hot-mount (refresh, not restart) and the market's own sidebar row survives a reload.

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
