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
		/** Remembered per tab, so one stale bundle reloads the page exactly once. */
		const RELOAD_KEY = "dsh-tidy-sidebar:reloaded-for";
		const EMPTY_PANEL_PREFS = {
			order: [],
			folded: [],
			open: false,
			moreAt: null
		};
		const asIds = (value) => Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
		/** Index the 更多 row was dragged to, or null while it stays at the end. */
		const asIndex = (value) => Number.isInteger(value) && value >= 0 ? value : null;
		const asPrefs = (parsed) => ({
			order: asIds(parsed?.order),
			folded: asIds(parsed?.folded),
			open: parsed?.open === true,
			moreAt: asIndex(parsed?.moreAt)
		});
		const isBlankPrefs = (prefs) => prefs.order.length === 0 && prefs.folded.length === 0 && !prefs.open && prefs.moreAt === null;
		const samePrefs = (a, b) => a.open === b.open && a.moreAt === b.moreAt && a.order.join("\u0000") === b.order.join("\u0000") && a.folded.join("\u0000") === b.folded.join("\u0000");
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
		/** Build of the bundle this page loaded; a different one means a newer build is installed. */
		let loadedBuild = null;
		/**
		* A page keeps running the bundle it fetched when it opened. When the Host reports a
		* different bundle on disk, the installed code is newer than this page, and a reload
		* is what the market's "refresh to apply" means for a client half. The guard in
		* sessionStorage keeps a bundle that never updates from reloading more than once.
		*/
		function noteBuild(build) {
			if (typeof build !== "string" || build === "") return;
			if (loadedBuild === null) {
				loadedBuild = build;
				return;
			}
			if (build === loadedBuild) return;
			loadedBuild = build;
			try {
				if (window.sessionStorage.getItem(RELOAD_KEY) === build) return;
				window.sessionStorage.setItem(RELOAD_KEY, build);
			} catch {
				return;
			}
			try {
				window.location.reload();
			} catch {}
		}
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
				noteBuild(parsed?.build);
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
			noteBuild(parsed?.build);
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
				folded: [draggedId, ...folded],
				open: prefs.open,
				moreAt: prefs.moreAt
			};
			if (prefs.folded.includes(targetId)) return {
				order: without,
				folded: insert(folded, targetId),
				open: prefs.open,
				moreAt: prefs.moreAt
			};
			return {
				order: insert(without, targetId),
				folded,
				open: prefs.open,
				moreAt: prefs.moreAt
			};
		}
		//#endregion
		//#region \0dsh-css:SidebarEnhance.module.css.mjs
		/**
		* Only what the decoration itself adds. Row geometry, colours and hover come
		* from the built-in row classes this plugin copies onto its own 更多 row, so
		* the bucket row cannot drift from the rows around it.
		*/
		const css = ".dsh-tidy-grab{cursor:grab;-webkit-user-select:none;user-select:none}.dsh-tidy-grab:active{cursor:grabbing}.dsh-tidy-dragging{opacity:.4}.dsh-tidy-drop-before{box-shadow:inset 0 2px 0 0 var(--dsw-alias-state-business-primary)}.dsh-tidy-drop-after{box-shadow:inset 0 -2px 0 0 var(--dsw-alias-state-business-primary)}.dsh-tidy-drop-into{background:var(--dsw-alias-interactive-bg-hover);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}.dsh-tidy-chevron{display:inline-flex;align-items:center;justify-content:center;transition:transform .16s var(--ds-ease-in-out)}.dsh-tidy-more-open .dsh-tidy-chevron{transform:rotate(180deg)}";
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
		const MORE_OPEN = "dsh-tidy-more-open";
		const CHEVRON = "dsh-tidy-chevron";
		/** The column's own 更多 menu anchor, when this build has one. */
		const MORE_ANCHOR_SELECTOR = "[class*=\"moreAnchor\"]";
		/** Marks the 更多 row we built ourselves, so retiring never deletes theirs. */
		const OWN_ATTR = "data-tidy-own";
		/** Panel rows of the column, in DOM order, never including the 更多 row. */
		const rowsOf = (list) => {
			const rows = [];
			for (const node of list.children) {
				if (node.hasAttribute?.(MORE_ATTR) === true) continue;
				if (node.matches?.(ROW_SELECTOR) === true) rows.push(node);
			}
			return rows;
		};
		const chevronSvg = () => {
			const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
			svg.setAttribute("viewBox", "0 0 16 16");
			svg.setAttribute("width", "16");
			svg.setAttribute("height", "16");
			svg.setAttribute("aria-hidden", "true");
			svg.setAttribute("fill", "none");
			svg.setAttribute("stroke", "currentColor");
			svg.setAttribute("stroke-width", "1.6");
			svg.setAttribute("stroke-linecap", "round");
			svg.setAttribute("stroke-linejoin", "round");
			const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
			path.setAttribute("d", "M4 6.5 8 10.5 12 6.5");
			svg.appendChild(path);
			return svg;
		};
		/** The 更多 row: a real row's classes — minus the selected one — a chevron and a label. */
		function buildMoreRow(sample) {
			const button = document.createElement("button");
			button.type = "button";
			button.setAttribute(MORE_ATTR, "");
			for (const name of sample?.classList ?? []) if (!/Active$/i.test(name)) button.classList.add(name);
			button.classList.add(GRAB);
			const glyph = document.createElement("span");
			const glyphClass = sample?.querySelector(GLYPH_SELECTOR)?.className;
			if (typeof glyphClass === "string") glyph.className = glyphClass;
			glyph.setAttribute("aria-hidden", "true");
			const chevron = document.createElement("span");
			chevron.className = CHEVRON;
			chevron.appendChild(chevronSvg());
			glyph.appendChild(chevron);
			button.appendChild(glyph);
			const title = document.createElement("span");
			const titleClass = sample?.querySelector(TITLE_SELECTOR)?.className;
			if (typeof titleClass === "string") title.className = titleClass;
			title.setAttribute(LABEL_ATTR, "");
			title.textContent = "更多";
			button.appendChild(title);
			return button;
		}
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
				lastSig: ""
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
			const clearDrop = () => {
				for (const row of state.list?.children ?? []) {
					row.classList?.remove(DROP_BEFORE, DROP_AFTER, DROP_INTO);
				}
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
				for (const node of list.children) {
					if (node.getAttribute?.(MORE_ATTR) !== null && id === MORE_ID) node.classList.add(DROP_INTO);
					else if (node.getAttribute?.(ROW_ID_ATTR) === id) node.classList.add(placement === "after" ? DROP_AFTER : DROP_BEFORE);
				}
			};
			const swallowNextClick = () => {
				state.swallowUntil = Date.now() + 500;
			};
			/** Clear the gesture, its highlight and the dragged row's fade. */
			const endDrag = () => {
				state.draggingId = null;
				clearDrop();
				for (const node of state.list?.children ?? []) node.classList?.remove(DRAGGING);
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
				if (node?.closest?.("[" + MORE_ATTR + "]") != null) return {
					id: MORE_ID,
					placement: "into"
				};
				const row = node?.closest?.("[" + ROW_ID_ATTR + "]");
				const id = row?.getAttribute(ROW_ID_ATTR);
				if (typeof id !== "string" || id === "") return null;
				return {
					id,
					placement: placementOn(row, clientY)
				};
			};
			const hitAt = (x, y) => typeof document === "undefined" || typeof document.elementFromPoint !== "function" ? null : hitOf(document.elementFromPoint(x, y), y);
			/** What a render depends on; the 400ms re-scan compares it before doing the work. */
			const sigOf = (rows, foldedCount, wide) => rows.length + ":" + foldedCount + ":" + (state.prefs.open ? 1 : 0) + ":" + (wide ? 1 : 0) + ":" + (state.draggingId === null ? 0 : 1);
			/** Rows ranked by the stored arrangement; the bucket row sits where it was dragged. */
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
		const open = state.prefs.open;
		/* One sequence for every row: ordinary rows keep the stored order, the bucket sits at the
		   index it was dragged to, and the filed rows follow in the order they were filed — the
		   newest one, prepended by applyPanelDrop, is the first thing you see when it opens. */
		const sequence = ordered.filter((id) => !folded.has(id));
		const tail = sequence.length;
		const at = state.prefs.moreAt === null ? tail : Math.max(0, Math.min(tail, state.prefs.moreAt));
		const rank = new Map();
		sequence.forEach((id, index) => rank.set(id, index < at ? index : index + 1));
		foldedIds.forEach((id, index) => rank.set(id, tail + 1 + index));
		rows.forEach((row, index) => {
			const id = row.getAttribute(ROW_ID_ATTR);
			if (id === null) return;
			row.style.order = String(rank.get(id) ?? tail + 1 + index);
			const hidden = wide && !open && folded.has(id);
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
		/* A build of the column may bring its own 更多 menu anchor. Adopt that one rather than
		   adding a second; only a column without it gets a row of ours. */
		const anchor = list.querySelector(MORE_ANCHOR_SELECTOR);
		let more = list.querySelector("[" + MORE_ATTR + "]");
		if (anchor !== null) {
			if (more !== null && more !== anchor) more.remove();
			more = anchor;
			more.setAttribute(MORE_ATTR, "");
			more.querySelector(TITLE_SELECTOR)?.setAttribute(LABEL_ATTR, "");
		} else if (wide && (folded.size > 0 || state.draggingId !== null)) {
			if (more === null) {
				more = buildMoreRow(rows[0]);
				more.setAttribute(OWN_ATTR, "");
				list.appendChild(more);
			}
		} else {
			if (more !== null) more.remove();
			more = null;
		}
		if (more === null) {
			state.lastSig = sigOf(rows, folded.size, wide);
			return;
		}
		if (wide) {
			more.classList.add(GRAB);
			more.draggable = true;
		} else {
			more.classList.remove(GRAB);
			more.removeAttribute("draggable");
		}
		more.style.order = String(at);
		const expanded = open && folded.size > 0;
		const label = expanded ? "收起" : "更多";
		const face = more.matches?.(ROW_SELECTOR) === true ? more : more.querySelector(ROW_SELECTOR);
		(face ?? more).setAttribute("aria-label", label);
		more.setAttribute("aria-expanded", expanded ? "true" : "false");
		more.classList.toggle(MORE_OPEN, expanded);
		const labelNode = more.querySelector("[" + LABEL_ATTR + "]");
		if (labelNode !== null && labelNode.textContent !== label) labelNode.textContent = label;
		state.lastSig = sigOf(rows, folded.size, wide);
	}
						const toggleBucket = () => {
				const snapshot = live();
				const present = new Set(snapshot.panels.map((panel) => panel.id));
				if (snapshot.prefs.folded.every((id) => !present.has(id))) return;
				commit({
					order: snapshot.prefs.order,
					folded: snapshot.prefs.folded,
					open: !snapshot.prefs.open
				});
			};
			const drop = (draggedId, targetId, placement) => {
				if (draggedId === null || targetId === null || draggedId === targetId) return;
				const snapshot = live();
				/* Dragging the bucket itself only moves where it sits among the other rows. */
				if (draggedId === MORE_ID) {
					const sequence = orderPanels(snapshot.panels, snapshot.prefs.order).map((panel) => panel.id).filter((id) => !snapshot.prefs.folded.includes(id));
					const at = sequence.indexOf(targetId);
					if (at < 0) return;
					commit({
						...snapshot.prefs,
						moreAt: placement === "after" ? at + 1 : at
					});
					return;
				}
				commit(applyPanelDrop(snapshot.prefs, snapshot.panels, draggedId, targetId, placement));
			};
			/** Delegated listeners, attached once per list element. */
			const bound = new WeakSet();
			function bind(list) {
				if (bound.has(list)) return;
				bound.add(list);
				list.addEventListener("click", (event) => {
					if (Date.now() < state.swallowUntil) {
						event.stopPropagation();
						event.preventDefault();
						return;
					}
					const more = event.target?.closest?.("[" + MORE_ATTR + "]");
					if (more === null || more === void 0) return;
					event.preventDefault();
					toggleBucket();
				}, true);
				list.addEventListener("dragstart", (event) => {
					const hit = hitOf(event.target, event.clientY);
					if (hit === null) return;
					state.draggingId = hit.id;
					const node = event.target?.closest?.("[" + ROW_ID_ATTR + "]") ?? event.target?.closest?.("[" + MORE_ATTR + "]");
					node?.classList.add(DRAGGING);
					if (event.dataTransfer != null) {
						event.dataTransfer.effectAllowed = "move";
						try {
							event.dataTransfer.setData("text/plain", hit.id);
						} catch {}
					}
					render();
				});
				list.addEventListener("dragover", (event) => {
					if (state.draggingId === null) return;
					event.preventDefault();
					if (event.dataTransfer != null) event.dataTransfer.dropEffect = "move";
					const hit = hitOf(event.target, event.clientY);
					if (hit !== null) setDrop(hit.id, hit.placement);
				});
				list.addEventListener("dragleave", (event) => {
					const related = event.relatedTarget;
					if (related instanceof Node && list.contains(related)) return;
					clearDrop();
				});
				list.addEventListener("drop", (event) => {
					if (state.draggingId === null) return;
					event.preventDefault();
					const dragged = state.draggingId;
					const target = state.overId;
					const placement = state.overPlacement;
					/* A browser may still deliver the click that ends the drag; it must not select the row. */
					swallowNextClick();
					endDrag();
					drop(dragged, target, placement ?? "before");
				});
				list.addEventListener("dragend", endDrag);
				list.addEventListener("pointerdown", (event) => {
					if (event.pointerType !== "touch") return;
					const hit = hitOf(event.target, event.clientY);
					if (hit === null) return;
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
				list.addEventListener("pointermove", (event) => {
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
				for (const type of ["pointerup", "pointercancel"]) list.addEventListener(type, (event) => {
					if (event.pointerType === "touch") finishGesture();
				});
				list.addEventListener("touchmove", (event) => {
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
						if (more.hasAttribute(OWN_ATTR) === true) more.remove();
						else {
							more.removeAttribute(MORE_ATTR);
							more.removeAttribute("aria-expanded");
							more.classList.remove(GRAB, DRAGGING, MORE_OPEN);
							more.style.order = "";
							more.querySelector("[" + LABEL_ATTR + "]")?.removeAttribute(LABEL_ATTR);
							more.querySelector(ROW_SELECTOR)?.removeAttribute("aria-label");
						}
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
				if (sigOf(rows, state.prefs.folded.filter((id) => present.has(id)).length, wide) === state.lastSig) return;
				render();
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
			/* One shared arrangement: adopt the Host's copy, upload a local one it does not have yet. */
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
					if (!isBlankPrefs(state.prefs)) await writeRemotePanelPrefs(state.prefs);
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
					let held = null;
					try {
						held = await awaitRemotePanel(since, controller.signal);
					} catch {
						held = null;
					}
					if (cancelled) return;
					if (held === null) {
						if (!hidden()) await sync();
						await new Promise((resolve) => setTimeout(resolve, PANEL_SYNC_INTERVAL_MS));
						continue;
					}
					since = held.revision;
					if (!hidden()) await sync(held.prefs);
				}
			};
			void loop();
			const onVisibility = () => {
				if (!hidden()) refresh();
			};
			document.addEventListener("visibilitychange", onVisibility);
			ctx.effect(() => () => {
				cancelled = true;
				controller.abort();
				clearInterval(ensureTimer);
				document.removeEventListener("visibilitychange", onVisibility);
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
