# Changelog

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
