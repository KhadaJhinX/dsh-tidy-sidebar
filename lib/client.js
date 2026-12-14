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
		/** The column's own empty space; never a real panel. */
		const COLUMN_TAIL = "__tail";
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
		/** Attribute the Host sets before the page paints and this half clears once the column is arranged. */
		const BOOT_ATTR = "data-tidy-boot";
		/** How long the first arrangement waits for the Host's copy before drawing the local one. */
		const BOOT_SYNC_TIMEOUT_MS = 400;
		/** Longest the column is held hidden when the arrangement never gets to draw. */
		const BOOT_REVEAL_TIMEOUT_MS = 1200;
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
		* 更多 is a bucket: dropping on it files the row at the TOP of what is
		* already filed, so the row you just put away is the first thing offered
		* when you open the dropdown again; the column's own actions stay last.
		* Dropping on a row inside the bucket re-orders the bucket, dropping on
		* an ordinary row takes the row out of it, and dropping on the column's own
		* empty space puts it back at the end of the list — the only way out when
		* every other row has already been filed.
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
				folded: [draggedId, ...folded]
			};
			if (targetId === COLUMN_TAIL) return {
				order: placement === "before" ? [draggedId, ...without] : [...without, draggedId],
				folded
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
			/* Filing is the drag's job. The Host's own pin does the same thing a second way, and the
			   two would disagree, so its control is not shown: the column row's unpin and the pin
			   the Host draws inside its bucket entries stay out of the way. */
			+ "[class*=\"panelUnpin\"],[class*=\"pinAnchor\"]{display:none !important}"
			/* A drop into the bucket washes the bucket and its dropdown with the interactive hover
			   surface and rings them in the business colour, the way every other drop mark reads.
			   Both are paint on the surface only: the label keeps the colour and weight it has
			   outside the gesture, so the text never changes with the mark. */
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
		const ROW_ID_ATTR = "data-tidy-id";
		const DROP_BEFORE = "dsh-tidy-drop-before";
		const DROP_AFTER = "dsh-tidy-drop-after";
		/** The bucket accepting a drop: a background wash, never a colour change. */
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
		/* A mirror borrows the styling of the menu row it stands in for. The Host has renamed that
		   row's two halves more than once — `itemIcon` / `itemLabel` in the sidebar bundle,
		   `entryIcon` / `entryTitle` while the column drew its own entries, and `itemIcon` /
		   `itemLabel` again inside the primitives bundle — and a mirror that spells out one
		   release's names becomes a bare span on the next. So a name is only ever a *fallback*:
		   the icon is the sample's first child and the label the deepest *last* descendant, which
		   is the shape every release has kept (an icon, then a label, sometimes wrapped in a flex
		   parent that reserves room for the pin). The name match then covers a release that
		   happens to spell one of these while nesting the halves somewhere unexpected. */
		const ITEM_GLYPH_NAME = /(?:itemIcon|entryIcon|panelIcon)/;
		const ITEM_LABEL_NAME = /(?:itemLabel|entryTitle|panelTitle)$/;
		/** The sample row's first child: the icon on every release that draws one. */
		const leadingOf = (row) => row?.children?.[0] ?? null;
		/** The sample row's last child: the label, or the flex parent that holds it. */
		const trailingOf = (row) => {
			const children = row?.children;
			return children === void 0 || children.length === 0 ? null : children[children.length - 1];
		};
		/** Every element under `row`, `row` included, in document order. */
		const walkUnder = (row) => {
			const found = [row];
			for (let at = 0; at < found.length; at += 1) for (const child of found[at].children ?? []) found.push(child);
			return found;
		};
		/** The element carrying a name from `pattern`, searched over the row and everything under it. */
		const namedIn = (row, pattern) => {
			if (row === null || row === void 0) return null;
			for (const node of walkUnder(row)) {
				const className = node.getAttribute?.("class") ?? node.className;
				if (typeof className !== "string") continue;
				if (className.split(/\s+/).some((token) => pattern.test(token.replace(/^[^_]*_/, "")) === true)) return node;
			}
			return null;
		};
		/** The innermost element the sample ends with: the label, however many wrappers hold it. */
		const deepestLast = (row) => {
			let node = trailingOf(row);
			/* A wrapper whose last child is text-carrying is followed down; a row whose last child
			   is the label itself stops at once, so both shapes resolve to the label. */
			while (node !== null) {
				const next = trailingOf(node);
				if (next === null || next.tagName !== "SPAN" || next.children.length !== 0) break;
				node = next;
			}
			return node;
		};
		/** The icon a sample row styles, preferring the name it gives it and falling back to shape. */
		const glyphSampleOf = (row) => namedIn(row, ITEM_GLYPH_NAME) ?? leadingOf(row);
		/** The label a sample row styles, preferring the name it gives it and falling back to shape. */
		const labelSampleOf = (row) => namedIn(row, ITEM_LABEL_NAME) ?? deepestLast(row);
		/** The scrolling viewport the dropdown's items really live in. */
		const MENU_VIEWPORT_SELECTOR = "[class*=\"viewport\"]";
		/** Appended to every id inside a mirrored icon, together with the row it stands for. */
		const MIRROR_GLYPH_SUFFIX = "-tidy-mirror-";
		/** Panel rows of the column, in DOM order, never including the 更多 row. */
		const rowsOf = (list) => {
			const rows = [];
			/* The bucket row is never a panel row, whether or not it has been marked yet. The very
			   first scan runs before the anchor is adopted, and treating it as a row gave it a panel
			   id by position: if that id happened to be filed, the bucket row hid itself and 更多
			   disappeared from the column entirely. A newer Host wraps each row in a flex child
			   (panelEntry) that also holds the anchor, so the wrapper is checked too. */
			const isBucket = (node) =>
				node.matches?.(MORE_ANCHOR_SELECTOR) === true ||
				(node.querySelector?.(MORE_ANCHOR_SELECTOR) ?? null) !== null;
			for (const node of list.children) {
				if (isBucket(node)) continue;
				if (node.matches?.(ROW_SELECTOR) === true) {
					rows.push(node);
					continue;
				}
				const inner = node.querySelector?.(ROW_SELECTOR) ?? null;
				if (inner !== null) rows.push(inner);
			}
			return rows;
		};
		//#endregion
		/** The row inside a node: the built-in 更多 anchor wraps a row on a newer column. */
		const rowInside = (node) => {
			if (node === null || node === void 0) return null;
			return node.matches?.(ROW_SELECTOR) === true ? node : node.querySelector?.(ROW_SELECTOR) ?? node;
		};
		/** The flex child a row sits in: the row itself on a flat column, its wrapper on a newer one.
		   `order` and `display` only mean something on the child of the scrolling column. */
		const cellOf = (list, node) => {
			if (node === null || node === void 0) return null;
			if (list === null || list === void 0) return node;
			let cursor = node;
			while (cursor.parentElement !== null && cursor.parentElement !== list) cursor = cursor.parentElement;
			return cursor.parentElement === list ? cursor : node;
		};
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
				/* The region the list scrolls inside. It is taller than the list whenever the list
				   is short, and that slack belongs to no row — it is where a row goes when the
				   column has nothing left to drop it next to. */
				surface: null,
				panels: [],
				prefs: readPanelPrefs(),
				draggingId: null,
				dragFromMenu: false,
				overId: null,
				overPlacement: null,
				gesture: null,
				swallowUntil: 0,
				lastWrite: 0,
				/* Rows already ranked by the current arrangement; a row React replaced is not. */
				stamped: new WeakSet(),
				dropCommitted: false,
				escapePressed: false
			};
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
			/* The bucket row is the column's anchor span wrapped around a real row; the corners
			   live on that inner row, so the mark goes there and matches the rows above it. */
			const moreFace = () => rowInside(state.list?.querySelector(MORE_ANCHOR_SELECTOR) ?? null);
			/**
			* Take the given classes off every node this plugin may have drawn them on, on both
			* surfaces, and off its own mirrors too. Clearing through a remembered list of nodes is
			* not enough: a row the Host re-rendered is a different node, and the old one keeps the
			* mark — which is how two drop marks, or a row that stayed faded, could survive a gesture.
			*/
			const clearMarks = (classes) => {
				for (const host of [state.list, menuEl()]) {
					if (host === null || host === void 0) continue;
					/* The dropdown carries the wash on the surface itself, and a query below it only
					   ever returns descendants — so the host is cleared as well, or the wash would
					   outlive the gesture until the menu was closed and opened again. */
					host.classList?.remove(...classes);
					for (const node of host.querySelectorAll?.("[class*=\"dsh-tidy-\"]") ?? []) node.classList?.remove(...classes);
				}
			};
			const clearDrop = () => {
				clearMarks([DROP_BEFORE, DROP_AFTER, DROP_INTO]);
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
				   aiming anywhere at them files the row into the bucket, and the bucket says so by
				   washing itself and its dropdown — the same wash for a row and for the dropdown. */
				if (id === MORE_ID) {
					for (const node of [moreFace(), menuEl()]) node?.classList?.add(DROP_INTO);
					return;
				}
				/* The column's empty space: the mark sits where the row will land — above the first
				   row, or above 更多 when the column has none left. */
				if (id === COLUMN_TAIL) {
					const anchor = placement === "before" ? rowsOf(list)[0] ?? null : null;
					(anchor === null ? moreFace() : faceOf(anchor))?.classList?.add(DROP_BEFORE);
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
				state.dragFromMenu = false;
				clearDrop();
				clearMarks([DRAGGING]);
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
					drop(dragged, target, placement);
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
				/* The bucket row and the dropdown it opens stand for the same target. */
				if (node?.closest?.(MORE_ANCHOR_SELECTOR) != null || node?.closest?.(MENU_SELECTOR) != null) return {
					id: MORE_ID,
					placement: "into"
				};
				return null;
			};
			const hitAt = (x, y) => {
				if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
				const node = document.elementFromPoint(x, y);
				const hit = hitOf(node, y);
				if (hit !== null) return hit;
				return emptyColumnAt(node, x, y);
			};
			/** The column cell that holds the 更多 anchor: the row itself on a flat column, its
			   wrapper on a newer one. `order`/`display` live on that child, so geometry does too. */
			const moreCell = () => {
				const anchor = state.list?.querySelector?.(MORE_ANCHOR_SELECTOR) ?? null;
				return anchor === null ? null : cellOf(state.list, anchor);
			};
			/** The bucket zone: the 更多 row together with a little slack above and below it.
			   A pointer that lands a few pixels off still files the row, instead of dropping it
			   onto whatever ordinary row happens to sit under the edge. */
			const inBucketZone = (x, y) => {
				const list = state.list;
				const cell = moreCell();
				if (list === null || cell === null) return false;
				if (!Number.isFinite(y)) return false;
				const cellRect = cell.getBoundingClientRect?.() ?? null;
				if (cellRect === null || !Number.isFinite(cellRect.top) || !(cellRect.height > 0)) return false;
				const listRect = list.getBoundingClientRect?.() ?? null;
				const width = Number.isFinite(cellRect.width) ? cellRect.width : null;
				if (Number.isFinite(x) && Number.isFinite(cellRect.left) && width !== null) {
					const padding = Math.max(0, (listRect !== null && Number.isFinite(listRect.width) ? listRect.width : width) - width);
					if (x < cellRect.left - padding || x > cellRect.left + width + padding) return false;
				}
				const cellBottom = cellRect.top + cellRect.height;
				return y >= cellRect.top - 6 && y <= cellBottom + 6;
			};
			/**
			* The column's own empty space: inside the list, under no row and outside the bucket zone.
			*
			* A filed row has to be droppable somewhere that is not another row. Filling the column
			* completely is an ordinary thing to do — every panel can be filed — and without this the
			* last row would have nowhere to land but the bucket it is already in.
			* @returns the tail target, or null when the pointer is outside the column.
			*/
			const tailTarget = (x, y) => {
				const list = state.list;
				if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
				/* The list can be shorter than the space it scrolls in — the Host lays the rows out
				   top-down and leaves the rest of the region empty — so the reach is the union of
				   both boxes. A row dropped in that slack is dropped on the column, not on a row. */
				const boxes = [list, state.surface]
					.map((node) => node?.getBoundingClientRect?.() ?? null)
					.filter((rect) => rect !== null && Number.isFinite(rect.top) && rect.width > 0 && rect.height > 0);
				if (boxes.length === 0) return null;
				const left = Math.min(...boxes.map((rect) => rect.left));
				const right = Math.max(...boxes.map((rect) => rect.left + rect.width));
				const top = Math.min(...boxes.map((rect) => rect.top));
				const bottom = Math.max(...boxes.map((rect) => rect.top + rect.height));
				if (x < left || x > right || y < top || y > bottom) return null;
				const first = list === null ? null : rowsOf(list)[0] ?? null;
				const firstRect = first?.getBoundingClientRect?.() ?? null;
				const above = firstRect !== null && Number.isFinite(firstRect.top) && y < firstRect.top;
				return {
					id: COLUMN_TAIL,
					placement: above ? "before" : "after"
				};
			};
			/**
			* The column's empty space, but only where the column itself is what the pointer is over.
			*
			* The dropdown floats above the column, so its own padding would otherwise read as column
			* space: dropping in the gap between two items would take the row out of the bucket
			* instead of leaving the bucket as it was.
			*/
			const emptyColumnAt = (node, x, y) => {
				if (node?.closest?.(MENU_SELECTOR) != null) return null;
				const target = tailTarget(x, y);
				if (target === null) return null;
				/* Only two gestures mean "put it here": a row coming out of the bucket, and a drop
				   aimed above the first row. Everywhere else in the column's slack a row keeps its
				   place, so a near miss on the way to 更多 cannot reorder the list. */
				const dragged = state.draggingId;
				const leaving = dragged !== null && state.prefs.folded.includes(dragged);
				return leaving || target.placement === "before" ? target : null;
			};
			/** Where a drag event lands. The bucket zone wins over whatever the pointer is over,
			   except for a drag that started inside the bucket's own dropdown — that one reorders
			   the bucket, so its item ids must stay addressable. */
			const hitOfEvent = (event) => {
				if (state.dragFromMenu !== true) {
					/* The bucket's own dropdown stands in for the bucket: a row dropped anywhere on it
					   belongs in the bucket, not next to the mirror it happens to land on. */
					if (event.target?.closest?.(MENU_SELECTOR) != null) return { id: MORE_ID, placement: "into" };
					if (inBucketZone(event.clientX, event.clientY)) return { id: MORE_ID, placement: "into" };
				}
				const hit = hitOf(event.target, event.clientY);
				if (hit !== null) return hit;
				/* Nothing under the pointer: if it is still the column, that empty space is the way
				   back out of the bucket. */
				return emptyColumnAt(event.target, event.clientX, event.clientY);
			};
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
		function buildMenuItem(sample, real, id, labelHint) {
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
			/* Whatever class the sample gives its icon is what the mirror's icon is styled by,
			   on every release; no class name is spelled out here. */
			const iconClass = glyphSampleOf(sample)?.className;
			if (typeof iconClass === "string") icon.className = iconClass;
			icon.setAttribute("aria-hidden", "true");
			const glyph = real?.querySelector(GLYPH_SELECTOR) ?? null;
			/* The copy has to take ids of its own: an inline SVG's ids are document-global, and the
			   row this mirror stands in for is still in the column, merely hidden. Keeping the ids
			   would make `url(#id)` resolve into that hidden row instead of the dropdown's copy. */
			if (glyph !== null) icon.append(...ownGlyphIds(glyph.cloneNode(true), MIRROR_GLYPH_SUFFIX + id).children);
			const text = document.createElement("span");
			/* Same for the label: the class the sample's label carries, found by name when the
			   release names it and by shape when it does not. */
			const textClass = labelSampleOf(sample)?.className;
			if (typeof textClass === "string") text.className = textClass;
			text.textContent = real?.getAttribute("aria-label") ?? (typeof labelHint === "string" && labelHint !== "" ? labelHint : id);
			button.append(icon, text);
			wrap.appendChild(button);
			return wrap;
		}
		/** Close the column's dropdown the way its own items do: press its anchor again. */
		function closeMenu() {
			rowInside(state.list?.querySelector(MORE_ANCHOR_SELECTOR) ?? null)?.click?.();
		}
		/** The menu last filled and what it showed; a pass that changes neither is skipped. */
		let menuSeen = null;
		let menuSig = "";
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
			/* A menu the Host has not re-rendered already shows the bucket: rebuilding it on
			   every mutation of the page would drop and reinsert its mirrors for nothing. */
			const signature = () => foldedIds.join("\u0000") + ":" + menu.querySelectorAll("[" + OWN_ATTR + "]").length;
			if (menu === menuSeen && signature() === menuSig) return;
			fillMenu(menu, list, foldedIds);
			menuSeen = menu;
			menuSig = signature();
		}
		/** Put the filed rows on top of the menu's own actions, in bucket order. */
		function fillMenu(menu, list, foldedIds) {
			const keep = new Set(foldedIds);
			for (const node of [...menu.querySelectorAll("[" + OWN_ATTR + "]")]) {
				if (keep.has(node.getAttribute(ROW_ID_ATTR)) !== true) node.remove();
			}
			if (foldedIds.length === 0) return;
			const labelById = new Map(state.panels.map((panel) => [panel.id, panel.label]));
			/* Only the column's own items may be the anchor this loop inserts above; a mirror
			   from an earlier pass would put the filed rows below themselves. */
			const sample = [...menu.querySelectorAll(ITEM_SELECTOR)].find((node) => node.closest("[" + OWN_ATTR + "]") === null) ?? null;
			if (sample === null) return;
			/* The items sit in a scrolling viewport inside the surface, not in the surface itself,
			   and a Host entry wraps its own item, so the viewport is what both share. */
			const container = menu.querySelector(MENU_VIEWPORT_SELECTOR) ?? sample.parentElement ?? menu;
			/* Only a direct child of that container can be an insertion point; a Host entry's item
			   sits one level deeper, so its wrapper is the sibling to insert above. */
			let first = sample;
			while (first.parentElement !== null && first.parentElement !== container) first = first.parentElement;
			if (first.parentElement !== container) first = sample;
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
					node = buildMenuItem(sample, real, id, labelById.get(id));
				}
				container.insertBefore(node, first);
			}
		}
		/** Rows ranked by the stored arrangement; 更多 always closes the list. */
		function render() {
			const list = state.list;
			if (list === null) return;
			/* The bucket row is the column's own 更多 anchor; everything below has to know which
			   node is not a row. */
			const anchor = list.querySelector(MORE_ANCHOR_SELECTOR);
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
			rows.forEach((row, index) => {
				state.stamped.add(row);
				const id = row.getAttribute(ROW_ID_ATTR);
				if (id === null) {
					row.classList.remove(DRAGGING);
					return;
				}
				const cell = cellOf(list, row) ?? row;
				cell.style.order = String(rank.get(id) ?? tail + index);
				const hidden = wide && anchor !== null && folded.has(id);
				if (hidden) cell.style.display = "none";
				else if (cell.style.display === "none") cell.style.display = "";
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
			/* The column's own 更多 closes the list: it is ranked after every row and after every
			   filed one, so nothing ever sits below it. */
			if (anchor !== null) (cellOf(list, anchor) ?? anchor).style.order = String(tail + foldedIds.length);
			syncMenu();
			/* Drawing the column is what makes it worth showing: the Host holds it hidden until
			   then, so no page paints an order it is about to replace. A column with nothing
			   ranked yet (the slot entries have not arrived) stays held. */
			if (bootSettled && rows.some((row) => (cellOf(list, row) ?? row).style.order !== "")) reveal();
		}
		/** One place commits a drop, whichever gesture produced it. */
		const drop = (draggedId, targetId, placement) => {
			if (draggedId === null || targetId === null || draggedId === targetId) return;
			commit(applyPanelDrop(state.prefs, state.panels, draggedId, targetId, placement));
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
				state.dragFromMenu = event.target?.closest?.(MENU_SELECTOR) != null;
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
				const hit = hitOfEvent(event);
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
				const hit = hitOfEvent(event);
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
				if (landed || escaped) return;
				drop(dragged, target, placement);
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
			reveal();
			document.removeEventListener("visibilitychange", onVisibility);
			document.removeEventListener("keydown", onKeyDown, true);
			observer?.disconnect();
			for (const node of document.querySelectorAll("[" + OWN_ATTR + "]")) node.remove();
			menuSeen = null;
			menuSig = "";
			const list = state.list;
			if (list !== null) {
				for (const row of rowsOf(list)) {
					row.style.order = "";
					row.style.display = "";
					row.classList.remove(GRAB, DRAGGING);
					row.removeAttribute("draggable");
					row.removeAttribute(ROW_ID_ATTR);
				}
				const more = list.querySelector(MORE_ANCHOR_SELECTOR);
				if (more !== null) {
					more.classList.remove(GRAB, DRAGGING);
					more.style.order = "";
				}
			}
			state.list = null;
			state.surface = null;
			const tag = document.querySelector("style[data-plugin-css=" + JSON.stringify(cssTagId) + "]");
			if (tag !== null) tag.remove();
		}
		/**
		* The region the rows scroll inside.
		*
		* The Host puts the list in a grid row that is only as tall as its content, so once the rows
		* are filed away the list collapses and the empty column below it belongs to the scrolling
		* region instead. Drop events only reach a listener on an element the pointer is over, so the
		* handlers live on this region rather than on the list.
		* @param list - the column's row container.
		* @returns its scrolling ancestor, or the list's parent when this build has none.
		*/
		function surfaceOf(list) {
			if (list === null || list === void 0) return null;
			const scroller = list.closest?.("[class*=\"scrollArea\"]") ?? list.closest?.("[class*=\"scrollRegion\"]") ?? null;
			return scroller ?? list.parentElement ?? list;
		}
		/** The column this page decorates, including one React replaced under it. */
		function liveList() {
			if (typeof document === "undefined") return null;
			const list = state.list;
			if (list !== null && document.documentElement.contains(list)) return list;
			return document.querySelector(LIST_SELECTOR);
		}
		/** Find the column when it appears (boot, layout switch, remount) and keep it rendered. */
		function ensure() {
			if (retired) return;
			const list = liveList();
			if (list === null) {
				state.list = null;
				state.surface = null;
				return;
			}
			if (list !== state.list) {
				state.list = list;
				state.stamped = new WeakSet();
			}
			const surface = surfaceOf(list);
			if (surface !== state.surface) {
				state.surface = surface;
				if (surface !== null) bind(surface);
			}
			/* A row React replaced carries neither the id nor the order the old node had; one
			   unranked row is enough to know the column is out of date, and a row that is still
			   there cannot have changed on its own. */
			if (rowsOf(list).some((row) => !state.stamped.has(row))) render();
			else syncMenu();
		}
		const refresh = () => {
			state.stamped = new WeakSet();
			ensure();
		};
		const syncPanels = () => {
			state.panels = panelsOf(ctx);
			refresh();
		};
		try {
			ctx.effect(() => ctx.slots.subscribe("sidebar.panellist", syncPanels), "tidy-sidebar: panel entries");
		} catch {}
		let bootSettled = false;
		let bootRevealed = false;
		const bootTimers = [];
		/** Show the column: its arrangement is drawn, or this page has waited long enough for one. */
		const reveal = () => {
			if (bootRevealed) return;
			bootRevealed = true;
			for (const timer of bootTimers) clearTimeout(timer);
			bootTimers.length = 0;
			document.documentElement.removeAttribute(BOOT_ATTR);
		};
		/** The Host's copy has been asked for: the first arrangement is drawn from it, once. */
		const settleBoot = () => {
			if (bootSettled) return;
			bootSettled = true;
			refresh();
		};
		syncPanels();
		/* Both are fallbacks, not the normal path: the arrangement normally settles on the first
		   answer from the Host and draws the moment the column appears. */
		bootTimers.push(setTimeout(settleBoot, BOOT_SYNC_TIMEOUT_MS), setTimeout(reveal, BOOT_REVEAL_TIMEOUT_MS));
		/* The column is arranged the moment React puts it in the page, in that same task, so the
		   browser never paints the Host's order first. A periodic re-scan could only promise
		   "within 400ms", which is the jump this replaces. */
		const observer = typeof MutationObserver === "function" ? new MutationObserver(() => ensure()) : null;
		observer?.observe(document.documentElement, {
			childList: true,
			subtree: true
		});
		/* One shared arrangement: adopt the Host's copy, upload a local one it does not have yet. */
		/* Only a page that starts from a copy of its own may upload it, and only once: an empty
		   Host is otherwise a deliberate reset, and a page that kept pushing would undo it. */
		let pushedLocal = false;
		/** Take the Host's copy when it owns the arrangement, and upload a local one it lacks. */
		const absorbRemote = async (adopted) => {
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
		/** One Host round trip, and the boot arrangement settles whether it answered or not. */
		const sync = async (adopted) => {
			try {
				await absorbRemote(adopted);
			} finally {
				settleBoot();
			}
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
			reveal();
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
