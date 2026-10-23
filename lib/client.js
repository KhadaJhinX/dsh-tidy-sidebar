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
			open: false
		};
		const asIds = (value) => Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
		const isBlankPrefs = (prefs) => prefs.order.length === 0 && prefs.folded.length === 0 && !prefs.open;
		const samePrefs = (a, b) => a.open === b.open && a.order.join("\u0000") === b.order.join("\u0000") && a.folded.join("\u0000") === b.folded.join("\u0000");
		function readPanelPrefs() {
			try {
				const raw = window.localStorage.getItem(PANEL_PREFS_KEY);
				if (raw === null) return EMPTY_PANEL_PREFS;
				const parsed = JSON.parse(raw);
				return {
					order: asIds(parsed?.order),
					folded: asIds(parsed?.folded),
					open: parsed?.open === true
				};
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
				if (!response.ok) return null;
				const parsed = await response.json();
				return {
					order: asIds(parsed?.order),
					folded: asIds(parsed?.folded),
					open: parsed?.open === true
				};
			} catch {
				return null;
			}
		}
		/** Absolute watch URL, resolved the same way the prefs route is. */
		function panelWatchUrl(since) {
			const href = routeUrl(PANEL_WATCH_ROUTE);
			if (typeof URL !== "function") return null;
			try {
				const url = new URL(href, typeof document === "undefined" ? void 0 : document.baseURI);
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
				prefs: Array.isArray(parsed?.order) ? {
					order: asIds(parsed.order),
					folded: asIds(parsed.folded),
					open: parsed.open === true
				} : null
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
			const ids = orderPanels(panels, prefs.order).map((panel) => panel.id);
			const without = ids.filter((id) => id !== draggedId);
			const folded = prefs.folded.filter((id) => id !== draggedId);
			if (targetId === MORE_ID) return {
				order: without,
				folded: [draggedId, ...folded],
				open: prefs.open
			};
			if (prefs.folded.includes(targetId)) {
				const at = folded.indexOf(targetId);
				const nextFolded = folded.slice();
				nextFolded.splice(placement === "after" ? at + 1 : at, 0, draggedId);
				return {
					order: without,
					folded: nextFolded,
					open: prefs.open
				};
			}
			const at = without.indexOf(targetId);
			const nextOrder = without.slice();
			nextOrder.splice(at < 0 ? nextOrder.length : placement === "after" ? at + 1 : at, 0, draggedId);
			return {
				order: nextOrder,
				folded,
				open: prefs.open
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
		const findList = () => {
			if (typeof document === "undefined") return null;
			return document.querySelector(LIST_SELECTOR);
		};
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
		/** Copy a real row's classes so the bucket row is indistinguishable from the rest. */
		const rowClassesOf = (sample) => {
			const classes = [];
			for (const name of sample?.classList ?? []) if (!/Active$/i.test(name)) classes.push(name);
			return classes;
		};
		/** The 更多 row: same classes as a real row, a chevron glyph and a label. */
		function buildMoreRow(sample, wide) {
			const button = document.createElement("button");
			button.type = "button";
			button.setAttribute(MORE_ATTR, "");
			for (const name of rowClassesOf(sample)) button.classList.add(name);
			button.classList.add(GRAB);
			if (wide) {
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
			}
			return button;
		}
		//#endregion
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
				order: options.order ?? 0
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
				for (const row of state.list === null ? [] : state.list.children) {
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
			const rowIdAt = (x, y) => {
				if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
				const node = document.elementFromPoint(x, y);
				if (node === null) return null;
				const more = node.closest?.("[" + MORE_ATTR + "]");
				if (more !== null && more !== void 0) return {
					id: MORE_ID,
					placement: "into"
				};
				const row = node.closest?.("[" + ROW_ID_ATTR + "]");
				if (row === null || row === void 0) return null;
				const id = row.getAttribute(ROW_ID_ATTR);
				if (typeof id !== "string" || id === "") return null;
				return {
					id,
					placement: placementOn(row, y)
				};
			};
			/** Rows ranked by the stored arrangement; the bucket rows sit after the rest. */
			function render() {
				const list = state.list;
				if (list === null) return;
				const rows = rowsOf(list);
				const wide = rows.length > 0 && rows[0].querySelector(TITLE_SELECTOR) !== null;
				rows.forEach((row, index) => {
					const panel = state.panels[index];
					if (panel === void 0) row.removeAttribute(ROW_ID_ATTR);
					else row.setAttribute(ROW_ID_ATTR, panel.id);
				});
				const ordered = orderPanels(state.panels, state.prefs.order).map((panel) => panel.id);
				const rank = new Map(ordered.map((id, index) => [id, index]));
				/* Ids can survive from another profile or a removed plugin; only the ones still
				   on screen may keep the bucket alive, or 更多 would sit there empty. */
				const present = new Set(state.panels.map((panel) => panel.id));
				const folded = new Set(state.prefs.folded.filter((id) => present.has(id)));
				const open = state.prefs.open;
				rows.forEach((row, index) => {
					const id = row.getAttribute(ROW_ID_ATTR);
					if (id === null) return;
					row.style.order = String(rank.has(id) ? rank.get(id) : ordered.length + index);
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
				const needed = wide && (folded.size > 0 || state.draggingId !== null);
				let more = list.querySelector("[" + MORE_ATTR + "]");
				if (!needed) {
					if (more !== null) more.remove();
					state.lastSig = "";
					return;
				}
				if (more === null) {
					more = buildMoreRow(rows[0], wide);
					list.appendChild(more);
				}
				if (list.lastElementChild !== more) list.appendChild(more);
				more.style.order = "999999";
				const expanded = open && folded.size > 0;
				const label = expanded ? "收起" : "更多";
				more.setAttribute("aria-label", label);
				more.setAttribute("aria-expanded", expanded ? "true" : "false");
				more.classList.toggle(MORE_OPEN, expanded);
				more.classList.toggle(GRAB, wide);
				const labelNode = more.querySelector("[" + LABEL_ATTR + "]");
				if (labelNode !== null && labelNode.textContent !== label) labelNode.textContent = label;
				state.lastSig = rows.length + ":" + folded.size + ":" + (open ? 1 : 0);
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
					const row = event.target?.closest?.("[" + ROW_ID_ATTR + "]");
					if (row === null || row === void 0) return;
					const id = row.getAttribute(ROW_ID_ATTR);
					if (typeof id !== "string" || id === "") return;
					state.draggingId = id;
					row.classList.add(DRAGGING);
					if (event.dataTransfer !== null && event.dataTransfer !== void 0) {
						event.dataTransfer.effectAllowed = "move";
						try {
							event.dataTransfer.setData("text/plain", id);
						} catch {}
					}
					render();
				});
				list.addEventListener("dragover", (event) => {
					if (state.draggingId === null) return;
					event.preventDefault();
					if (event.dataTransfer !== null && event.dataTransfer !== void 0) event.dataTransfer.dropEffect = "move";
					const more = event.target?.closest?.("[" + MORE_ATTR + "]");
					if (more !== null && more !== void 0) {
						setDrop(MORE_ID, "into");
						return;
					}
					const row = event.target?.closest?.("[" + ROW_ID_ATTR + "]");
					if (row === null || row === void 0) return;
					const id = row.getAttribute(ROW_ID_ATTR);
					if (typeof id !== "string" || id === "") return;
					setDrop(id, placementOn(row, event.clientY));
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
					state.draggingId = null;
					clearDrop();
					for (const node of list.children) node.classList?.remove(DRAGGING);
					/* A browser may still deliver the click that ends the drag; it must not select the row. */
					swallowNextClick();
					drop(dragged, target, placement ?? "before");
					render();
				});
				list.addEventListener("dragend", () => {
					state.draggingId = null;
					clearDrop();
					for (const node of list.children) node.classList?.remove(DRAGGING);
					render();
				});
				list.addEventListener("pointerdown", (event) => {
					if (event.pointerType !== "touch") return;
					const row = event.target?.closest?.("[" + ROW_ID_ATTR + "]");
					if (row === null || row === void 0) return;
					const id = row.getAttribute(ROW_ID_ATTR);
					if (typeof id !== "string" || id === "") return;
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
					const hit = rowIdAt(event.clientX, event.clientY);
					if (hit === null) {
						clearDrop();
						return;
					}
					setDrop(hit.id, hit.placement);
				});
				list.addEventListener("pointerup", (event) => {
					if (event.pointerType !== "touch") return;
					finishGesture();
				});
				list.addEventListener("pointercancel", (event) => {
					if (event.pointerType !== "touch") return;
					finishGesture();
				});
				list.addEventListener("touchmove", (event) => {
					if (state.gesture === null || !state.gesture.armed) return;
					if (event.cancelable) event.preventDefault();
				}, { passive: false });
			}
			/** Find the column when it appears (boot, layout switch, remount) and keep it rendered. */
			function ensure() {
				const list = findList();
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
				const folded = new Set(state.prefs.folded.filter((id) => present.has(id)));
				const sig = rows.length + ":" + folded.size + ":" + (state.prefs.open ? 1 : 0) + ":" + (wide ? 1 : 0) + ":" + (state.draggingId === null ? 0 : 1);
				if (sig === state.lastSig) return;
				render();
			}
			const syncPanels = () => {
				state.panels = panelsOf(ctx);
				state.lastSig = "";
				ensure();
			};
			try {
				ctx.effect(() => ctx.slots.subscribe("sidebar.panellist", syncPanels), "tidy-sidebar: panel entries");
			} catch {}
			syncPanels();
			const ensureTimer = setInterval(ensure, ENSURE_INTERVAL_MS);
			/* One shared arrangement: adopt the Host's copy, upload a local one it does not have yet. */
			const sync = async (adopted) => {
				const remote = adopted ?? await readRemotePanelPrefs();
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
				state.lastSig = "";
				ensure();
			};
			const controller = typeof AbortController === "function" ? new AbortController() : null;
			const hidden = () => typeof document !== "undefined" && document.hidden === true;
			let cancelled = false;
			const loop = async () => {
				let since = -1;
				while (!cancelled) {
					let held = null;
					try {
						held = await awaitRemotePanel(since, controller?.signal);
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
				if (document.hidden === true) return;
				state.lastSig = "";
				ensure();
			};
			document.addEventListener("visibilitychange", onVisibility);
			ctx.effect(() => () => {
				cancelled = true;
				controller?.abort();
				clearInterval(ensureTimer);
				document.removeEventListener("visibilitychange", onVisibility);
			}, "tidy-sidebar: decoration lifetime");
		}
		const inject = ["slots"];
		/** Decorate the built-in column; the column itself is not ours to render. */
		function apply(ctx) {
			decorate(ctx);
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
