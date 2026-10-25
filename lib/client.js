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
/** The version this bundle was built for; the release script keeps it in step with package.json. */
const BUNDLE_VERSION = "0.2.4";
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
			open: false
		};
		const asIds = (value) => Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
		const asPrefs = (parsed) => ({
			order: asIds(parsed?.order),
			folded: asIds(parsed?.folded),
			open: parsed?.open === true
		});
		const isBlankPrefs = (prefs) => prefs.order.length === 0 && prefs.folded.length === 0 && !prefs.open;
		const samePrefs = (a, b) => a.open === b.open && a.order.join("\u0000") === b.order.join("\u0000") && a.folded.join("\u0000") === b.folded.join("\u0000");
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
		const noticeNode = () => typeof document === "undefined" ? null : document.querySelector("[" + NOTICE_ATTR + "]");
		const dropNotice = () => {
			noticeNode()?.remove();
		};
		/**
		* A page keeps running the bundle it fetched when it opened. When the Host reports a
		* different bundle on disk, the installed code is newer than this page — offer the
		* refresh instead of taking it, so nothing moves under the pointer.
		*/
		function showNotice() {
			if (typeof document === "undefined" || noticeNode() !== null) return;
			const box = document.createElement("div");
			box.className = NOTICE_CLASS;
			box.setAttribute(NOTICE_ATTR, "");
			const text = document.createElement("span");
			text.textContent = "侧栏收纳有新版本";
			const go = document.createElement("button");
			go.type = "button";
			go.className = NOTICE_CLASS + "-action";
			go.textContent = "刷新";
			go.addEventListener("click", () => {
				try {
					window.location.reload();
				} catch {}
			});
			const close = document.createElement("button");
			close.type = "button";
			close.className = NOTICE_CLASS + "-close";
			close.setAttribute("aria-label", "关闭");
			close.textContent = "\u00d7";
			close.addEventListener("click", dropNotice);
			box.appendChild(text);
			box.appendChild(go);
			box.appendChild(close);
			document.body.appendChild(box);
		}
		function noteRemote(remote) {
			/* The installed version is the first thing to compare: it answers even when the file
			   watcher on the Host half is the older one that cannot see a replaced bundle. */
			const version = typeof remote?.version === "string" ? remote.version : null;
			if (version !== null && version !== BUNDLE_VERSION) {
				showNotice();
				return;
			}
			const build = remote?.build;
			if (typeof build !== "string" || build === "") return;
			if (loadedBuild === null) {
				loadedBuild = build;
				return;
			}
			if (build === loadedBuild) return;
			loadedBuild = build;
			showNotice();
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
				noteRemote(parsed);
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
			noteRemote(parsed);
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
				open: prefs.open
			};
			if (prefs.folded.includes(targetId)) return {
				order: without,
				folded: insert(folded, targetId),
				open: prefs.open
			};
			return {
				order: insert(without, targetId),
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
		const css = ".dsh-tidy-grab{cursor:grab;-webkit-user-select:none;user-select:none}.dsh-tidy-grab:active{cursor:grabbing}.dsh-tidy-dragging{opacity:.4}.dsh-tidy-drop-before{box-shadow:inset 0 2px 0 0 var(--dsw-alias-state-business-primary)}.dsh-tidy-drop-after{box-shadow:inset 0 -2px 0 0 var(--dsw-alias-state-business-primary)}.dsh-tidy-drop-into{background:var(--dsw-alias-interactive-bg-hover);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}.dsh-tidy-chevron{display:inline-flex;align-items:center;justify-content:center;transition:transform .16s var(--ds-ease-in-out)}.dsh-tidy-more-open .dsh-tidy-chevron{transform:rotate(180deg)}"
			+ ".dsh-tidy-panel{position:fixed;z-index:2147483000;box-sizing:border-box;display:flex;flex-direction:column;min-width:288px;max-width:calc(100vw - 24px);padding:4px;border-radius:16px;box-shadow:0 0 0 .5px rgba(0,0,0,.04),0 3px 8px 0 rgba(0,0,0,.04),0 0 20px 0 rgba(0,0,0,.05)}"
			+ ".dsh-tidy-panel::before{content:\"\";position:absolute;inset:0;border-radius:16px;background:rgba(248,249,250,.58);backdrop-filter:blur(40px) saturate(1.5);-webkit-backdrop-filter:blur(40px) saturate(1.5);pointer-events:none}"
			+ ".dsh-tidy-panel-row{position:relative;z-index:1;display:flex;align-items:center;gap:6px;width:100%;height:34px;padding:6px 8px;border:0;border-radius:12px;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:grab}"
			+ ".dsh-tidy-panel-row:hover{background:rgba(15,17,21,.05)}"
			+ ".dsh-tidy-panel-icon{display:inline-flex;flex:none;align-items:center;justify-content:center;width:14px;height:14px;color:rgb(53,54,56)}"
			+ ".dsh-tidy-panel-icon svg{width:14px;height:14px}"
			+ ".dsh-tidy-panel-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}"
			+ ".dsh-tidy-notice{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:var(--dsw-alias-bg-elevated,#26262a);color:var(--dsw-alias-label-primary,#f5f5f5);box-shadow:0 8px 24px rgba(0,0,0,.4);font-size:12px}"
			+ ".dsh-tidy-notice-action,.dsh-tidy-notice-close{font:inherit;color:inherit;cursor:pointer;border-radius:6px;border:1px solid var(--dsw-alias-border-subtle,rgba(255,255,255,.16));background:transparent;padding:2px 8px}"
			+ ".dsh-tidy-notice-close{border:0;padding:0 2px;font-size:14px;line-height:1}";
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
			/** The dropdown the 更多 row opens. */
			const PANEL_ATTR = "data-tidy-panel";
			const MENU_CLASS = "dsh-tidy-panel";
			const MENU_ROW_CLASS = "dsh-tidy-panel-row";
			const MENU_ICON_CLASS = "dsh-tidy-panel-icon";
			const MENU_LABEL_CLASS = "dsh-tidy-panel-label";
			/** The update notice, outside the column so retiring never has to find it. */
			const NOTICE_ATTR = "data-tidy-notice";
			const NOTICE_CLASS = "dsh-tidy-notice";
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
					for (const row of [state.list, menuNode()]) {
						for (const node of row?.children ?? []) node.classList?.remove(DROP_BEFORE, DROP_AFTER, DROP_INTO);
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
					const menu = menuNode();
					if (id === MORE_ID) {
						list.querySelector("[" + MORE_ATTR + "]")?.classList.add(DROP_INTO);
						menu?.classList.add(DROP_INTO);
						return;
					}
					for (const node of [...list.children, ...(menu?.children ?? [])]) {
						if (node.getAttribute?.(ROW_ID_ATTR) === id) node.classList.add(placement === "after" ? DROP_AFTER : DROP_BEFORE);
					}
				};
				const swallowNextClick = () => {
					state.swallowUntil = Date.now() + 500;
				};
				/** Clear the gesture, its highlight and the dragged row's fade. */
				const endDrag = () => {
					state.draggingId = null;
					clearDrop();
					for (const node of [state.list, menuNode()]) {
						for (const row of node?.children ?? []) row.classList?.remove(DRAGGING);
					}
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
					if (node?.closest?.("[" + PANEL_ATTR + "]") != null) return {
						id: MORE_ID,
						placement: "into"
					};
					return null;
				};
				const hitAt = (x, y) => typeof document === "undefined" || typeof document.elementFromPoint !== "function" ? null : hitOf(document.elementFromPoint(x, y), y);
				/** What a render depends on; the 400ms re-scan compares it before doing the work. */
				const sigOf = (rows, foldedCount, wide) => rows.length + ":" + foldedCount + ":" + (state.prefs.open ? 1 : 0) + ":" + (wide ? 1 : 0) + ":" + (state.draggingId === null ? 0 : 1);
			/** A filed row, drawn as a menu item: the real row's icon and label, draggable like any row. */
			function buildMenuRow(real, id, label) {
				const button = document.createElement("button");
				button.type = "button";
				button.setAttribute("role", "menuitem");
				button.setAttribute(ROW_ID_ATTR, id);
				button.className = MENU_ROW_CLASS + " " + GRAB;
				button.setAttribute(LABEL_ATTR, "");
				const icon = document.createElement("span");
				icon.className = MENU_ICON_CLASS;
				icon.setAttribute("aria-hidden", "true");
				const glyph = real?.querySelector(GLYPH_SELECTOR) ?? null;
				if (glyph !== null) icon.innerHTML = glyph.innerHTML;
				const text = document.createElement("span");
				text.className = MENU_LABEL_CLASS;
				text.textContent = label;
				button.append(icon, text);
				return button;
			}
			/** Put the dropdown under the 更多 row it belongs to. */
			function placeMenu(menu, list) {
				const more = list.querySelector("[" + MORE_ATTR + "]");
				if (more === null) return;
				const box = more.getBoundingClientRect();
				menu.style.left = Math.round(box.left) + "px";
				menu.style.top = Math.round(box.bottom + 4) + "px";
			}
			/** The dropdown lives on the body, so it is found from the document and not from the column. */
			const menuNode = () => typeof document === "undefined" ? null : document.querySelector("[" + PANEL_ATTR + "]");
			/** Rebuild the dropdown for the filed rows, or take it away when there is nothing to show. */
			function renderMenu(rows, foldedIds, wide, expanded) {
				const list = state.list;
				if (list === null) return;
				let menu = menuNode();
				if (!expanded || !wide || foldedIds.length === 0) {
					if (menu !== null) menu.remove();
					return;
				}
				if (menu === null) {
					menu = document.createElement("div");
					menu.className = MENU_CLASS;
					menu.setAttribute("role", "menu");
					menu.setAttribute(PANEL_ATTR, "");
					document.body.appendChild(menu);
					bind(menu);
				}
				placeMenu(menu, list);
				const keep = new Set(foldedIds);
				for (const node of [...menu.children]) if (keep.has(node.getAttribute(ROW_ID_ATTR)) !== true) node.remove();
				foldedIds.forEach((id, index) => {
					let row = null;
					for (const node of menu.children) if (node.getAttribute(ROW_ID_ATTR) === id) row = node;
					if (row === null) {
						/* The real row is still in the column, hidden: it knows the label and the icon to show. */
						const real = rows.find((node) => node.getAttribute(ROW_ID_ATTR) === id) ?? null;
						row = buildMenuRow(real, id, real?.getAttribute("aria-label") ?? id);
						menu.appendChild(row);
					}
					row.style.order = String(index);
					row.draggable = true;
					row.classList.add(GRAB);
				});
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
			rows.forEach((row, index) => {
				const id = row.getAttribute(ROW_ID_ATTR);
				if (id === null) return;
				row.style.order = String(rank.get(id) ?? tail + index);
				const hidden = wide && folded.has(id);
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
			const expanded = state.prefs.open && folded.size > 0;
			if (more !== null) {
				/* A drop target, not a draggable row: it always stays under everything else. */
				more.classList.remove(GRAB);
				more.removeAttribute("draggable");
				more.style.order = String(tail + foldedIds.length);
				const face = more.matches?.(ROW_SELECTOR) === true ? more : more.querySelector(ROW_SELECTOR);
				(face ?? more).setAttribute("aria-label", "更多");
				more.setAttribute("aria-expanded", expanded ? "true" : "false");
				more.classList.toggle(MORE_OPEN, expanded);
			}
			renderMenu(rows, foldedIds, wide, expanded);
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
					const node = event.target?.closest?.("[" + ROW_ID_ATTR + "]");
					if (node?.closest?.("[" + PANEL_ATTR + "]") != null) {
						/* A dropdown row stands in for the real one, which React still owns. */
						event.preventDefault();
						event.stopPropagation();
						const id = node.getAttribute(ROW_ID_ATTR);
						const real = rowsOf(state.list ?? host).find((row) => row.getAttribute(ROW_ID_ATTR) === id);
						commit({
							order: state.prefs.order,
							folded: state.prefs.folded,
							open: false
						});
						real?.click?.();
						return;
					}
					const more = event.target?.closest?.("[" + MORE_ATTR + "]");
					if (more === null || more === void 0) return;
					event.preventDefault();
					toggleBucket();
				}, true);
				host.addEventListener("dragstart", (event) => {
					const hit = hitOf(event.target, event.clientY);
					if (hit === null || hit.id === MORE_ID) return;
					state.draggingId = hit.id;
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
					const target = state.overId;
					const placement = state.overPlacement;
					/* A browser may still deliver the click that ends the drag; it must not select the row. */
					swallowNextClick();
					endDrag();
					drop(dragged, target, placement ?? "before");
				});
				host.addEventListener("dragend", endDrag);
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
			/** A press anywhere outside the dropdown closes it. */
			const onDocumentDown = (event) => {
				if (state.prefs.open !== true) return;
				const node = event.target;
				if (node?.closest?.("[" + MORE_ATTR + "]") != null) return;
				if (node?.closest?.("[" + PANEL_ATTR + "]") != null) return;
				commit({
					order: state.prefs.order,
					folded: state.prefs.folded,
					open: false
				});
			};
			document.addEventListener("pointerdown", onDocumentDown, true);
			const placeOpenMenu = () => {
				const menu = menuNode();
				if (menu === null || state.list === null) return;
				placeMenu(menu, state.list);
			};
			window.addEventListener("resize", placeOpenMenu);
			window.addEventListener("scroll", placeOpenMenu, true);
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
				document.removeEventListener("pointerdown", onDocumentDown, true);
				window.removeEventListener("resize", placeOpenMenu);
				window.removeEventListener("scroll", placeOpenMenu, true);
				dropNotice();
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
				menuNode()?.remove();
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
				document.removeEventListener("pointerdown", onDocumentDown, true);
				window.removeEventListener("resize", placeOpenMenu);
				window.removeEventListener("scroll", placeOpenMenu, true);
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
