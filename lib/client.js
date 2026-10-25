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
		const PANEL_SYNC_INTERVAL_MS = 2500;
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
			folded: [],
			items: []
		};
		const asIds = (value) => Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
		const asPrefs = (parsed) => ({
			order: asIds(parsed?.order),
			folded: asIds(parsed?.folded),
			items: asIds(parsed?.items)
		});
		const isBlankPrefs = (prefs) => prefs.order.length === 0 && prefs.folded.length === 0 && prefs.items.length === 0;
		const samePrefs = (a, b) => a.order.join("\u0000") === b.order.join("\u0000") && a.folded.join("\u0000") === b.folded.join("\u0000") && a.items.join("\u0000") === b.items.join("\u0000");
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
		* 更多 is a bucket: dropping on it files the row at the TOP, above the rows
		* already filed. Dropping on a row that is inside the bucket re-orders the
		* bucket, and dropping on an ordinary row takes the row out of the bucket.
		*/
		function applyPanelDrop(prefs, panels, draggedId, targetId, placement, itemIds) {
			const without = orderPanels(panels, prefs.order).map((panel) => panel.id).filter((id) => id !== draggedId);
			const folded = prefs.folded.filter((id) => id !== draggedId);
			const insert = (list, target) => {
				const at = list.indexOf(target);
				const next = list.slice();
				next.splice(at < 0 ? next.length : placement === "after" ? at + 1 : at, 0, draggedId);
				return next;
			};
			/* The dropdown's own items — browse, create — are reordered among themselves and
			   never take a panel: they are not panels, and the column renders them itself. */
			if (isItemId(draggedId)) {
				if (!isItemId(targetId)) return prefs;
				/* The stored list may name only the items already moved; the drop starts from
				   everything the dropdown shows, so a move never drops an item it passed over. */
				const base = itemIds.length > 0 ? itemIds : prefs.items;
				return {
					order: prefs.order,
					folded: prefs.folded,
					items: insert(base.filter((id) => id !== draggedId), targetId)
				};
			}
			if (isItemId(targetId)) return prefs;
			if (targetId === MORE_ID) return {
				order: without,
				folded: [draggedId, ...folded],
				items: prefs.items
			};
			if (prefs.folded.includes(targetId)) return {
				order: without,
				folded: insert(folded, targetId),
				items: prefs.items
			};
			return {
				order: insert(without, targetId),
				folded,
				items: prefs.items
			};
		}
		//#endregion
		//#region \0dsh-css:SidebarEnhance.module.css.mjs
		/**
		* Only what the decoration itself adds. Row geometry, colours and hover come
		* from the built-in row classes this plugin copies onto its own 更多 row, so
		* the bucket row cannot drift from the rows around it.
		*/
		/* The mark is one inset shadow on the element that carries the row's own corners. Inside the
		   dropdown that element is the item button, never the wrapper around it: the wrapper has
		   square corners, so marking both would stack a square line onto the rounded one. */
		const css = ".dsh-tidy-grab{cursor:grab;-webkit-user-select:none;user-select:none}.dsh-tidy-grab:active{cursor:grabbing}.dsh-tidy-dragging{opacity:.4}"
			+ ".dsh-tidy-drop-before:not([data-tidy-own]):not([data-tidy-item]){box-shadow:inset 0 2px 0 0 var(--dsw-alias-state-business-primary)}"
			+ ".dsh-tidy-drop-after:not([data-tidy-own]):not([data-tidy-item]){box-shadow:inset 0 -2px 0 0 var(--dsw-alias-state-business-primary)}"
			+ ".dsh-tidy-drop-into{background:var(--dsw-alias-interactive-bg-hover);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}"
			/* A dropdown row carries the mark on its button, which is the element with the
			   rounded corners and the one the column's own rows are: same line, same ends. */
			+ "[data-tidy-own]{position:relative}"
			+ "[data-tidy-own].dsh-tidy-drop-before>button{box-shadow:inset 0 2px 0 0 var(--dsw-alias-state-business-primary)}"
			+ "[data-tidy-own].dsh-tidy-drop-after>button{box-shadow:inset 0 -2px 0 0 var(--dsw-alias-state-business-primary)}"
			+ "[data-tidy-item].dsh-tidy-drop-before>button{box-shadow:inset 0 2px 0 0 var(--dsw-alias-state-business-primary)}"
			+ "[data-tidy-item].dsh-tidy-drop-after>button{box-shadow:inset 0 -2px 0 0 var(--dsw-alias-state-business-primary)}"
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
		const LABEL_ATTR = "data-tidy-label";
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
		/** Marks an item the column itself put in the dropdown, and the id a drag of it refers to. */
		const ITEM_ID_ATTR = "data-tidy-item";
		const ITEM_PREFIX = "item:";
		const isItemId = (id) => typeof id === "string" && id.startsWith(ITEM_PREFIX);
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
					menuItemIds: [],
					itemReals: new Map(),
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
						for (const attr of [ROW_ID_ATTR, ITEM_ID_ATTR]) for (const node of host.querySelectorAll?.("[" + attr + "]") ?? []) nodes.push(node);
					}
					return nodes;
				};
				/** The id a node stands for: a panel row, or one of the dropdown's own items. */
				const idOf = (node) => node.getAttribute?.(ROW_ID_ATTR) ?? node.getAttribute?.(ITEM_ID_ATTR) ?? null;
				const clearDrop = () => {
					for (const node of marked()) node.classList?.remove(DROP_BEFORE, DROP_AFTER, DROP_INTO);
					for (const node of [state.list, menuEl()]) node?.classList?.remove(DROP_INTO);
					state.list?.querySelector("[" + MORE_ATTR + "]")?.classList.remove(DROP_INTO);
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
					const menu = menuEl();
					if (id === MORE_ID) {
						list.querySelector("[" + MORE_ATTR + "]")?.classList.add(DROP_INTO);
						menu?.classList.add(DROP_INTO);
						return;
					}
					for (const node of marked()) {
						if (idOf(node) === id) node.classList.add(placement === "after" ? DROP_AFTER : DROP_BEFORE);
					}
				};
				/** The dropdown's own items in the order they are showing, read when a drop needs them. */
				const itemIdsNow = () => {
					const menu = menuEl();
					if (menu === null) return state.menuItemIds;
					const ids = [...menu.querySelectorAll("[" + ITEM_ID_ATTR + "]")].map((node) => node.getAttribute(ITEM_ID_ATTR)).filter((id) => typeof id === "string" && id !== "");
					return ids.length > 0 ? ids : state.menuItemIds;
				};
				const swallowNextClick = () => {
					state.swallowUntil = Date.now() + 500;
				};
				/** Clear the gesture, its highlight and the dragged row's fade. */
				const endDrag = () => {
					state.draggingId = null;
					clearDrop();
					for (const node of marked()) node.classList?.remove(DRAGGING);
					for (const node of [state.list, menuEl()]) for (const row of node?.children ?? []) row.classList?.remove(DRAGGING);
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
						commit(applyPanelDrop(snapshot.prefs, snapshot.panels, dragged, target, placement ?? "before", itemIdsNow()));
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
					const item = node?.closest?.("[" + ITEM_ID_ATTR + "]");
					const itemId = item?.getAttribute(ITEM_ID_ATTR);
					if (typeof itemId === "string" && itemId !== "") return {
						id: itemId,
						placement: placementOn(item, clientY)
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
			/** A filed row drawn as one of the dropdown's own items, so it looks and behaves like them. */
			function buildMenuItem(sample, real, id) {
				const wrap = sample.parentElement?.cloneNode?.(false) ?? document.createElement("div");
				wrap.setAttribute(OWN_ATTR, "");
				wrap.setAttribute(ROW_ID_ATTR, id);
				/* The sample is one of the column's own items, already numbered; the copy is a row
				   mirror, not an item, so it must not inherit that number. */
				wrap.removeAttribute(ITEM_ID_ATTR);
				wrap.draggable = true;
				wrap.classList.add(GRAB);
				const button = document.createElement("button");
				button.type = "button";
				button.className = sample.className;
				button.setAttribute("role", "menuitem");
				button.setAttribute(LABEL_ATTR, "");
				const icon = document.createElement("span");
				const iconClass = sample.querySelector(ITEM_ICON_SELECTOR)?.className;
				if (typeof iconClass === "string") icon.className = iconClass;
				icon.setAttribute("aria-hidden", "true");
				const glyph = real?.querySelector(GLYPH_SELECTOR) ?? null;
				if (glyph !== null) icon.innerHTML = glyph.innerHTML;
				const text = document.createElement("span");
				const textClass = sample.querySelector(ITEM_LABEL_SELECTOR)?.className;
				if (typeof textClass === "string") text.className = textClass;
				text.textContent = real?.getAttribute("aria-label") ?? id;
				button.append(icon, text);
				wrap.appendChild(button);
				return wrap;
			}
			/**
			* A plain-DOM copy of one of the dropdown's own items.
			*
			* React owns the original and re-renders it on its own schedule, which cancels a drag
			* that started on it; the copy is ordinary DOM, so it drags the way a filed row does.
			* The original stays in the dropdown, hidden, and is what a press is forwarded to.
			*/
			function buildItemMirror(real, id) {
				const wrap = real.cloneNode(false);
				wrap.setAttribute(OWN_ATTR, "");
				wrap.setAttribute(ITEM_ID_ATTR, id);
				wrap.removeAttribute("style");
				wrap.draggable = true;
				wrap.classList.add(GRAB);
				const button = real.querySelector(ITEM_SELECTOR);
				if (button !== null) wrap.appendChild(button.cloneNode(true));
				return wrap;
			}
			/** Close the column's dropdown the way its own items do: press its anchor again. */
			function closeMenu() {
				const anchor = state.list?.querySelector(MORE_ANCHOR_SELECTOR) ?? null;
				const face = anchor?.matches?.(ROW_SELECTOR) === true ? anchor : anchor?.querySelector?.(ROW_SELECTOR) ?? null;
				face?.click?.();
			}
			/**
			* Mirror the bucket into the column's own dropdown: the filed rows on top, the menu's
			* own items — browse, create — left exactly where the column put them.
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
					if (keep.has(node.getAttribute(ROW_ID_ATTR)) === true) continue;
					if (isItemId(node.getAttribute(ITEM_ID_ATTR))) continue;
					node.remove();
				}
				/* The dropdown's own items — browse, create — are React's, so each one is copied
				   into plain DOM: the copy is what drags and what the stored order arranges, and
				   the original is only kept around to be pressed. */
				const copies = () => [...menu.querySelectorAll("[" + ITEM_ID_ATTR + "]")].filter((node) => node.hasAttribute(OWN_ATTR) === true);
				const reals = [...menu.querySelectorAll(ITEM_WRAP_SELECTOR)].filter((node) => node.hasAttribute(OWN_ATTR) !== true);
				const byId = new Map();
				for (const node of reals) {
					const label = node.querySelector(ITEM_LABEL_SELECTOR)?.textContent ?? "";
					if (label === "") continue;
					byId.set(ITEM_PREFIX + label, node);
				}
				state.itemReals = byId;
				const holder = reals[0]?.parentElement ?? null;
				if (holder !== null) {
					for (const node of copies()) if (byId.has(node.getAttribute(ITEM_ID_ATTR)) !== true) node.remove();
					const wanted = [];
					for (const id of state.prefs.items) if (byId.has(id) && wanted.includes(id) !== true) wanted.push(id);
					for (const id of byId.keys()) if (wanted.includes(id) !== true) wanted.push(id);
					state.menuItemIds = wanted.slice();
					for (const id of wanted) {
						let node = null;
						for (const known of copies()) if (known.getAttribute(ITEM_ID_ATTR) === id) node = known;
						if (node === null) node = buildItemMirror(byId.get(id), id);
						holder.appendChild(node);
					}
					/* Only hidden once its copy is in place: a menu that lost its copy would be empty. */
					for (const id of wanted) {
						const real = byId.get(id);
						if (real.style.display !== "none") real.style.display = "none";
					}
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
				/* The newest filed row goes on top, so each one is inserted above the item the
				   column put first — the newest ends up nearest to the 更多 row. An existing
				   mirror is moved the same way, otherwise reordering the bucket would leave the
				   menu showing the order it had when the rows were first filed. */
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
			});
			/* The column's own 更多 is the bucket: adopt it as the drop target, and let the
			   column's own dropdown show what is filed in it. */
			const more = list.querySelector("[" + MORE_ATTR + "]");
			if (more !== null && more !== anchor) more.remove();
			if (anchor !== null) {
				anchor.setAttribute(MORE_ATTR, "");
				anchor.querySelector(TITLE_SELECTOR)?.setAttribute(LABEL_ATTR, "");
				anchor.style.order = String(tail + foldedIds.length);
			}
			syncMenu();
			state.lastSig = sigOf(rows, folded.size, wide);
		}
			const drop = (draggedId, targetId, placement) => {
				if (draggedId === null || targetId === null || draggedId === targetId) return;
				const snapshot = live();
				commit(applyPanelDrop(snapshot.prefs, snapshot.panels, draggedId, targetId, placement, itemIdsNow()));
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
					const id = node.getAttribute(ROW_ID_ATTR) ?? node.getAttribute(ITEM_ID_ATTR);
					/* A dropdown item navigates on its own press, which also closes the dropdown. */
					const item = isItemId(id) ? state.itemReals.get(id) ?? null : null;
					if (item !== null) {
						item.querySelector(ITEM_SELECTOR)?.click?.();
						return;
					}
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
					(event.target?.closest?.("[" + ROW_ID_ATTR + "]") ?? event.target?.closest?.("[" + ITEM_ID_ATTR + "]"))?.classList.add(DRAGGING);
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
					commit(applyPanelDrop(snapshot.prefs, snapshot.panels, dragged, target, placement ?? "before", itemIdsNow()));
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
				for (const node of state.itemReals.values()) node.style.display = "";
				state.itemReals = new Map();
				for (const node of document.querySelectorAll("[" + ITEM_ID_ATTR + "]")) {
					node.removeAttribute(ITEM_ID_ATTR);
					node.removeAttribute("draggable");
					node.classList.remove(GRAB, DRAGGING, DROP_BEFORE, DROP_AFTER, DROP_INTO);
				}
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
						more.querySelector("[" + LABEL_ATTR + "]")?.removeAttribute(LABEL_ATTR);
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
			/* Only the first answer of a page session may upload its own copy: after that an empty
			   Host is a deliberate reset, and a page that kept pushing would undo it. */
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
					if (!isBlankPrefs(state.prefs) && !pushedLocal) {
						pushedLocal = true;
						await writeRemotePanelPrefs(state.prefs);
						return;
					}
					if (!isBlankPrefs(state.prefs)) {
						state.prefs = remote;
						writePanelPrefs(remote);
						refresh();
					}
					return;
				}
				if (Date.now() - state.lastWrite < PANEL_SYNC_GRACE_MS) return;
				if (state.draggingId !== null) return;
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
