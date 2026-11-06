/**
 * dsh-tidy-sidebar — client half.
 *
 * This plugin does NOT render the sidebar column. The built-in sidebar keeps
 * owning the `sidebar` slot, so the market's own row (and every other child
 * slot) survives a reload of this bundle, and the bundle patch stays a plain
 * insert — the only shape the market can hot-mount, which is what turns
 * "restart required" into "refresh the page".
 *
 * What this half does instead is decorate the column that is already on screen:
 * it ranks the rendered panel rows with flex `order`, hides the rows filed into
 * the 更多 bucket, adds that bucket's own row, and wires drag / long-press
 * reordering on top of the existing buttons. React keeps owning the buttons —
 * we never move or replace them, only style them — so clicking a row still
 * selects the panel through React's own handler.
 */
window.__ModuleLoader__.load({
	id: "dsh-tidy-sidebar",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const PANEL_PREFS_KEY = "dsh.sidebar.panelPrefs.v1";
		/** Bucket id; never a real panel. */
		const MORE_ID = "__more";
		/** The prefs route answered 404: the Host half is not running. */
		const ROUTE_GONE = "gone";
		/** Host route holding the arrangement every client of this Host shares. */
		const PANEL_PREFS_ROUTE = "/tidy-sidebar/prefs";
		/** Route this page holds open so a write from any device arrives without asking. */
		const PANEL_WATCH_ROUTE = "/tidy-sidebar/watch";
		/** Retry cadence, used only while the held connection cannot be opened. */
		const PANEL_SYNC_INTERVAL_MS = 1000;
		/** Quiet window after a local write, so a slower round trip cannot undo it. */
		const PANEL_SYNC_GRACE_MS = 1500;
		/** Long press before a finger drags a row instead of scrolling the list. */
		const TOUCH_HOLD_MS = 280;
		/** Finger movement that cancels a pending long press. */
		const TOUCH_SLOP_PX = 10;
		/** How often the column is re-scanned for rows React added or removed. */
		const ENSURE_INTERVAL_MS = 400;
		const EMPTY_PANEL_PREFS = {
			order: [],
			folded: []
		};
		const asIds = (value) => Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
		const asPrefs = (parsed) => ({
			order: asIds(parsed?.order),
			folded: asIds(parsed?.folded)
		});
		const isBlankPrefs = (prefs) => prefs.order.length === 0 && prefs.folded.length === 0;
		const samePrefs = (a, b) => a.order.join("\u0000") === b.order.join("\u0000") && a.folded.join("\u0000") === b.folded.join("\u0000");
		function readPanelPrefs() {
			try {
				const raw = window.localStorage.getItem(PANEL_PREFS_KEY);
				if (raw === null) return EMPTY_PANEL_PREFS;
				return asPrefs(JSON.parse(raw));
			} catch {
				return EMPTY_PANEL_PREFS;
			}
		}
		function writePanelPrefs(prefs) {
			try {
				window.localStorage.setItem(PANEL_PREFS_KEY, JSON.stringify(prefs));
			} catch {}
		}
		/** Absolute route URL; relative to the page so a proxy prefix survives. */
		function routeUrl(route) {
			const base = typeof document === "undefined" ? void 0 : document.baseURI;
			if (typeof base !== "string" || base === "") return route;
			try {
				return new URL(route.replace(/^[/]/, ""), base).href;
			} catch {
				return route;
			}
		}
		const panelPrefsUrl = () => routeUrl(PANEL_PREFS_ROUTE);
		/** Arrangement from the Host, or null when the route is absent or unreachable. */
		async function readRemotePanelPrefs() {
			if (typeof fetch !== "function") return null;
			try {
				const response = await fetch(panelPrefsUrl(), {
					headers: {
						accept: "application/json"
					},
					credentials: "same-origin"
				});
				if (response.status === 404) return ROUTE_GONE;
				if (!response.ok) return null;
				const parsed = await response.json();
				return asPrefs(parsed);
			} catch {
				return null;
			}
		}
		/** Absolute watch URL, resolved the same way the prefs route is. */
		function panelWatchUrl(since) {
			const href = routeUrl(PANEL_WATCH_ROUTE);
			try {
				const url = new URL(href);
				url.searchParams.set("since", String(since));
				return url.href;
			} catch {
				return null;
			}
		}
		/** Hold one watch open; resolves with the newest revision and the arrangement it woke for, or null when the route is absent. */
		async function awaitRemotePanel(since, signal) {
			if (typeof fetch !== "function") return null;
			const href = panelWatchUrl(since);
			if (href === null) return null;
			const response = await fetch(href, {
				headers: {
					accept: "application/json"
				},
				credentials: "same-origin",
				signal
			});
			if (!response.ok) return null;
			const parsed = await response.json();
			if (typeof parsed?.revision !== "number") return null;
			return {
				revision: parsed.revision,
				/* A Host that predates this field answers revision only; the caller then asks for the arrangement. */
				prefs: Array.isArray(parsed?.order) ? asPrefs(parsed) : null
			};
		}
		async function writeRemotePanelPrefs(prefs) {
			if (typeof fetch !== "function") return;
			try {
				await fetch(panelPrefsUrl(), {
					method: "POST",
					headers: {
						"content-type": "application/json"
					},
					credentials: "same-origin",
					body: JSON.stringify(prefs)
				});
			} catch {}
		}
		/** Stored arrangement first, then any panel the user has never moved. */
		function orderPanels(panels, order) {
			if (order.length === 0) return panels;
			const rank = new Map(order.map((id, index) => [id, index]));
			return panels.map((panel, index) => ({
				panel,
				key: rank.has(panel.id) ? rank.get(panel.id) : order.length + index
			})).sort((a, b) => a.key - b.key).map((row) => row.panel);
		}
		/** Which side of a row the pointer is on. */
		function placementOn(row, clientY) {
			const rect = row?.getBoundingClientRect?.();
			if (!rect || !Number.isFinite(clientY)) return "before";
			return clientY > rect.top + rect.height / 2 ? "after" : "before";
		}
		/**
		* Next preferences after dropping one row on another.
		*
		* 更多 is a bucket: dropping on it files the row at the BOTTOM of what is
		* already filed, so the rows above keep their places and the column's own
		* actions stay last. Dropping on a row inside the bucket re-orders the
		* bucket, and dropping on an ordinary row takes the row out of it.
		*/
		function applyPanelDrop(prefs, panels, draggedId, targetId, placement) {
			const without = orderPanels(panels, prefs.order).map((panel) => panel.id).filter((id) => id !== draggedId);
			const folded = prefs.folded.filter((id) => id !== draggedId);
			const insert = (list, target) => {
				const at = list.indexOf(target);
				const next = list.slice();
				next.splice(at < 0 ? next.length : placement === "after" ? at + 1 : at, 0, draggedId);
				return next;
			};
			if (targetId === MORE_ID) return {
				order: without,
				folded: [...folded, draggedId]
			};
			if (prefs.folded.includes(targetId)) return {
				order: without,
				folded: insert(folded, targetId)
			};
			return {
				order: insert(without, targetId),
				folded
			};
		}
		//#endregion
		//#region \0dsh-css:SidebarEnhance.module.css.mjs
		/**
		* Only what the decoration itself adds. Row geometry, colours and hover come
		* from the built-in row classes this plugin copies onto its own 更多 row, so
		* the bucket row cannot drift from the rows around it.
		*/
		/* The mark is one inset shadow, always on the element that carries the row's own corners:
		   a column row is that element, a dropdown row keeps them on the button inside it. So both
		   places are marked by the same rule and cannot look different. */
		/* The dropdown is portalled to <body> and the built-in list carries z-index 1100. That is
		   enough on a desktop, but on a phone the column becomes a drawer and a mobile shell lifts
		   the whole drawer above every normal layer (dsh-pocket sets the drawer to 1200), which
		   paints the drawer over the dropdown and leaves only the sliver sticking out past the
		   drawer's edge. Lift the list over the drawer; 1300 still sits under the fixed
		   banners/toasts (z 9999) that must stay on top. */
		const css = "[class*=\"moreMenu\"]{z-index:1300 !important}"
			+ ".dsh-tidy-grab{cursor:grab;-webkit-user-select:none;user-select:none}.dsh-tidy-grab:active{cursor:grabbing}.dsh-tidy-dragging{opacity:.4}"
			+ ".dsh-tidy-drop-before{box-shadow:inset 0 2px 0 0 var(--dsw-alias-state-business-primary)}"
			+ ".dsh-tidy-drop-after{box-shadow:inset 0 -2px 0 0 var(--dsw-alias-state-business-primary)}"
			+ ".dsh-tidy-drop-into{background:var(--dsw-alias-interactive-bg-hover);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}"
		const cssTagId = "dsh-tidy-sidebar/SidebarEnhance.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(cssTagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-tidy-sidebar";
			tag.dataset.pluginCss = cssTagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		//#endregion
		//#region \0dsh-dom:panel column decoration
		/** The built-in column's own list and row classes, matched by their stable suffix. */
		const LIST_SELECTOR = "[class*=\"panelList\"]";
		const ROW_SELECTOR = "[class*=\"panelRow\"]";
		const TITLE_SELECTOR = "[class*=\"panelTitle\"]";
		const GLYPH_SELECTOR = "[class*=\"panelGlyph\"]";
		/** Marks our own nodes so a row scan never mistakes them for panel rows. */
		const MORE_ATTR = "data-tidy-more";
		const ROW_ID_ATTR = "data-tidy-id";
		const DROP_BEFORE = "dsh-tidy-drop-before";
		const DROP_AFTER = "dsh-tidy-drop-after";
		const DROP_INTO = "dsh-tidy-drop-into";
		const DRAGGING = "dsh-tidy-dragging";
		const GRAB = "dsh-tidy-grab";
		/** The column's own 更多 menu anchor, when this build has one. */
		const MORE_ANCHOR_SELECTOR = "[class*=\"moreAnchor\"]";
		/** Marks the rows this plugin puts into the column's dropdown. */
		const OWN_ATTR = "data-tidy-own";
		/** The column's own dropdown and the items inside it, matched by their stable suffixes. */
		const MENU_SELECTOR = "[class*=\"moreMenu\"]";
		const ITEM_SELECTOR = "[role=\"menuitem\"]";
		const ITEM_WRAP_SELECTOR = "[class*=\"itemWrap\"]";
		const ITEM_ICON_SELECTOR = "[class*=\"itemIcon\"]";
		const ITEM_LABEL_SELECTOR = "[class*=\"itemLabel\"]";
		/** Appended to every id inside a mirrored icon, together with the row it stands for. */
		const MIRROR_GLYPH_SUFFIX = "-tidy-mirror-";
		/** Panel rows of the column, in DOM order, never including the 更多 row. */
		const rowsOf = (list) => {
			const rows = [];
			for (const node of list.children) {
				if (node.hasAttribute?.(MORE_ATTR) === true) continue;
				if (node.matches?.(ROW_SELECTOR) === true) rows.push(node);
			}
			return rows;
		};
		//#endregion
		/** The text the column shows for an entry, resolved the way the column resolves it. */
		function labelOf(ctx, options) {
			try {
				const label = ctx?.slots?.resolveSlotLabel?.(options.label);
				if (typeof label === "string" && label !== "") return label;
			} catch {}
			return typeof options.label === "string" ? options.label : options.id;
		}
		/** Global panels of this Host, in the order the column renders them. */
		function panelsOf(ctx) {
			let entries;
			try {
				entries = ctx.slots.entriesOfSlot("sidebar.panellist");
			} catch {
				return [];
			}
			return entries.map(({ options }) => ({
				id: options.id,
				order: options.order ?? 0,
				label: labelOf(ctx, options)
			})).sort((a, b) => a.order - b.order);
		}
		/** The column decoration: ordering, the 更多 bucket, drag and long-press. */
		function decorate(ctx) {
			const state = {
				list: null,
				panels: [],
				prefs: readPanelPrefs(),
				draggingId: null,
				overId: null,
				overPlacement: null,
				gesture: null,
				swallowUntil: 0,
				lastWrite: 0,
				lastSig: "",
				dropCommitted: false,
				escapePressed: false
			};
			const live = () => ({
				prefs: state.prefs,
				panels: state.panels
			});
			const commit = (next) => {
				if (samePrefs(state.prefs, next)) return;
				state.prefs = next;
				state.lastWrite = Date.now();
				writePanelPrefs(next);
				void writeRemotePanelPrefs(next);
				render();
			};
			/* The dropdown nests its items inside a viewport and a slot holder, so a row is
			   looked up in the whole subtree — direct children would only ever find the column's. */
			const marked = () => {
				const nodes = [];
				for (const host of [state.list, menuEl()]) {
					if (host === null || host === void 0) continue;
					for (const node of host.querySelectorAll?.("[" + ROW_ID_ATTR + "]") ?? []) nodes.push(node);
				}
				return nodes;
			};
			/** The id a node stands for. */
			const idOf = (node) => node.getAttribute?.(ROW_ID_ATTR) ?? null;
			/* The mark is drawn on the element that carries the row's own corners: a column row is
			   that element itself, a dropdown row keeps them on the button inside it. One rule then
			   marks both, so the two never look different. */
			const faceOf = (node) => node?.hasAttribute?.(OWN_ATTR) === true ? node.querySelector?.("button") ?? node : node;
			const faces = () => marked().map(faceOf);
			/* The bucket row is the column's anchor span wrapped around a real row; the corners
			   live on that inner row, so the mark goes there and matches the rows above it. */
			const moreFace = () => {
				const node = state.list?.querySelector("[" + MORE_ATTR + "]") ?? null;
				if (node === null) return null;
				return node.matches?.(ROW_SELECTOR) === true ? node : node.querySelector?.(ROW_SELECTOR) ?? node;
			};
			const clearDrop = () => {
				for (const node of faces()) node.classList?.remove(DROP_BEFORE, DROP_AFTER, DROP_INTO);
				moreFace()?.classList?.remove(DROP_INTO);
				menuEl()?.classList?.remove(DROP_INTO);
				state.overId = null;
				state.overPlacement = null;
			};
			const setDrop = (id, placement) => {
				if (state.overId === id && state.overPlacement === placement) return;
				clearDrop();
				state.overId = id;
				state.overPlacement = placement;
				const list = state.list;
				if (list === null) return;
				/* The column's own entries sit under the bucket, so they take no mark of their own:
				   aiming anywhere at them files the row into the bucket. */
				if (id === MORE_ID) {
					moreFace()?.classList.add(DROP_INTO);
					menuEl()?.classList.add(DROP_INTO);
					return;
				}
				for (const node of marked()) if (idOf(node) === id) faceOf(node).classList.add(placement === "after" ? DROP_AFTER : DROP_BEFORE);
			};
			const swallowNextClick = () => {
				state.swallowUntil = Date.now() + 500;
			};
			/** Clear the gesture, its highlight and the dragged row's fade. */
			const endDrag = () => {
				state.draggingId = null;
				clearDrop();
				for (const node of marked()) node.classList?.remove(DRAGGING);
				render();
			};
			const finishGesture = () => {
				const gesture = state.gesture;
				state.gesture = null;
				if (gesture === null) return;
				if (gesture.timer !== null) clearTimeout(gesture.timer);
				const target = state.overId;
				const placement = state.overPlacement;
				const dragged = gesture.id;
				state.draggingId = null;
				clearDrop();
				if (gesture.armed && target !== null && target !== dragged) {
					swallowNextClick();
					const snapshot = live();
					commit(applyPanelDrop(snapshot.prefs, snapshot.panels, dragged, target, placement ?? "before"));
				}
				render();
			};
			/** Which row a node belongs to, and on which side of it the pointer sits. */
			const hitOf = (node, clientY) => {
				const row = node?.closest?.("[" + ROW_ID_ATTR + "]");
				const id = row?.getAttribute(ROW_ID_ATTR);
				if (typeof id === "string" && id !== "") return {
					id,
					placement: placementOn(row, clientY)
				};
				if (node?.closest?.("[" + MORE_ATTR + "]") != null) return {
					id: MORE_ID,
					placement: "into"
				};
				if (node?.closest?.(MENU_SELECTOR) != null) return {
					id: MORE_ID,
					placement: "into"
				};
				return null;
			};
			const hitAt = (x, y) => typeof document === "undefined" || typeof document.elementFromPoint !== "function" ? null : hitOf(document.elementFromPoint(x, y), y);
			/** What a render depends on; the 400ms re-scan compares it before doing the work. */
			const sigOf = (rows, foldedCount, wide) => rows.length + ":" + foldedCount + ":" + (wide ? 1 : 0) + ":" + (state.draggingId === null ? 0 : 1);
		/** The column's own dropdown, while it is open. */
		const menuEl = () => typeof document === "undefined" ? null : document.querySelector(MENU_SELECTOR);
		/** The attributes of a copied icon that can hold a `url(#id)` reference. */
		const GLYPH_URL_ATTRIBUTES = ["mask", "fill", "stroke", "clip-path", "filter", "marker-start", "marker-mid", "marker-end", "href", "xlink:href", "style"];
		/** One `#id` token, so only whole ids are rewritten and an id that is a prefix of another cannot eat it. */
		const ID_TOKEN = /#([A-Za-z_][\w:.-]*)/g;
		/** Visit a glyph and everything under it. `children` alone, because a copied icon is walked in the test's DOM too. */
		function walkGlyph(node, visit) {
			visit(node);
			for (const child of node.children ?? []) walkGlyph(child, visit);
		}
		/**
		 * Give a copied icon ids of its own. The ids inside an inline SVG are document-global, so a
		 * mirror that keeps them collides with the row it was copied from: `url(#id)` resolves to the
		 * first element with that id — the row the column hid — and a mask that resolves into a hidden
		 * subtree stops clipping, so the whole painted rect shows and the icon becomes one solid block
		 * instead of its glyph. Renaming the copy's ids, and every reference to them, keeps both icons
		 * drawing what they were drawn as.
		 * @param glyph - a deep copy of a panel row's `panelGlyph`, renamed in place.
		 * @param suffix - appended to every id, unique to this mirror.
		 * @returns the same node, for chaining.
		 */
		function ownGlyphIds(glyph, suffix) {
			const renamed = new Map();
			walkGlyph(glyph, (node) => {
				const previous = node.getAttribute("id");
				if (typeof previous !== "string" || previous === "") return;
				const name = previous + suffix;
				renamed.set(previous, name);
				node.setAttribute("id", name);
			});
			if (renamed.size === 0) return glyph;
			const rewrite = (value) => value.replace(ID_TOKEN, (match, id) => (renamed.has(id) ? "#" + renamed.get(id) : match));
			walkGlyph(glyph, (node) => {
				for (const attribute of GLYPH_URL_ATTRIBUTES) {
					const value = node.getAttribute(attribute);
					if (typeof value !== "string" || value.includes("#") === false) continue;
					const next = rewrite(value);
					if (next !== value) node.setAttribute(attribute, next);
				}
			});
			return glyph;
		}
		/** A filed row drawn as one of the dropdown's own items, so it looks and behaves like them. */
		function buildMenuItem(sample, real, id) {
			const wrap = sample.parentElement?.cloneNode?.(false) ?? document.createElement("div");
			wrap.setAttribute(OWN_ATTR, "");
			wrap.setAttribute(ROW_ID_ATTR, id);
			/* The sample is one of the column's own items, already numbered; the copy is a row
			   mirror, not an item, so it must not inherit that number. */
			wrap.draggable = true;
			wrap.classList.add(GRAB);
			const button = document.createElement("button");
			button.type = "button";
			button.className = sample.className;
			button.setAttribute("role", "menuitem");
			const icon = document.createElement("span");
			const iconClass = sample.querySelector(ITEM_ICON_SELECTOR)?.className;
			if (typeof iconClass === "string") icon.className = iconClass;
			icon.setAttribute("aria-hidden", "true");
			const glyph = real?.querySelector(GLYPH_SELECTOR) ?? null;
			/* The copy has to take ids of its own: an inline SVG's ids are document-global, and the
			   row this mirror stands in for is still in the column, merely hidden. Keeping the ids
			   would make `url(#id)` resolve into that hidden row instead of the dropdown's copy. */
			if (glyph !== null) icon.append(...ownGlyphIds(glyph.cloneNode(true), MIRROR_GLYPH_SUFFIX + id).children);
			const text = document.createElement("span");
			const textClass = sample.querySelector(ITEM_LABEL_SELECTOR)?.className;
			if (typeof textClass === "string") text.className = textClass;
			text.textContent = real?.getAttribute("aria-label") ?? id;
			button.append(icon, text);
			wrap.appendChild(button);
			return wrap;
		}
		/** Close the column's dropdown the way its own items do: press its anchor again. */
		function closeMenu() {
			const anchor = state.list?.querySelector(MORE_ANCHOR_SELECTOR) ?? null;
			const face = anchor?.matches?.(ROW_SELECTOR) === true ? anchor : anchor?.querySelector?.(ROW_SELECTOR) ?? null;
			face?.click?.();
		}
		/**
		* Mirror the bucket into the column's own dropdown: the filed rows stacked in bucket
		* order, the menu's own items — browse, create — left exactly where the column put them.
		*/
		function syncMenu() {
			const list = state.list;
			const menu = menuEl();
			if (list === null || menu === null) return;
			bind(menu);
			const present = new Set(state.panels.map((panel) => panel.id));
			const foldedIds = state.prefs.folded.filter((id) => present.has(id));
			const keep = new Set(foldedIds);
			for (const node of [...menu.querySelectorAll("[" + OWN_ATTR + "]")]) {
				if (keep.has(node.getAttribute(ROW_ID_ATTR)) !== true) node.remove();
			}
			if (foldedIds.length === 0) return;
			/* Only the column's own items may be the anchor this loop inserts above; a mirror
			   from an earlier pass would put the filed rows below themselves. */
			const sample = [...menu.querySelectorAll(ITEM_SELECTOR)].find((node) => node.closest("[" + OWN_ATTR + "]") === null) ?? null;
			if (sample === null) return;
			/* The items sit in a scrolling viewport inside the surface, not in the surface itself. */
			const first = sample.closest(ITEM_WRAP_SELECTOR) ?? sample;
			const container = first.parentElement ?? menu;
			const rows = rowsOf(list);
			/* The bucket keeps the order it is stored in, so each mirror is inserted above the
			   item the column put first and the filed rows end up stacked in that order right
			   above the column's own actions. An existing mirror is moved the same way,
			   otherwise reordering the bucket would leave the menu showing the order it had
			   when the rows were first filed. */
			for (const id of foldedIds) {
				let node = null;
				for (const known of menu.querySelectorAll("[" + OWN_ATTR + "]")) if (known.getAttribute(ROW_ID_ATTR) === id) node = known;
				if (node === null) {
					const real = rows.find((row) => row.getAttribute(ROW_ID_ATTR) === id) ?? null;
					node = buildMenuItem(sample, real, id);
				}
				container.insertBefore(node, first);
			}
		}
		/** Rows ranked by the stored arrangement; 更多 always closes the list. */
		function render() {
			const list = state.list;
			if (list === null) return;
			const rows = rowsOf(list);
			const wide = rows.length > 0 && rows[0].querySelector(TITLE_SELECTOR) !== null;
			/* A panel switched off in the column's own menu is not rendered at all while the Host still
			   lists it, so a row is matched by the label it shows and never by its position. */
			const byLabel = new Map();
			for (const panel of state.panels) if (typeof panel.label === "string" && panel.label !== "") byLabel.set(panel.label, panel.id);
			rows.forEach((row, index) => {
				const id = byLabel.get(row.getAttribute("aria-label")) ?? state.panels[index]?.id;
				if (typeof id === "string" && id !== "") row.setAttribute(ROW_ID_ATTR, id);
				else row.removeAttribute(ROW_ID_ATTR);
			});
			const ordered = orderPanels(state.panels, state.prefs.order).map((panel) => panel.id);
			/* Ids can survive from another profile or a removed plugin; only the ones still
			   on screen may keep the bucket alive, or 更多 would sit there empty. */
			const present = new Set(state.panels.map((panel) => panel.id));
			const foldedIds = state.prefs.folded.filter((id) => present.has(id));
			const folded = new Set(foldedIds);
			/* Ordinary rows keep the stored order and the filed rows leave the column for the
			   dropdown, so the list itself only ever shows rows that are still on it. */
			const sequence = ordered.filter((id) => !folded.has(id));
			const tail = sequence.length;
			const rank = new Map(sequence.map((id, index) => [id, index]));
			/* The filed rows are hidden here but still carry an order, so nothing that reads
		   the column's own numbers mistakes them for the row that closes it. */
			foldedIds.forEach((id, index) => rank.set(id, tail + index));
			/* A column without its own 更多 has no way to bring a row back, so nothing is filed away. */
			const anchor = list.querySelector(MORE_ANCHOR_SELECTOR);
			rows.forEach((row, index) => {
				const id = row.getAttribute(ROW_ID_ATTR);
				if (id === null) return;
				row.style.order = String(rank.get(id) ?? tail + index);
				const hidden = wide && anchor !== null && folded.has(id);
				if (hidden) row.style.display = "none";
				else if (row.style.display === "none") row.style.display = "";
				if (wide) {
					row.classList.add(GRAB);
					row.draggable = true;
				} else {
					row.classList.remove(GRAB);
					row.removeAttribute("draggable");
				}
				/* A touch drag has no dragstart to fade the row, so the fade follows the state. */
				row.classList.toggle(DRAGGING, state.draggingId === id);
			});
			/* The column's own 更多 is the bucket: adopt it as the drop target, and let the
			   column's own dropdown show what is filed in it. */
			const more = list.querySelector("[" + MORE_ATTR + "]");
			if (more !== null && more !== anchor) more.remove();
			if (anchor !== null) {
				anchor.setAttribute(MORE_ATTR, "");
				anchor.style.order = String(tail + foldedIds.length);
			}
			syncMenu();
			state.lastSig = sigOf(rows, folded.size, wide);
		}
		const drop = (draggedId, targetId, placement) => {
			if (draggedId === null || targetId === null || draggedId === targetId) return;
			const snapshot = live();
			commit(applyPanelDrop(snapshot.prefs, snapshot.panels, draggedId, targetId, placement));
		};
		/** Delegated listeners, attached once per element that shows rows: the column and the dropdown. */
		const bound = new WeakSet();
		function bind(host) {
			if (bound.has(host)) return;
			bound.add(host);
			host.addEventListener("click", (event) => {
				if (Date.now() < state.swallowUntil) {
					event.stopPropagation();
					event.preventDefault();
					return;
				}
				const node = event.target?.closest?.("[" + OWN_ATTR + "]");
				if (node === null || node === void 0) return;
				/* A dropdown row stands in for the real one, which React still owns. */
				event.preventDefault();
				event.stopPropagation();
				const id = node.getAttribute(ROW_ID_ATTR);
				const real = rowsOf(state.list ?? host).find((row) => row.getAttribute(ROW_ID_ATTR) === id);
				closeMenu();
				real?.click?.();
			}, true);
			host.addEventListener("dragstart", (event) => {
				const hit = hitOf(event.target, event.clientY);
				if (hit === null || hit.id === MORE_ID) return;
				state.draggingId = hit.id;
				state.dropCommitted = false;
				state.escapePressed = false;
				event.target?.closest?.("[" + ROW_ID_ATTR + "]")?.classList.add(DRAGGING);
				if (event.dataTransfer != null) {
					event.dataTransfer.effectAllowed = "move";
					try {
						event.dataTransfer.setData("text/plain", hit.id);
					} catch {}
				}
				render();
			});
			host.addEventListener("dragover", (event) => {
				if (state.draggingId === null) return;
				event.preventDefault();
				if (event.dataTransfer != null) event.dataTransfer.dropEffect = "move";
				const hit = hitOf(event.target, event.clientY);
				if (hit !== null) setDrop(hit.id, hit.placement);
			});
			host.addEventListener("dragleave", (event) => {
				const related = event.relatedTarget;
				if (related instanceof Node && host.contains(related)) return;
				clearDrop();
			});
			host.addEventListener("drop", (event) => {
				if (state.draggingId === null) return;
				event.preventDefault();
				const dragged = state.draggingId;
				/* A browser fires dragleave just before drop, which wipes the target this drag
				   was tracking; the drop itself still knows where it landed, so ask it again. */
				const hit = hitOf(event.target, event.clientY);
				const target = hit?.id ?? state.overId;
				const placement = hit?.placement ?? state.overPlacement;
				/* A browser may still deliver the click that ends the drag; it must not select the row. */
				swallowNextClick();
				state.dropCommitted = true;
				endDrag();
				drop(dragged, target, placement ?? "before");
			});
			/* A reorder can move the row out from under the pointer, and a pointer that then
			   stops moving never gets another dragover: the browser drops the target and no
			   drop event arrives at all. The drag end still knows the last target, so it is
			   used when nothing else committed — an escape key cancels and reports none. */
			host.addEventListener("dragend", () => {
				const dragged = state.draggingId;
				const target = state.overId;
				const placement = state.overPlacement;
				const landed = state.dropCommitted;
				const escaped = state.escapePressed;
				endDrag();
				if (landed || escaped || dragged === null || target === null || target === dragged) return;
				const snapshot = live();
				commit(applyPanelDrop(snapshot.prefs, snapshot.panels, dragged, target, placement ?? "before"));
			});
			host.addEventListener("pointerdown", (event) => {
				if (event.pointerType !== "touch") return;
				const hit = hitOf(event.target, event.clientY);
				if (hit === null || hit.id === MORE_ID) return;
				const id = hit.id;
				if (state.gesture !== null) return;
				const gesture = {
					id,
					x: event.clientX,
					y: event.clientY,
					armed: false,
					timer: null
				};
				gesture.timer = setTimeout(() => {
					if (state.gesture !== gesture) return;
					gesture.armed = true;
					state.draggingId = id;
					render();
				}, TOUCH_HOLD_MS);
				state.gesture = gesture;
			});
			host.addEventListener("pointermove", (event) => {
				const gesture = state.gesture;
				if (gesture === null || event.pointerType !== "touch") return;
				if (!gesture.armed) {
					const moved = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
					if (moved > TOUCH_SLOP_PX) {
						clearTimeout(gesture.timer);
						state.gesture = null;
					}
					return;
				}
				const hit = hitAt(event.clientX, event.clientY);
				if (hit === null) {
					clearDrop();
					return;
				}
				setDrop(hit.id, hit.placement);
			});
			for (const type of ["pointerup", "pointercancel"]) host.addEventListener(type, (event) => {
				if (event.pointerType === "touch") finishGesture();
			});
			host.addEventListener("touchmove", (event) => {
				if (state.gesture === null || !state.gesture.armed) return;
				if (event.cancelable) event.preventDefault();
			}, { passive: false });
		}
		let retired = false;
		let goneMisses = 0;
		/** Undo everything this page added, so a disabled plugin leaves the official column behind. */
		function retire() {
			if (retired) return;
			retired = true;
			cancelled = true;
			controller.abort();
			clearInterval(ensureTimer);
			document.removeEventListener("visibilitychange", onVisibility);
			document.removeEventListener("keydown", onKeyDown, true);
			observer?.disconnect();
			for (const node of document.querySelectorAll("[" + OWN_ATTR + "]")) node.remove();
			const list = state.list;
			if (list !== null) {
				for (const row of rowsOf(list)) {
					row.style.order = "";
					row.style.display = "";
					row.classList.remove(GRAB, DRAGGING);
					row.removeAttribute("draggable");
					row.removeAttribute(ROW_ID_ATTR);
				}
				const more = list.querySelector("[" + MORE_ATTR + "]");
				if (more !== null) {
					more.removeAttribute(MORE_ATTR);
					more.classList.remove(GRAB, DRAGGING);
					more.style.order = "";
				}
			}
			state.list = null;
			state.lastSig = "";
			const tag = document.querySelector("style[data-plugin-css=" + JSON.stringify(cssTagId) + "]");
			if (tag !== null) tag.remove();
		}
		/** Find the column when it appears (boot, layout switch, remount) and keep it rendered. */
		function ensure() {
			if (retired) return;
			const list = typeof document === "undefined" ? null : document.querySelector(LIST_SELECTOR);
			if (list === null) {
				state.list = null;
				return;
			}
			if (list !== state.list) {
				state.list = list;
				bind(list);
				state.lastSig = "";
			}
			const rows = rowsOf(list);
			const wide = rows.length > 0 && rows[0].querySelector(TITLE_SELECTOR) !== null;
			const present = new Set(state.panels.map((panel) => panel.id));
			if (sigOf(rows, state.prefs.folded.filter((id) => present.has(id)).length, wide) !== state.lastSig) render();
			/* The column opens and closes its dropdown on its own; mirror the bucket whenever it is up. */
			syncMenu();
		}
		const refresh = () => {
			state.lastSig = "";
			ensure();
		};
		const syncPanels = () => {
			state.panels = panelsOf(ctx);
			refresh();
		};
		try {
			ctx.effect(() => ctx.slots.subscribe("sidebar.panellist", syncPanels), "tidy-sidebar: panel entries");
		} catch {}
		syncPanels();
		const ensureTimer = setInterval(ensure, ENSURE_INTERVAL_MS);
		/* A dropdown that just opened is mirrored at once instead of on the next scan. */
		const observer = typeof MutationObserver === "function" ? new MutationObserver(() => syncMenu()) : null;
		observer?.observe(document.body, {
			childList: true
		});
		/* One shared arrangement: adopt the Host's copy, upload a local one it does not have yet. */
		/* Only a page that starts from a copy of its own may upload it, and only once: an empty
		   Host is otherwise a deliberate reset, and a page that kept pushing would undo it. */
		let pushedLocal = false;
		const sync = async (adopted) => {
			const remote = adopted ?? await readRemotePanelPrefs();
			/* One miss can be a reload; two in a row mean the route is gone for good. */
			if (remote === ROUTE_GONE) {
				goneMisses += 1;
				if (goneMisses >= 2) retire();
				return;
			}
			goneMisses = 0;
			if (remote === null) return;
			if (isBlankPrefs(remote)) {
				if (isBlankPrefs(state.prefs)) return;
				/* A copy this page has never put on the Host is the one that uploads it. Once it
				   has, the Host owns the arrangement, so a blank Host is a reset this page obeys
				   instead of a hole it keeps refilling. */
				if (!pushedLocal) {
					pushedLocal = true;
					await writeRemotePanelPrefs(state.prefs);
					return;
				}
				state.prefs = remote;
				writePanelPrefs(remote);
				refresh();
				return;
			}
			if (Date.now() - state.lastWrite < PANEL_SYNC_GRACE_MS) return;
			if (state.draggingId !== null) return;
			/* Adopting the Host's copy settles who owns the arrangement: this page will not
			   push its own back, so emptying the Host later is a reset it obeys. */
			pushedLocal = true;
			if (samePrefs(state.prefs, remote)) return;
			state.prefs = remote;
			writePanelPrefs(remote);
			refresh();
		};
		const controller = new AbortController();
		const hidden = () => typeof document !== "undefined" && document.hidden === true;
		let cancelled = false;
		const loop = async () => {
			let since = -1;
			while (!cancelled) {
				/* A hidden page holds no connection: it is told nothing it could draw, and asking
				   again the moment it is shown is what keeps a background tab from going stale. */
				if (hidden()) {
					await new Promise((resolve) => setTimeout(resolve, PANEL_SYNC_INTERVAL_MS));
					continue;
				}
				let held = null;
				try {
					held = await awaitRemotePanel(since, controller.signal);
				} catch {
					held = null;
				}
				if (cancelled) return;
				if (held === null) {
					await sync();
					await new Promise((resolve) => setTimeout(resolve, PANEL_SYNC_INTERVAL_MS));
					continue;
				}
				since = held.revision;
				await sync(held.prefs);
			}
		};
		void loop();
		const onVisibility = () => {
			if (hidden()) return;
			refresh();
			/* Anything that changed while this page was in the background is fetched now. */
			void sync();
		};
		document.addEventListener("visibilitychange", onVisibility);
		/* Another tab of this same origin wrote: adopt its copy at once instead of waiting for
		   the held watch to come round. Cross-device writes arrive on the watch instead. */
		const onStorage = (event) => {
			if (event.key !== PANEL_PREFS_KEY || event.newValue === null) return;
			let next;
			try {
				next = asPrefs(JSON.parse(event.newValue));
			} catch {
				return;
			}
			if (state.draggingId !== null || samePrefs(state.prefs, next)) return;
			state.prefs = next;
			refresh();
		};
		window.addEventListener("storage", onStorage);
		/* Escape is the only signal that cancels a drag for real; the browser's dropEffect
		   reads "none" for an undelivered drop too, so it cannot stand in for this. */
		const onKeyDown = (event) => {
			if (event.key === "Escape" && state.draggingId !== null) state.escapePressed = true;
		};
		document.addEventListener("keydown", onKeyDown, true);
		ctx.effect(() => () => {
			cancelled = true;
			controller.abort();
			clearInterval(ensureTimer);
			document.removeEventListener("visibilitychange", onVisibility);
			document.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("storage", onStorage);
			observer?.disconnect();
		}, "tidy-sidebar: decoration lifetime");
		}
		const inject = ["slots"];
		/** Decorate the built-in column; the column itself is not ours to render. */
		const apply = decorate;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
