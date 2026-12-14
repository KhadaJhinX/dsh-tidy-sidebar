// Dependency-free test for lib/client.js.
//
// The bundle no longer renders a React tree: it decorates the column the
// built-in sidebar already rendered. So this test builds a stand-in column made
// of plain elements carrying the built-in css-module class names, boots the
// bundle against a minimal DOM shim, and drives the delegated drag / touch /
// click listeners it installs on that list. Each scenario boots a fresh copy of
// the bundle, so no state leaks between them. Run with
// `node test/render.test.mjs`.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TARGET = process.env.CLIENT_JS ?? fileURLToPath(new URL("../lib/client.js", import.meta.url));
const code = readFileSync(TARGET, "utf8");
const STORE_KEY = "dsh.sidebar.panelPrefs.v1";

/* ---------- timers, under the test's control ---------- */
/* The bundle keeps one retry timer and one long-press timer; neither may run on
   its own, or the test would depend on wall-clock timing. */
const timers = new Map();
let timerSeq = 0;
globalThis.setTimeout = (fn, ms) => {
  const id = ++timerSeq;
  timers.set(id, { fn, ms });
  return id;
};
globalThis.clearTimeout = (id) => {
  timers.delete(id);
};
/* The bundle arranges the column from a MutationObserver, so the stand-in document tells
   every observing node when children change and the test decides when to deliver. */
const observed = new Set();
class MutationObserverStub {
  constructor(callback) {
    this.callback = callback;
    this.targets = [];
    this.pending = false;
  }
  observe(target) {
    this.targets.push(target);
    observed.add(this);
  }
  disconnect() {
    observed.delete(this);
    this.targets.length = 0;
  }
}
globalThis.MutationObserver = MutationObserverStub;
const within = (node, ancestor) => {
  for (let cursor = node; cursor !== null; cursor = cursor.parent) if (cursor === ancestor) return true;
  return false;
};
/** One mutation reached every observer watching the node or an ancestor of it. */
const mutated = (node) => {
  for (const observer of observed) if (observer.targets.some((target) => within(node, target))) observer.pending = true;
};
/** Fire the short timers (long press), never the long retry one. */
const flushShort = () => {
  for (const [id, timer] of [...timers]) {
    if (timer.ms > 500) continue;
    timers.delete(id);
    timer.fn();
  }
};
/** Fire the retry timer so the held watch is attempted again. */
const flushRetry = () => {
  for (const [id, timer] of [...timers]) {
    if (timer.ms <= 500) continue;
    timers.delete(id);
    timer.fn();
  }
};
/** Deliver the queued mutations; the bundle's own edits queue another round, so this loops. */
const flushObserver = () => {
  for (let round = 0; round < 4; round += 1) {
    const due = [...observed].filter((observer) => observer.pending);
    if (due.length === 0) return;
    for (const observer of due) {
      observer.pending = false;
      observer.callback([], observer);
    }
  }
};
/** Move the boot clock past the fallback timers that reveal the column. */
const settleBoot = () => {
  flushShort();
  flushRetry();
};
const tick = async () => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};

/* ---------- a DOM small enough to reason about ---------- */
const CLASS_STAR = /^\[class\*="(.*)"\]$/;
const ATTR_ONLY = /^\[([\w-]+)\]$/;
const TAG_ATTR_EQ = /^([a-zA-Z]+)\[([\w-]+)="(.*)"\]$/;
const ATTR_EQ = /^\[([\w-]+)="(.*)"\]$/;
const TAG_ONLY = /^([a-zA-Z]+)$/;
const matches = (el, selector) => {
  // A selector list is one query in the DOM: any branch matching is a match.
  if (selector.includes(",")) return selector.split(",").some((part) => matches(el, part.trim()));
  const star = CLASS_STAR.exec(selector);
  if (star !== null) return el.className.includes(star[1]);
  const attr = ATTR_ONLY.exec(selector);
  if (attr !== null) return el.hasAttribute(attr[1]);
  const equal = ATTR_EQ.exec(selector);
  if (equal !== null) return el.getAttribute(equal[1]) === equal[2];
  const bare = TAG_ONLY.exec(selector);
  if (bare !== null) return el.tagName === bare[1].toUpperCase();
  const tagged = TAG_ATTR_EQ.exec(selector);
  if (tagged !== null) return el.tagName === tagged[1].toUpperCase() && el.getAttribute(tagged[2]) === tagged[3];
  throw new Error("unsupported selector: " + selector);
};

class ClassList {
  constructor(el) {
    this.el = el;
  }
  add(...names) {
    for (const name of names) if (typeof name === "string" && name !== "") this.el.classes.add(name);
  }
  remove(...names) {
    for (const name of names) this.el.classes.delete(name);
  }
  contains(name) {
    return this.el.classes.has(name);
  }
  toggle(name, force) {
    const on = force === void 0 ? !this.contains(name) : force === true;
    if (on) this.add(name);
    else this.remove(name);
    return on;
  }
  get value() {
    return [...this.el.classes].join(" ");
  }
  [Symbol.iterator]() {
    return this.el.classes[Symbol.iterator]();
  }
}

class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.classes = new Set();
    this.classList = new ClassList(this);
    this.style = {};
    this.children = [];
    this.parent = null;
    this.attrs = new Map();
    /* dataset writes through to data-* attributes, like a browser, so the bundle's own
       dedupe query and this file's assertions can see what it set. */
    const el = this;
    this.dataset = new Proxy({}, {
      get(target, prop) {
        return target[prop];
      },
      set(target, prop, value) {
        target[prop] = String(value);
        el.attrs.set("data-" + String(prop).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), String(value));
        return true;
      }
    });
    this.listeners = new Map();
    this.textContent = "";
    this.rect = { top: 0, height: 36, left: 0, width: 240 };
  }
  get className() {
    return [...this.classes].join(" ");
  }
  set className(value) {
    this.classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  get lastElementChild() {
    return this.children.length === 0 ? null : this.children[this.children.length - 1];
  }
  get parentElement() {
    return this.parent;
  }
  cloneNode(deep = false) {
    const copy = new El(this.tagName);
    copy.classes = new Set(this.classes);
    copy.classList = new ClassList(copy);
    for (const [name, value] of this.attrs) copy.attrs.set(name, value);
    copy.textContent = this.textContent;
    copy.rect = { ...this.rect };
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }
  contains(node) {
    for (let cursor = node; cursor !== null && cursor !== void 0; cursor = cursor.parent) if (cursor === this) return true;
    return false;
  }
  insertBefore(node, ref) {
    if (node.parent !== null) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    const at = ref === null || ref === void 0 ? this.children.length : this.children.indexOf(ref);
    node.parent = this;
    this.children.splice(at < 0 ? this.children.length : at, 0, node);
    mutated(this);
    return node;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matches(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  appendChild(child) {
    if (child.parent !== null) child.parent.children.splice(child.parent.children.indexOf(child), 1);
    child.parent = this;
    this.children.push(child);
    mutated(this);
    return child;
  }
  remove() {
    const parent = this.parent;
    if (parent === null) return;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parent = null;
    mutated(parent);
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  hasAttribute(name) {
    return this.attrs.has(name);
  }
  removeAttribute(name) {
    this.attrs.delete(name);
  }
  matches(selector) {
    return matches(this, selector);
  }
  closest(selector) {
    let node = this;
    while (node !== null) {
      if (matches(node, selector)) return node;
      node = node.parent;
    }
    return null;
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (matches(child, selector)) return child;
      const deep = child.querySelector(selector);
      if (deep !== null) return deep;
    }
    return null;
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }
  getBoundingClientRect() {
    return this.rect;
  }
}

/* ---------- a clock the test can move ---------- */
let clockSkew = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + clockSkew;
/** Move past the window in which a drop swallows the following click. */
const advance = (ms) => {
  clockSkew += ms;
};

/* ---------- storage and the host routes ---------- */
const storage = new Map();
const session = new Map();
const posted = [];
let remoteState = null;
let watchSupported = false;
let revisionState = 1;
const heldWatches = [];
let prefsReads = 0;
let watchRequests = 0;
/** What the Host reports as the installed bundle; changes when an update lands. */
/** Every request the bundle made, for failure details. */
const fetchLog = [];
const watchPayload = () =>
  remoteState === null
    ? { revision: revisionState }
    : { ...remoteState, revision: revisionState };
const bumpWatches = () => {
  revisionState += 1;
  for (const resolve of heldWatches.splice(0)) {
    resolve({ ok: true, status: 200, json: async () => watchPayload() });
  }
};
const setRemote = (next) => {
  remoteState = next;
  bumpWatches();
};
globalThis.fetch = async (url, init) => {
  const method = init?.method ?? "GET";
  fetchLog.push(method + " " + String(url) + " rev=" + revisionState + (watchSupported ? " wOn" : " wOff"));
  if (method === "POST") {
    const body = JSON.parse(init.body);
    posted.push(body);
    remoteState = { order: body.order, folded: body.folded };
    bumpWatches();
    return { ok: true, status: 200, json: async () => ({ ...body, revision: revisionState }) };
  }
  const target = String(url);
  if (target.includes("/watch")) {
    watchRequests += 1;
    if (!watchSupported) return { ok: false, status: 404, json: async () => ({}) };
    const since = Number(new URL(target, "http://test.local/").searchParams.get("since"));
    if (since !== revisionState) return { ok: true, status: 200, json: async () => watchPayload() };
    return new Promise((resolve) => heldWatches.push(resolve));
  }
  if (remoteState === null) return { ok: false, status: 404, json: async () => ({}) };
  prefsReads += 1;
  return { ok: true, status: 200, json: async () => ({ ...remoteState }) };
};
const sessionStorageStub = {
  getItem: (key) => (session.has(key) ? session.get(key) : null),
  setItem: (key, value) => session.set(key, String(value)),
  removeItem: (key) => session.delete(key),
};
const localStorageStub = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

/* ---------- the stand-in column ---------- */
const PANELS = [
  { id: "plugins", order: 10, label: "插件" },
  { id: "plugin-market", order: 20, label: "插件市场" },
  { id: "schedules", order: 30, label: "自动化任务" },
  { id: "im-bot", order: 40, label: "IM机器人" },
  { id: "context-insight", order: 50, label: "上下文洞察" },
  { id: "purge", order: 60, label: "Purge" },
  { id: "memory", order: 70, label: "记忆系统" },
  { id: "skills", order: 80, label: "技能管理" },
];
/** What the built-in column renders: one button per registered panel. */
function buildColumn({ wide = true, anchor = true, wrap = false, omit = [] } = {}) {
  const list = new El("nav");
  list.className = "_2H3hWW_panelList";
  list.setAttribute("aria-label", "panels.label");
  PANELS.slice().sort((a, b) => a.order - b.order).filter((panel) => omit.includes(panel.id) === false).forEach((panel, index) => {
    const row = new El("button");
    row.className = "_2H3hWW_panelRow";
    row.setAttribute("type", "button");
    row.setAttribute("aria-label", panel.label);
    row.rect = { top: 100 + index * 40, height: 36 };
    const glyph = new El("span");
    glyph.className = "_2H3hWW_panelGlyph";
    /* A panel icon the way a plugin draws one: inline SVG whose paint points at ids it declares
       itself — dsh-context masks a full-viewBox rect exactly like this. The ids are what make a
       copy of the icon a hazard, because ids are document-global. */
    const mask = new El("mask");
    mask.setAttribute("id", panel.id + "-sheet-hole");
    const paint = new El("rect");
    paint.setAttribute("mask", "url(#" + panel.id + "-sheet-hole)");
    const use = new El("use");
    use.setAttribute("href", "#" + panel.id + "-sheet-hole");
    glyph.append(mask, paint, use);
    row.appendChild(glyph);
    if (wide) {
      const title = new El("span");
      title.className = "_2H3hWW_panelTitle _2H3hWW_wide";
      title.textContent = panel.label;
      row.appendChild(title);
    }
    if (wrap) {
      const entry = new El("div");
      entry.className = "_2H3hWW_panelEntry _2H3hWW_panelEntryWide";
      entry.appendChild(row);
      /* The Host draws the unpin control beside the row it pins, not inside it. Its glyph
         declares an id of its own, so a copy of it has to take one too. */
      const pin = new El("button");
      pin.className = "_2H3hWW_panelUnpin";
      pin.setAttribute("type", "button");
      pin.setAttribute("aria-label", "取消固定" + panel.label);
      const pinGlyph = new El("svg");
      pinGlyph.setAttribute("id", panel.id + "-unpin-glyph");
      const pinUse = new El("use");
      pinUse.setAttribute("href", "#" + panel.id + "-unpin-glyph");
      pinGlyph.appendChild(pinUse);
      pin.appendChild(pinGlyph);
      entry.appendChild(pin);
      list.appendChild(entry);
    } else list.appendChild(row);
  });
  /* Newer columns render 更多 themselves: a menu anchor wrapping a row-shaped button. */
  if (anchor) {
    const holder = new El("span");
    holder.className = "_wtg9ga_moreAnchor";
    /* Below the last row, so geometry-based targeting can be told from row targeting. */
    holder.rect = { top: 100 + PANELS.length * 40, height: 36, left: 0, width: 240 };
    const button = new El("button");
    button.className = "_wtg9ga_panelRow";
    button.setAttribute("type", "button");
    button.setAttribute("aria-label", "更多");
    button.setAttribute("aria-haspopup", "menu");
    const glyph = new El("span");
    glyph.className = "_wtg9ga_panelGlyph";
    button.appendChild(glyph);
    const title = new El("span");
    title.className = "_wtg9ga_panelTitle _wtg9ga_wide";
    title.textContent = "更多";
    button.appendChild(title);
    holder.appendChild(button);
    if (wrap) {
      const entry = new El("div");
      entry.className = "_2H3hWW_panelEntry _2H3hWW_panelEntryWide";
      entry.appendChild(holder);
      list.appendChild(entry);
    } else list.appendChild(holder);
  }
  return list;
}

/* ---------- boot one fresh copy of the bundle ---------- */
/* Cordis hands back a disposer per effect; a boot must run them, or the previous
   instance keeps its watch loop alive and pollutes the next scenario. */
let disposers = [];
const ctx = {
  effect: (fn) => {
    const dispose = fn();
    if (typeof dispose === "function") disposers.push(dispose);
    return dispose;
  },
  slots: {
    entriesOfSlot: (name) => (name === "sidebar.panellist" ? PANELS.map((panel) => ({ options: panel })) : []),
    subscribe: () => () => {},
  },
};
let doc = null;
let column = null;
/* The region the list scrolls inside, exactly as the Host nests it. */
let surfaceEl = null;
let winStub = null;
function boot({ wide = true, prefs = null, anchor = true, wrap = false, omit = [] } = {}) {
  for (const dispose of disposers.splice(0)) dispose();
  timers.clear();
  heldWatches.length = 0;
  storage.clear();
  posted.length = 0;
  prefsReads = 0;
  watchRequests = 0;
  fetchLog.length = 0;
  remoteState = null;
  watchSupported = false;
  revisionState = 1;
  session.clear();
  if (prefs !== null) storage.set(STORE_KEY, JSON.stringify(prefs));
  const documentListeners = new Map();
  const windowListeners = new Map();
  const html = new El("html");
  const head = new El("head");
  html.appendChild(head);
  const body = new El("body");
  html.appendChild(body);
  let hitElement = null;
  doc = {
    baseURI: "http://test.local/",
    hidden: false,
    head,
    body,
    documentElement: html,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    querySelector: (selector) => html.querySelector(selector),
    querySelectorAll: (selector) => html.querySelectorAll(selector),
    elementFromPoint: () => hitElement,
    setHit: (el) => {
      hitElement = el;
    },
    addEventListener: (type, fn) => {
      const list = documentListeners.get(type) ?? [];
      list.push(fn);
      documentListeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = documentListeners.get(type);
      if (list === void 0) return;
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    emit: (type, event) => {
      for (const fn of [...(documentListeners.get(type) ?? [])]) fn(event);
    },
  };
  column = buildColumn({
    wide,
    anchor,
    wrap,
    omit
  });
  surfaceEl = new El("div");
  surfaceEl.className = "_wtg9ga_scrollArea";
  surfaceEl.appendChild(column);
  html.appendChild(surfaceEl);
  let exported = null;
  const win = {
    localStorage: localStorageStub,
    sessionStorage: sessionStorageStub,
    addEventListener: (type, fn) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = windowListeners.get(type);
      if (list === void 0) return;
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    emit: (type, event) => {
      for (const fn of [...(windowListeners.get(type) ?? [])]) fn(event);
    },
    __ModuleLoader__: {
      load({ factory }) {
        exported = factory(() => {
          throw new Error("the decorating half must not require anything");
        });
      },
    },
  };
  winStub = win;
  new Function("window", "document", "console", code)(win, doc, console);
  exported.apply(ctx);
  return exported;
}

/* ---------- helpers over the rendered column ---------- */
const rows = () => column.children.filter((node) => node.hasAttribute("data-tidy-id"));
const rowOf = (id) => rows().find((node) => node.getAttribute("data-tidy-id") === id) ?? null;
/* The bucket row is the column's own 更多 anchor: this plugin marks nothing of its own. */
const more = () => anchorEl();
const moreRow = () => {
  const node = more();
  if (node === null) throw new Error("expected a 更多 row");
  return node;
};
const rankOrder = () =>
  rows()
    .slice()
    .sort((a, b) => Number(a.style.order) - Number(b.style.order))
    .map((node) => node.getAttribute("data-tidy-id"));
const hiddenIds = () =>
  rows()
    .filter((node) => node.style.display === "none")
    .map((node) => node.getAttribute("data-tidy-id"));
const stored = () => JSON.parse(storage.get(STORE_KEY) ?? "null");
const anchorEl = () => column.querySelector('[class*="moreAnchor"]');
/** The clickable face of the bucket row: ours is the button, the column's is wrapped. */
const moreFace = () => {
  const node = more();
  if (node === null) throw new Error("expected a 更多 row");
  return node.matches?.('[class*="panelRow"]') === true ? node : node.querySelector('[class*="panelRow"]') ?? node;
};
const ownRows = () => column.children.filter((node) => node.hasAttribute("data-tidy-own"));
/**
 * The dropdown the column draws when its 更多 row is pressed: a surface of item
 * wrappers, holding the column's own two actions.
 *
 */
const officialMenu = () => {
  const menu = new El("div");
  menu.className = "_surface_ri079_1 _list_4ub78_7 _wtg9ga_moreMenu _portal_4ub78_41";
  menu.setAttribute("role", "menu");
  const material = new El("div");
  material.className = "_material_ri079_21";
  menu.appendChild(material);
  /* The items live in a scrolling viewport inside the surface, exactly as the column draws them. */
  const viewport = new El("div");
  viewport.className = "_viewport_4ub78_19";
  menu.appendChild(viewport);
  for (const label of ["浏览更多插件", "创建你的插件"]) {
    const wrap = new El("div");
    wrap.className = "_itemWrap_4ub78_90";
    const item = new El("button");
    item.className = "_item_4ub78_90";
    item.setAttribute("type", "button");
    item.setAttribute("role", "menuitem");
    const icon = new El("span");
    icon.className = "_itemIcon_4ub78_148";
    item.appendChild(icon);
    const text = new El("span");
    text.className = "_itemLabel_4ub78_190";
    text.textContent = label;
    item.appendChild(text);
    wrap.appendChild(item);
    viewport.appendChild(wrap);
  }
  return menu;
};
/** Press 更多: the column appends its dropdown, and the next scan mirrors the bucket into it. */
const openMenu = () => {
  doc.body.appendChild(officialMenu());
  flushObserver();
};
const closeMenu = () => {
  menu()?.remove();
};
const menu = () => doc.body.querySelector('[class*="moreMenu"]');
/** The list the dropdown's items sit in. */
const menuList = () => menu()?.querySelector('[class*="viewport"]') ?? menu();
/** The rows this plugin mirrored into it, in bucket order, in the order they are drawn. */
const menuRows = () => (menuList()?.children ?? []).filter((node) => node.hasAttribute("data-tidy-own"));
/** The mirror of one filed row, wherever the bucket happens to put it. */
const mirrorOf = (id) => menuRows().find((node) => node.getAttribute("data-tidy-id") === id) ?? null;
/** Every id an icon declares or points at, in the order it draws itself. */
const glyphIdFacts = (node) => {
  const ids = [];
  const refs = [];
  const walk = (el) => {
    const id = el.getAttribute("id");
    if (id !== null) ids.push(id);
    for (const attribute of ["mask", "fill", "href", "xlink:href"]) {
      const value = el.getAttribute(attribute);
      if (typeof value === "string" && value.includes("#")) refs.push(value);
    }
    for (const child of el.children) walk(child);
  };
  if (node !== null) walk(node);
  return { ids, refs };
};
/** Every id in the stand-in document, so a copy that kept one shows up as a duplicate. */
const documentIds = () => {
  const seen = [];
  const duplicated = [];
  const walk = (el) => {
    const id = el.getAttribute?.("id");
    if (typeof id === "string" && id !== "") {
      if (seen.includes(id)) duplicated.push(id);
      else seen.push(id);
    }
    for (const child of el.children ?? []) walk(child);
  };
  walk(doc.body);
  return { total: seen.length, duplicated };
};
/** The dropdown's own items, the ones the column put there. */
const officialItems = () =>
  (menuList()?.children ?? []).filter(
    (node) => node.classList.contains("_itemWrap_4ub78_90") && node.hasAttribute("data-tidy-own") !== true,
  );
const dragStartNode = (node) =>
  fire("dragstart", baseEvent(node, { dataTransfer: { setData() {}, effectAllowed: "", dropEffect: "" } }));
/** Walk up to the element a delegated listener sits on, the way a bubbling event would. */
const under = (node, host) => {
  let cursor = node;
  while (cursor != null) {
    if (cursor === host) return true;
    cursor = cursor.parent;
  }
  return false;
};
/* Events bubble: hand each one to the nearest ancestor that listens for it, the way a browser
   would. The plugin binds the column's scrolling region rather than the list, so a dispatch that
   starts on a row still reaches it. */
const fire = (type, event) => {
  let node = event.target;
  while (node !== null && node !== void 0) {
    const listeners = node.listeners?.get(type);
    if (listeners !== undefined && listeners.length > 0) {
      for (const fn of listeners) fn(event);
      return;
    }
    node = node.parent ?? null;
  }
};
const baseEvent = (target, extra) => ({
  target,
  preventDefault() {},
  stopPropagation() {},
  ...extra,
});
const dragStartOn = (node) =>
  fire("dragstart", baseEvent(node, { dataTransfer: { setData() {}, effectAllowed: "", dropEffect: "" } }));
const dragStart = (id) =>
  fire("dragstart", baseEvent(rowOf(id), { dataTransfer: { setData() {}, effectAllowed: "", dropEffect: "" } }));
const dragOver = (target, clientY) => fire("dragover", baseEvent(target, { clientY, dataTransfer: { dropEffect: "" } }));
const topOrder = () => rows().reduce((top, row) => Math.max(top, Number(row.style.order ?? 0)), 0);
const dropOn = (target, clientY) => fire("drop", baseEvent(target, { clientY, dataTransfer: { dropEffect: "" } }));
const dragEnd = () => fire("dragend", baseEvent(column, {}));
/** A drag the browser ended without ever delivering a drop, which is what a reorder does. */
const dragEndUndelivered = () => fire("dragend", baseEvent(column, { dataTransfer: { dropEffect: "none" } }));
const pressEscape = () => doc.emit("keydown", { key: "Escape" });
const click = (target) => fire("click", baseEvent(target, {}));
const pointer = (type, target, extra) =>
  fire(type, baseEvent(target, { pointerType: "touch", clientX: 60, clientY: 110, cancelable: true, ...extra }));

const results = [];
const check = (name, pass, detail) => results.push({ name, pass: pass === true, detail });

/* ---------- 1. the column is decorated in place ---------- */
boot();
check("every row is tagged with its panel id", rows().length === 8, "rows: " + rows().length);
check(
  "rows are ranked by the slot order before anything is stored",
  rankOrder().join(",") === PANELS.map((p) => p.id).join(","),
  rankOrder().join(","),
);
check("an empty bucket draws no 更多 row of its own", ownRows().length === 0, "own rows: " + ownRows().length);
check(
  "rows are grab-enabled in wide mode",
  rows().every((node) => node.classList.contains("dsh-tidy-grab") && node.draggable === true),
  "",
);
check("no arrangement is stored until the user moves something", stored() === null, String(stored()));

/* ---------- 2. mouse drag reorders and persists ---------- */
dragStart("skills");
dragOver(rowOf("plugins"), 105);
check("hovering the top half of a row draws an edge above it", rowOf("plugins").classList.contains("dsh-tidy-drop-before"), "");
dropOn(rowOf("plugins"), 105);
dragEnd();
check("dropping above a row moves the row there", rankOrder()[0] === "skills", rankOrder().join(","));
check("the arrangement is stored locally", stored()?.order?.[0] === "skills", JSON.stringify(stored()));
check("the arrangement is written to the host", posted.length === 1 && posted[0].order[0] === "skills", JSON.stringify(posted));

/* ---------- 3. dropping on 更多 files the row away ---------- */
dragStart("plugins");
check("a drag in flight reveals the 更多 drop target", more() !== null, String(more()));
dragOver(moreRow(), 0);
check(
  "dragging onto 更多 washes the bucket",
  moreFace().classList.contains("dsh-tidy-drop-into") === true,
  moreFace().className,
);
/* The wash may paint the surface and ring it, but the label keeps the colour it has outside the
   gesture: a mark must never restyle the text. */
const washRule = (() => {
  const text = doc.head.querySelector("[data-plugin-css]")?.textContent ?? "";
  const rule = /\.dsh-tidy-drop-into\{[^}]*\}/.exec(text);
  return rule === null ? "" : rule[0];
})();
check(
  "the bucket wash paints a surface and a ring, never the text",
  washRule.includes("background") && washRule.includes("box-shadow") && /color:|opacity|font/.test(washRule) === false,
  washRule,
);
dropOn(moreRow(), 0);
dragEnd();
check("dropping on 更多 files the row into the bucket", (stored()?.folded ?? []).join(",") === "plugins", JSON.stringify(stored()?.folded));
check("a filed row is hidden while the bucket is closed", hiddenIds().join(",") === "plugins", hiddenIds().join(","));
check("the bucket row is the column's 更多", moreRow() === anchorEl(), String(moreRow() === anchorEl()));

/* ---------- 4. the newest filed row sits at the top of the bucket ---------- */
dragStart("memory");
dragOver(moreRow(), 0);
dropOn(moreRow(), 0);
dragEnd();
check(
  "the newest filed row goes to the top of the bucket",
  (stored()?.folded ?? []).join(",") === "memory,plugins",
  JSON.stringify(stored()?.folded),
);

/* ---------- 5. the bucket rides inside the column's own dropdown ---------- */
await tick();
advance(600);
openMenu();
check(
  "the dropdown lists the filed rows in bucket order",
  menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",") === "memory,plugins",
  menuRows().map((node) => node.getAttribute("data-tidy-id")).join(","),
);
check(
  "the filed rows stay out of the column",
  hiddenIds().slice().sort().join(",") === "memory,plugins",
  hiddenIds().join(","),
);
check(
  "the column's own items keep their place under the filed rows",
  officialItems().length === 2 &&
    menuList().children.indexOf(officialItems()[0]) > menuList().children.indexOf(menuRows()[1]),
  "own items: " + officialItems().length,
);
check(
  "a mirrored row is draggable like any other row",
  menuRows().length === 2 && menuRows().every((node) => node.draggable === true && node.classList.contains("dsh-tidy-grab")),
  String(menuRows().length),
);
check(
  "a mirrored row is one of the dropdown's items, carrying the row's own icon and label",
  menuRows().every((node) => {
    const item = node.querySelector('[role="menuitem"]');
    const real = rowOf(node.getAttribute("data-tidy-id"));
    return (
      item !== null &&
      item.querySelector('[class*="itemIcon"]') !== null &&
      item.querySelector('[class*="itemLabel"]')?.textContent === real?.getAttribute("aria-label")
    );
  }),
  menuRows().map((node) => node.querySelector('[class*="itemLabel"]')?.textContent).join(","),
);
check(
  "a mirrored icon keeps what the row's icon draws",
  menuRows().every((node) => {
    const real = rowOf(node.getAttribute("data-tidy-id"))?.querySelector('[class*="panelGlyph"]') ?? null;
    const mirror = node.querySelector('[class*="itemIcon"]') ?? null;
    return mirror !== null && glyphIdFacts(mirror).ids.length === glyphIdFacts(real).ids.length && glyphIdFacts(mirror).ids.length === 1;
  }),
  menuRows().map((node) => glyphIdFacts(node.querySelector('[class*="itemIcon"]')).ids.join(",")).join("|"),
);
check(
  "a mirrored icon declares ids of its own instead of the hidden row's",
  menuRows().every((node) => {
    const id = node.getAttribute("data-tidy-id");
    const real = rowOf(id)?.querySelector('[class*="panelGlyph"]') ?? null;
    return (
      glyphIdFacts(node.querySelector('[class*="itemIcon"]')).ids.join(",") === id + "-sheet-hole-tidy-mirror-" + id &&
      glyphIdFacts(real).ids.join(",") === id + "-sheet-hole"
    );
  }),
  menuRows().map((node) => glyphIdFacts(node.querySelector('[class*="itemIcon"]')).ids.join(",")).join("|"),
);
check(
  "a mirrored icon's references follow its own ids, so a mask never resolves into the hidden row",
  menuRows().every((node) => {
    const id = node.getAttribute("data-tidy-id");
    const facts = glyphIdFacts(node.querySelector('[class*="itemIcon"]'));
    return (
      facts.refs.length === 2 &&
      facts.refs.every((ref) => ref === "url(#" + id + "-sheet-hole-tidy-mirror-" + id + ")" || ref === "#" + id + "-sheet-hole-tidy-mirror-" + id) &&
      facts.refs.some((ref) => ref.startsWith("url(#")) &&
      facts.refs.some((ref) => ref.startsWith("#"))
    );
  }),
  menuRows().map((node) => glyphIdFacts(node.querySelector('[class*="itemIcon"]')).refs.join(",")).join("|"),
);
check(
  "no icon in the document shares an id with another",
  documentIds().duplicated.length === 0,
  "duplicates: " + documentIds().duplicated.join(",") + " of " + String(documentIds().total),
);
check(
  "a mirrored row is not numbered as one of the column's own items",
  menuRows().every((node) => node.hasAttribute("data-tidy-item") === false),
  menuRows().map((node) => node.getAttribute("data-tidy-item")).join(","),
);
check(
  "the column's own items are left as the column made them",
  officialItems().length === 2 &&
    officialItems().every(
      (node) =>
        node.draggable !== true &&
        node.classList.contains("dsh-tidy-grab") === false &&
        node.hasAttribute("data-tidy-item") === false,
    ) &&
    officialItems().map((node) => node.querySelector('[class*="itemLabel"]')?.textContent).join(",") === "浏览更多插件,创建你的插件",
  officialItems().map((node) => node.querySelector('[class*="itemLabel"]')?.textContent).join(","),
);
dragStart("skills");
dragOver(officialItems()[0], 0);
check(
  "aiming at the column's own items washes the bucket they file into",
  menu()?.classList.contains("dsh-tidy-drop-into") === true &&
    moreFace().classList.contains("dsh-tidy-drop-into") === true &&
    officialItems().every((node) => node.className.includes("dsh-tidy-drop") === false),
  menu()?.className,
);
dropOn(officialItems()[0], 0);
dragEnd();
check(
  "dropping on the column's own items files the row away instead of moving theirs",
  (stored()?.folded ?? []).join(",") === "skills,memory,plugins" && (stored()?.order ?? []).includes("skills") === false,
  JSON.stringify(stored()),
);
/* put the row back where the following sections expect it */
dragStartOn(mirrorOf("skills"));
dragOver(rowOf("purge"), 105);
dropOn(rowOf("purge"), 105);
dragEnd();
await tick();
advance(600);
check("the bucket is whole again", (stored()?.folded ?? []).join(",") === "memory,plugins", JSON.stringify(stored()?.folded));

const beforeEscape = JSON.stringify(stored());
dragStartOn(menuRows()[1]);
dragOver(menuRows()[0], 0);
check(
  "a dropdown row carries its mark on the element a column row carries it on",
  menuRows()[0].querySelector("button").classList.contains("dsh-tidy-drop-before") === true &&
    menuRows()[0].classList.contains("dsh-tidy-drop-before") === false,
  menuRows()[0].className,
);
pressEscape();
dragEnd();
check(
  "escape cancels a drag without moving anything",
  JSON.stringify(stored()) === beforeEscape,
  JSON.stringify(stored()?.folded),
);

dragStartOn(menuRows()[0]);
dragOver(rowOf("skills"), 0);
dragEndUndelivered();
await tick();
advance(600);
check(
  "a mirrored row the browser never dropped still lands where it was aimed",
  (stored()?.folded ?? []).join(",") === "plugins" && (stored()?.order ?? []).includes("memory") === true,
  JSON.stringify(stored()),
);
dragStart("memory");
dragOver(moreRow(), 0);
dropOn(moreRow(), 0);
dragEnd();
check("the bucket is whole again before the next section", (stored()?.folded ?? []).join(",") === "memory,plugins", JSON.stringify(stored()?.folded));

dragStartOn(menuRows()[0]);
dragOver(rowOf("skills"), 0);
dropOn(rowOf("skills"), 0);
dragEnd();
await tick();
advance(600);
check(
  "a mirrored row dragged onto an ordinary row leaves the bucket",
  (stored()?.folded ?? []).join(",") === "plugins",
  JSON.stringify(stored()?.folded),
);
check(
  "the row it was dropped on lands after it",
  (stored()?.order ?? []).includes("memory"),
  JSON.stringify(stored()?.order),
);
/* 剩下那一行也拖出去，后面「空桶」的断言才成立（新规则：进桶是置顶，出桶是插回原位） */
dragStartOn(menuRows()[0]);
dragOver(rowOf("purge"), 0);
dropOn(rowOf("purge"), 0);
dragEnd();
await tick();
advance(600);
check("the dropdown keeps only the row still filed", menuRows().length === 0, String(menuRows().length));
closeMenu();
check(
  "closing the column's dropdown leaves no mirror behind",
  menu() === null && hiddenIds().length === 0,
  String(menu() !== null) + " " + hiddenIds().join(","),
);


dragStart("skills");
dragOver(rowOf("purge"), 0);
dropOn(rowOf("purge"), 0);
dragEnd();
const beforeSwallow = JSON.stringify(stored());
click(moreRow());
check("the click that follows a drop is swallowed", JSON.stringify(stored()) === beforeSwallow, JSON.stringify(stored()));

/* ---------- 7. dragging a filed row out restores it ---------- */
await tick();
dragStart("plugins");
dragOver(moreRow(), 0);
dropOn(moreRow(), 0);
dragEnd();
check("the row this section pulls back out is filed", (stored()?.folded ?? []).join(",") === "plugins", JSON.stringify(stored()?.folded));
openMenu();
dragStartOn(mirrorOf("plugins"));
dragOver(rowOf("purge"), 105);
dropOn(rowOf("purge"), 105);
dragEnd();
await tick();
advance(600);
check(
  "dragging a filed row out empties it from the bucket",
  (stored()?.folded ?? []).length === 0,
  JSON.stringify(stored()?.folded),
);
check("the restored row is visible again", hiddenIds().length === 0, hiddenIds().join(","));
check("the restored row lands where it was dropped", rankOrder().indexOf("plugins") === rankOrder().indexOf("purge") - 1, rankOrder().join(","));
closeMenu();

/* ---------- 8. a stored arrangement is applied on the next boot ---------- */
boot({ prefs: { order: ["skills", "memory"], folded: ["purge"], open: false } });
check("a stored arrangement ranks the rows", rankOrder().slice(0, 2).join(",") === "skills,memory", rankOrder().join(","));
check("a stored bucket hides its rows", hiddenIds().join(",") === "purge", hiddenIds().join(","));

/* ---------- 8b. a folded id from another profile keeps no empty bucket ---------- */
boot({ prefs: { order: [], folded: ["ghost-panel"], open: false } });
check("a folded id that is not on screen hides nothing", hiddenIds().length === 0, hiddenIds().join(","));
check("a folded id that is not on screen draws no 更多 row of ours", ownRows().length === 0, "own rows: " + ownRows().length);

/* ---------- 9. the host arrangement wins when the watch wakes ---------- */
boot();
await tick();
watchSupported = true;
setRemote({ order: ["memory", "skills"], folded: [], open: false });
flushRetry();
await tick();
check(
  "the host arrangement is adopted when the watch wakes",
  rankOrder().slice(0, 2).join(",") === "memory,skills",
  rankOrder().join(","),
);
check("adopting a host arrangement costs no extra read", prefsReads === 0, "reads: " + prefsReads + " :: " + fetchLog.join(" | "));

/* ---------- 9b. another tab of this origin writes: the page follows at once ---------- */
boot();
check("a page starts from its own copy", rankOrder()[0] !== "purge", rankOrder().join(","));
winStub.emit("storage", { key: STORE_KEY, newValue: JSON.stringify({ order: ["purge"], folded: [] }) });
check(
  "a write from another tab is adopted without asking the host",
  rankOrder()[0] === "purge",
  rankOrder().join(","),
);
winStub.emit("storage", { key: "unrelated", newValue: "x" });
check("a write to another key is ignored", rankOrder()[0] === "purge", rankOrder().join(","));
winStub.emit("storage", { key: STORE_KEY, newValue: "not json" });
check("an unreadable copy is ignored instead of throwing", rankOrder()[0] === "purge", rankOrder().join(","));

/* ---------- 10. a blank host receives the local arrangement ---------- */
boot();
dragStart("purge");
dragOver(rowOf("plugins"), 105);
dropOn(rowOf("plugins"), 105);
dragEnd();
const localOrder = stored()?.order ?? [];
posted.length = 0;
remoteState = { order: [], folded: [], open: false };
watchSupported = true;
flushRetry();
await tick();
check(
  "a blank host is given the local arrangement",
  posted.some((body) => (body.order ?? []).join(",") === localOrder.join(",")),
  JSON.stringify(posted.map((body) => body.order)),
);

/* ---------- 10b. a host emptied on purpose is adopted, not refilled ---------- */
boot({ prefs: { order: ["skills"], folded: [], items: [] } });
await tick();
watchSupported = true;
setRemote({ order: [], folded: [], items: [] });
flushRetry();
await tick();
check(
  "the first blank host is given the local arrangement",
  posted.length === 1 && (posted[0].order ?? []).join(",") === "skills",
  JSON.stringify(posted.map((body) => body.order)),
);
/* the same page, later: the host file was deleted, which is how a reset is asked for */
posted.length = 0;
setRemote({ order: [], folded: [], items: [] });
await tick();
check(
  "a host emptied after the upload is adopted instead of being refilled",
  posted.length === 0 && (stored()?.order ?? []).length === 0,
  JSON.stringify({ posted: posted.length, stored: stored() }),
);

/* ---------- 11. a host without the route leaves the arrangement alone ---------- */
boot();
dragStart("purge");
dragOver(rowOf("plugins"), 105);
dropOn(rowOf("plugins"), 105);
dragEnd();
const offlineOrder = rankOrder().join(",");
flushRetry();
await tick();
check("an absent host route leaves the local arrangement alone", rankOrder().join(",") === offlineOrder, rankOrder().join(","));

/* ---------- 12. long press drags with a finger ---------- */
boot();
pointer("pointerdown", rowOf("memory"));
flushShort();
check("a long press alone changes nothing", stored() === null, JSON.stringify(stored()));
doc.setHit(rowOf("plugins"));
pointer("pointermove", rowOf("memory"), { clientX: 60, clientY: 108 });
pointer("pointerup", rowOf("memory"));
await tick();
check("a long press then a lift onto a row reorders", rankOrder()[0] === "memory", rankOrder().join(","));
check("the finger drop is written to the host", posted.some((body) => body.order[0] === "memory"), JSON.stringify(posted.map((b) => b.order[0])));

/* ---------- 13. a finger that scrolls never starts a drag ---------- */
boot();
pointer("pointerdown", rowOf("memory"));
pointer("pointermove", rowOf("memory"), { clientX: 60, clientY: 260 });
flushShort();
doc.setHit(rowOf("plugins"));
pointer("pointermove", rowOf("memory"), { clientX: 60, clientY: 262 });
pointer("pointerup", rowOf("memory"));
await tick();
check("a scroll before the hold cancels the gesture", stored() === null, JSON.stringify(stored()));

/* ---------- 14. the collapsed rail keeps every row and no bucket ---------- */
boot({ wide: false, anchor: false });
check("the rail keeps every row visible", rows().length === 8 && hiddenIds().length === 0, "rows: " + rows().length);
check("the rail offers no 更多 row", more() === null, String(more()));
check("the rail drops the grab affordance", rows().every((node) => !node.classList.contains("dsh-tidy-grab")), "");

/* ---------- 14b. a page shown again fetches what it missed ---------- */
boot({ prefs: { order: ["plugins"], folded: [], items: [] } });
await tick();
watchSupported = true;
setRemote({ order: ["skills"], folded: [], items: [] });
flushRetry();
await tick();
check("the page starts from the host arrangement", rankOrder()[0] === "skills", rankOrder().join(","));
doc.hidden = true;
/* the host moved on while this page was in the background and no watch was held for it */
remoteState = { order: ["memory"], folded: [], items: [] };
revisionState += 1;
doc.hidden = false;
doc.emit("visibilitychange");
await tick();
check("a page shown again fetches what it missed", rankOrder()[0] === "memory", rankOrder().join(","));
/* a page that took the Host's copy must not put it back when the Host is deliberately emptied */
posted.length = 0;
setRemote({ order: [], folded: [], items: [] });
flushRetry();
await tick();
check(
  "emptying the host clears a page that took its copy",
  (stored()?.order ?? []).length === 0 && posted.length === 0,
  JSON.stringify({ stored: stored(), posted: posted.length }),
);

/* ---------- 15. a reload of the column is re-decorated ---------- */
boot();
column.remove();
column = buildColumn();
surfaceEl.appendChild(column);
flushObserver();
check("a rebuilt column is decorated again", rows().length === 8, "rows: " + rows().length);
doc.emit("visibilitychange");
flushObserver();
check("a visibility change re-scans without a reload", rows().length === 8, "rows: " + rows().length);
check("the page still talks to the host after a re-scan", watchRequests >= 1, String(watchRequests));

/* ---------- 17. a disabled plugin retires its decoration ---------- */
boot();
await tick();
watchSupported = true;
setRemote({ order: [], folded: ["memory"], open: false });
flushRetry();
await tick();
const filedRow = () => rows().find((row) => row.getAttribute("data-tidy-id") === "memory");
const ourStyle = () => doc.querySelector('style[data-plugin-css="dsh-tidy-sidebar/SidebarEnhance.module.css"]');
/* Retiring strips data-tidy-id, so keep the node itself for the assertions after it. */
const filedNode = filedRow();
check("a filed row keeps the bucket alive", more() !== null, String(more() !== null));
check("the filed row is hidden while the bucket is closed", filedNode.style.display === "none", String(filedNode.style.display));
check("the decoration injected its stylesheet", ourStyle() !== null, String(ourStyle() !== null));
/* A phone drawer outranks the dropdown's own 1100, so the sheet has to lift the list. */
check(
  "the stylesheet lifts the dropdown over a mobile drawer",
  ourStyle().textContent.includes("[class*=\\\"moreMenu\\\"]{z-index:1300 !important}") ||
    ourStyle().textContent.includes('[class*="moreMenu"]{z-index:1300 !important}'),
  JSON.stringify(ourStyle().textContent.slice(0, 60)),
);

/* The Host half goes away: the held watch wakes once, then the route answers 404 twice. */
watchSupported = false;
remoteState = null;
bumpWatches();
await tick();
await tick();
flushRetry();
await tick();
check("a missing host route leaves the column's 更多 where it is", more() !== null, String(more() !== null));
check("a missing host route brings the filed row back", filedNode.style.display === "", String(filedNode.style.display));
check("a missing host route clears the row order", rows().every((row) => (row.style.order ?? "") === ""), rows().map((row) => row.style.order).join(","));
check("a missing host route drops the injected stylesheet", ourStyle() === null, String(ourStyle() !== null));


/* ---------- 17. a column that brings its own 更多 ---------- */
boot({ anchor: true });
check("the column's own 更多 is adopted, not duplicated", more() === anchorEl(), String(more()) + " vs " + String(anchorEl()));
check("adopting it leaves no row of ours", ownRows().length === 0, "own rows: " + ownRows().length);
check("the adopted 更多 is not a draggable row", anchorEl().draggable !== true, String(anchorEl().draggable));
check("the adopted 更多 keeps the column's label", moreFace().getAttribute("aria-label") === "更多", String(moreFace().getAttribute("aria-label")));
check("更多 closes the list", Number(more().style.order) > topOrder(), String(more().style.order) + " over " + String(topOrder()));
dragStart("memory");
dragOver(anchorEl(), 0);
dropOn(anchorEl(), 0);
check("a row dropped on the adopted 更多 is filed", (stored()?.folded ?? []).join(",") === "memory", JSON.stringify(stored()));
check("the adopted 更多 still reads 更多 while the bucket is closed", moreFace().getAttribute("aria-label") === "更多", String(moreFace().getAttribute("aria-label")));
check("更多 stays under the rows it does not hold", Number(more().style.order) > Number(rowOf("plugins").style.order), String(more().style.order));
/* The drop swallows the click that ends it, exactly as a real drag does. */
advance(600);
openMenu();
check(
  "the adopted 更多 shows the bucket in the column's own dropdown",
  menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",") === "memory",
  String(menuRows().length),
);
check("the column's own items are still in the dropdown", officialItems().length === 2, String(officialItems().length));
check("the column's own anchor is left in place", anchorEl() !== null, String(anchorEl() !== null));
watchSupported = false;
remoteState = null;
bumpWatches();
await tick();
await tick();
flushRetry();
await tick();
check("retiring leaves the column's 更多 in place", anchorEl() !== null, String(anchorEl() !== null));
check("retiring takes the mirrored rows back out of the dropdown", menuRows().length === 0, String(menuRows().length));
check("retiring leaves the column's own items alone", officialItems().length === 2, String(officialItems().length));

/* ---------- 18. the bucket row is a target, never a dragged row ---------- */
boot({ anchor: true });
dragStartNode(anchorEl());
dragOver(rowOf("skills"), 385);
dropOn(rowOf("skills"), 385);
check("dragging the 更多 row moves nothing", stored() === null, JSON.stringify(stored()));

boot({ prefs: { order: [], folded: ["memory", "purge"] } });
check("更多 closes the list", more().style.order === "8", String(more().style.order));
check("a filed row leaves the column", hiddenIds().slice().sort().join(",") === "memory,purge", hiddenIds().join(","));
openMenu();
check(
  "the dropdown holds every filed row",
  menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",") === "memory,purge",
  String(menuRows().length),
);

/* Moving one mirror onto another has to move it in the menu as well, or the drop
   looks like it did nothing. */
dragStartOn(menuRows()[0]);
dragOver(menuRows()[1], 130);
dropOn(menuRows()[1], 130);
advance(600);
check(
  "reordering the bucket reorders the dropdown too",
  menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",") === "purge,memory",
  menuRows().map((node) => node.getAttribute("data-tidy-id")).join(","),
);
check(
  "the reordered bucket is what gets stored",
  (stored()?.folded ?? []).join(",") === "purge,memory",
  JSON.stringify(stored()),
);

/* ---------- 19. a newer column wraps every row in a flex child ---------- */
/* The Host now renders `div.panelEntry > button.panelRow`, so the direct children of the
   column are wrappers: order/display belong on the wrapper, the row is one level down. */
boot({ wrap: true, prefs: { order: [], folded: ["memory", "purge"] } });
const rowOfId = (id) => column.querySelectorAll("[data-tidy-id]").find((node) => node.getAttribute("data-tidy-id") === id) ?? null;
const cellOfId = (id) => column.children.find((child) => child.querySelector('[data-tidy-id="' + id + '"]') !== null) ?? null;
check("a wrapped column is still read row by row", rowOfId("skills") !== null, String(rowOfId("skills") !== null));
check("a wrapped row is draggable", rowOfId("skills")?.draggable === true, String(rowOfId("skills")?.draggable));
check(
  "a wrapped row is ordered on its wrapper",
  typeof cellOfId("skills")?.style.order === "string" && cellOfId("skills").style.order !== "",
  String(cellOfId("skills")?.style.order),
);
check(
  "a filed wrapped row hides its wrapper",
  cellOfId("memory")?.style.display === "none",
  String(cellOfId("memory")?.style.display),
);
const wrappedMoreCell = column.children.find((child) => child.querySelector('[class*="moreAnchor"]') !== null) ?? null;
check(
  "更多 closes the wrapped list",
  Number(wrappedMoreCell?.style.order ?? NaN) > Number(cellOfId("skills")?.style.order ?? 0),
  String(wrappedMoreCell?.style.order) + " over " + String(cellOfId("skills")?.style.order),
);
openMenu();
const mirrorLabel = (node) => (node.querySelector('[class*="itemLabel"]')?.textContent ?? "").trim();
check(
  "the dropdown names a wrapped row in the column's own language",
  menuRows().some((node) => mirrorLabel(node) === "记忆系统"),
  menuRows().map(mirrorLabel).join("|"),
);
check(
  "a wrapped row can be dragged onto another",
  (() => {
    dragStartNode(rowOfId("skills"));
    dragOver(rowOfId("purge"), 100);
    dropOn(rowOfId("purge"), 100);
    advance(600);
    return (stored()?.order ?? []).length > 0;
  })(),
  JSON.stringify(stored()),
);

/* ---------- 20. the bucket zone catches a pointer that misses the 更多 row ---------- */
const dropMarks = () =>
  column.children.filter(
    (node) =>
      node.classList.contains("dsh-tidy-drop-before") === true ||
      node.classList.contains("dsh-tidy-drop-after") === true,
  ).length;
boot();
{
  const moreTop = moreRow().rect.top;
  dragStart("skills");
  dragOver(rowOf("plugins"), moreTop - 5);
  check(
    "a pointer just above 更多 washes the bucket without a row edge",
    dropMarks() === 0 && moreFace().classList.contains("dsh-tidy-drop-into") === true,
    "marks=" + String(dropMarks()) + " wash=" + String(moreFace().classList.contains("dsh-tidy-drop-into")),
  );
  dropOn(rowOf("plugins"), moreTop - 5);
  dragEnd();
  check(
    "dropping just above 更多 files the row instead of reordering",
    (stored()?.folded ?? []).join(",") === "skills",
    JSON.stringify(stored()?.folded),
  );
  check("the just-filed row leaves the column", hiddenIds().join(",") === "skills", hiddenIds().join(","));
}
/* ---------- 21. a drag from the column that ends over the open dropdown files the row ---------- */
boot();
{
  dragStart("plugins");
  dragOver(moreRow(), 0);
  dropOn(moreRow(), 0);
  dragEnd();
  advance(600);
  openMenu();
  const item = mirrorOf("plugins");
  check("the filed row has a mirror in the dropdown", item !== null, String(item));
  dragStart("skills");
  dragOver(item, 300);
  dropOn(item, 300);
  dragEnd();
  check(
    "dropping a column row onto a dropdown item files it, top of the bucket",
    (stored()?.folded ?? []).join(",") === "skills,plugins",
    JSON.stringify(stored()?.folded),
  );
}
/* ---------- 22. a drag inside the dropdown still reorders the bucket ---------- */
boot({ prefs: { order: ["plugins", "plugin-market", "purge", "memory", "skills"], folded: ["schedules", "im-bot"] } });
{
  openMenu();
  const first = mirrorOf("schedules");
  const second = mirrorOf("im-bot");
  check("the bucket starts in stored order", (stored()?.folded ?? []).join(",") === "schedules,im-bot", JSON.stringify(stored()?.folded));
  dragStartNode(first);
  dragOver(second, 300);
  dropOn(second, 300);
  dragEnd();
  check(
    "a drag that starts in the dropdown reorders the bucket",
    (stored()?.folded ?? []).join(",") === "im-bot,schedules",
    JSON.stringify(stored()?.folded),
  );
}

/* ---------- 23. a row dropped on 更多 lands at the top of the bucket ---------- */
/* Filing is the drag's only job here: the Host's own pin is hidden, so what you just put away
   has to be the first thing the dropdown offers when you open it again. */
boot({ prefs: { order: [], folded: ["schedules"] } });
{
  dragStart("skills");
  dragOver(moreRow(), 0);
  dropOn(moreRow(), 0);
  dragEnd();
  check(
    "dropping on 更多 puts the row at the top of the bucket",
    (stored()?.folded ?? []).join(",") === "skills,schedules",
    JSON.stringify(stored()?.folded),
  );
  openMenu();
  check(
    "the dropdown shows it above the row that was already filed",
    (menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",")) === "skills,schedules",
    menuRows().map((node) => node.getAttribute("data-tidy-id")).join(","),
  );
}

/* ---------- 24. a mirror still names a row the column no longer draws ---------- */
/* A row can be missing from the column for reasons of its own — the column's own menu switches a
   panel off, a Host update unmounts one — and then there is no row to read a label from. The
   mirror falls back to the panel's registered label instead of its id. */
boot({ prefs: { order: [], folded: ["skills"] } });
{
  rowOf("skills")?.remove();
  openMenu();
  check(
    "a mirror names a row the column no longer draws",
    mirrorLabel(mirrorOf("skills") ?? new El("div")) === "技能管理",
    mirrorLabel(mirrorOf("skills") ?? new El("div")),
  );
}

/* ---------- 26. the bucket keeps its order across re-scans ---------- */
/* Every scan re-inserts each mirror above the column's own first item. If that insertion were not
   idempotent, a dropdown left open would slowly rewrite the bucket, and the row just filed would
   drift away from the top. */
boot({ prefs: { order: [], folded: ["skills", "schedules", "im-bot"] } });
{
  openMenu();
  const first = menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",");
  /* React hands back a bare node whenever the Host re-renders the column: the replacement has
     to be ranked again, and the dropdown it was mirrored into must not gain a second mirror. */
  const stale = column.children.find((node) => node.getAttribute("data-tidy-id") === "plugins");
  const fresh = stale.cloneNode(true);
  fresh.removeAttribute("data-tidy-id");
  column.insertBefore(fresh, stale);
  stale.remove();
  flushObserver();
  check(
    "a row React replaced is ranked again",
    fresh.getAttribute("data-tidy-id") === "plugins" && fresh.style.order !== void 0 && fresh.style.order !== "",
    String(fresh.style.order),
  );
  const again = menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",");
  check("the bucket keeps one mirror per filed row", first === "skills,schedules,im-bot" && again === first, first + " -> " + again);
  dragStart("plugins");
  dragOver(moreRow(), 0);
  dropOn(moreRow(), 0);
  dragEnd();
  flushObserver();
  check(
    "a row filed while the dropdown is open lands on top of it",
    menuRows().map((node) => node.getAttribute("data-tidy-id")).join(",") === "plugins,skills,schedules,im-bot",
    menuRows().map((node) => node.getAttribute("data-tidy-id")).join(","),
  );
}

/* ---------- 27. the column's own empty space takes a filed row back ---------- */
/* Every panel can be filed away, and then the column holds nothing but 更多. The only drop targets
   left were rows that do not exist any more, so the bucket became a one-way door: the only thing
   to drop on was 更多 itself, which files the row again. Empty column space has to be a target. */
const ALL_IDS = PANELS.map((panel) => panel.id);
boot({ prefs: { order: ALL_IDS, folded: ALL_IDS } });
{
  /* The list needs geometry of its own: the empty space is found by coordinates. */
  column.rect = { top: 100, height: 400, left: 0, width: 240 };
  flushObserver();
  openMenu();
  const mirror = mirrorOf("skills");
  check("the filed row is in the dropdown", mirror !== null, String(mirror));
  fire("dragstart", baseEvent(mirror, { clientY: 300, dataTransfer: { setData() {}, effectAllowed: "", dropEffect: "" } }));
  fire("dragover", baseEvent(column, { clientX: 100, clientY: 300 }));
  check(
    "the empty column shows where the row will land",
    moreFace().classList.contains("dsh-tidy-drop-before") === true,
    String(moreFace().className),
  );
  fire("drop", baseEvent(column, { clientX: 100, clientY: 300 }));
  check(
    "dropping there takes the row out of the bucket",
    (stored()?.folded ?? []).includes("skills") === false,
    JSON.stringify(stored()?.folded),
  );
  check(
    "the row it took out is back in the column",
    rowOf("skills")?.style.display !== "none",
    String(rowOf("skills")?.style.display),
  );
}

/* ---------- 28. a near miss on the way to 更多 leaves the row where it was ---------- */
/* The empty-space target exists for rows coming out of the bucket. A row dragged from the column
   that lands in the column's slack is a miss, not an instruction to move to the end. */
boot();
{
  column.rect = { top: 100, height: 400, left: 0, width: 240 };
  flushObserver();
  dragStart("plugins");
  fire("dragover", baseEvent(column, { clientX: 100, clientY: 380 }));
  fire("drop", baseEvent(column, { clientX: 100, clientY: 380 }));
  check("a drop in the column's slack is ignored", (stored()?.order ?? []).length === 0, JSON.stringify(stored()));
}

/* ---------- 29. the slack below a collapsed list is what the drag has to reach ---------- */
/* The Host lays the rows out top-down in a grid row only as tall as they are. With everything filed
   the list collapses to 更多 alone, and the empty column below it belongs to the scrolling region,
   not to the list: a drop there has to land, or the row still has nowhere to go. */
boot({ prefs: { order: ALL_IDS, folded: ALL_IDS } });
{
  surfaceEl.rect = { top: 100, height: 500, left: 0, width: 240 };
  column.rect = { top: 100, height: 36, left: 0, width: 240 };
  flushObserver();
  openMenu();
  const mirror = mirrorOf("skills");
  fire("dragstart", baseEvent(mirror, { clientY: 400, dataTransfer: { setData() {}, effectAllowed: "", dropEffect: "" } }));
  fire("dragover", baseEvent(surfaceEl, { clientX: 100, clientY: 400 }));
  check(
    "the empty region below the list accepts the row",
    moreFace().classList.contains("dsh-tidy-drop-before") === true,
    String(moreFace().className),
  );
  fire("drop", baseEvent(surfaceEl, { clientX: 100, clientY: 400 }));
  check(
    "the row leaves the bucket when it lands there",
    (stored()?.folded ?? []).includes("skills") === false,
    JSON.stringify(stored()?.folded),
  );
  check(
    "it comes back above 更多, not under it",
    Number(rowOf("skills")?.style.order) < Number(more()?.style.order),
    String(rowOf("skills")?.style.order) + " < " + String(more()?.style.order),
  );
}

/* ---------- 30. the bucket row can never be mistaken for a panel row ---------- */
/* The Host may list a panel it does not render — its own menu switches one off — so rows and panels
   no longer line up. The bucket row then took a panel id by position, and if that id was filed the
   bucket row hid itself: 更多 vanished from the column. */
boot({ omit: ["plugins"], prefs: { order: [], folded: ["skills"] } });
{
  /* The column lists eight panels but renders seven, so position 7 is the bucket row. */
  check(
    "the bucket row never takes a panel id",
    moreFace().hasAttribute("data-tidy-id") === false,
    String(moreFace().getAttribute("data-tidy-id")),
  );
  check("the bucket row never hides itself", more().style.display !== "none", String(more().style.display));
}

/* ---------- 31. a gesture leaves one mark at most, and none after it ---------- */
/* Marks used to be cleared through a remembered list of nodes. A row the Host re-rendered is a
   different node, so the old one kept its mark: two drop lines at once, or a row that stayed faded. */
boot();
{
  dragStart("plugins");
  dragOver(rowOf("skills"), 500);
  dragOver(rowOf("memory"), 500);
  check("only one row carries a drop mark", dropMarks() === 1, String(dropMarks()));
  dragEnd();
  check("no drop mark survives the drag", dropMarks() === 0, String(dropMarks()));
  check(
    "no row stays faded",
    column.querySelectorAll('[class*="dsh-tidy-dragging"]').length === 0,
    String(column.querySelectorAll('[class*="dsh-tidy-dragging"]').length),
  );
}

/* ---------- 32. the wash goes away with the gesture ---------- */
/* The dropdown is washed on the surface element itself, which is not one of its own descendants, so
   a sweep that only looked below the surface left the menu dark until it was closed and reopened. */
boot();
{
  openMenu();
  dragStart("plugins");
  dragOver(moreRow(), 0);
  check(
    "the dropdown is washed while a row is over it",
    menu().classList.contains("dsh-tidy-drop-into") === true,
    menu().className,
  );
  dropOn(moreRow(), 0);
  check(
    "the wash is gone once the drop lands",
    menu().classList.contains("dsh-tidy-drop-into") === false,
    menu().className,
  );
  check(
    "the bucket row is clean too",
    moreFace().className.includes("dsh-tidy-drop") === false,
    moreFace().className,
  );
  check(
    "the row that was dragged is filed and unfaded",
    (stored()?.folded ?? []).join(",") === "plugins" &&
      rowOf("plugins")?.className.includes("dsh-tidy-dragging") !== true,
    JSON.stringify(stored()?.folded),
  );
}

/* ---------- 33. a mirror borrows the row's shapes, not its class names ---------- */
/* Every release names the dropdown row's two halves differently — `itemIcon` / `itemLabel` in the
   sidebar bundle, `entryIcon` / `entryTitle` while the column drew its own entries, and now
   `itemIcon` / `itemLabel` again inside the primitives bundle — and the icon and text keep moving
   between those names. Matching any spelling would mean naming every release in the plugin, which
   is the maintenance this check exists to make unnecessary. A mirror instead copies the sample
   row's *first* child and its *last* child, the shape every release has kept, so this fixture
   deliberately uses class names no release ever shipped: a mirror that still matched names would
   find nothing here. */
const renamedMenu = () => {
  const menu = new El("div");
  menu.className = "_surface_ri079_1 _list_4ub78_7 _wtg9ga_moreMenu _portal_4ub78_41";
  menu.setAttribute("role", "menu");
  const viewport = new El("div");
  viewport.className = "_viewport_4ub78_19";
  menu.appendChild(viewport);
  for (const label of ["浏览更多插件", "创建你的插件"]) {
    const wrap = new El("div");
    wrap.className = "_sidebarEntry_4ub78_7";
    const item = new El("button");
    item.className = "_item_4ub78_90";
    item.setAttribute("type", "button");
    item.setAttribute("role", "menuitem");
    const icon = new El("span");
    /* A suffix no release spells: only a structural copy can find it. */
    icon.className = "_glyphSlot_4ub78_7";
    item.appendChild(icon);
    const name = new El("span");
    name.className = "_nameSlot_4ub78_7";
    const title = new El("span");
    title.className = "_labelSlot_4ub78_7";
    title.textContent = label;
    name.appendChild(title);
    item.appendChild(name);
    wrap.appendChild(item);
    viewport.appendChild(wrap);
  }
  return menu;
};
boot({ prefs: { order: ALL_IDS, folded: ["skills"] } });
{
  flushObserver();
  doc.body.appendChild(renamedMenu());
  flushObserver();
  const mirror = mirrorOf("skills");
  const item = mirror?.querySelector('[role="menuitem"]') ?? null;
  /* The mirror's own halves are the first and last child of its button; their classes are the
     ones the sample carried, whatever those happen to be called. */
  const halves = item === null ? [] : [...item.children];
  const icon = halves[0] ?? null;
  const label = halves[halves.length - 1] ?? null;
  check(
    "a mirror takes the icon shape the sample row uses",
    icon !== null && icon.className === "_glyphSlot_4ub78_7",
    icon === null ? "no icon" : String(icon.className),
  );
  check(
    "a mirror takes the label shape the sample row uses",
    label !== null && label.className === "_labelSlot_4ub78_7",
    label === null ? "no label" : String(label.className),
  );
  check(
    "the row's own text is what the mirror shows",
    label?.textContent === rowOf("skills")?.getAttribute("aria-label"),
    String(label?.textContent),
  );
  /* The glyph itself is still the row's own artwork, just re-idded so a mask inside it cannot
     resolve back into the hidden row that is still sitting in the column. */
  check(
    "the mirror still draws the row's own glyph",
    icon !== null && glyphIdFacts(icon).ids.join(",") === "skills-sheet-hole-tidy-mirror-skills",
    icon === null ? "no glyph" : glyphIdFacts(icon).ids.join(","),
  );
  /* A row that shows only a label must not lose it: the last child is then also the first, so
     the same structural copy still puts the text where the sample has it. */
  const bare = renamedMenu();
  for (const node of [...bare.querySelectorAll('[role="menuitem"]')]) node.firstElementChild?.remove();
  /* The test DOM supports only the selectors the plugin itself uses, so the old menu is found by
     walking the body rather than by a class selector. */
  const menus = [...doc.body.children].filter((node) => String(node.className).includes("moreMenu"));
  const stale = menus.find((node) => node !== bare) ?? null;
  if (stale !== null) stale.remove();
  doc.body.appendChild(bare);
  flushObserver();
  const bareItem = mirrorOf("skills")?.querySelector('[role="menuitem"]') ?? null;
  const bareHalves = bareItem === null ? [] : [...bareItem.children];
  check(
    "a label-only row still yields its text",
    bareHalves.length !== 0 && bareHalves[bareHalves.length - 1].className === "_labelSlot_4ub78_7",
    String(bareHalves[bareHalves.length - 1]?.className),
  );
}

/* ---------- 34. the shipped dropdown nests its label inside a flex parent ---------- */
/* The fixture above puts the icon and the label side by side, which is the shape the older column
   used. The shipped column wraps the label in a flex parent that reserves room for the pin
   (`entryName` in 0.2.2-rc.5, `itemName` in the primitives bundle), so the row's last child is
   that parent, not the label. Copying the last child's class would style the mirror's text with
   the *parent's* class and leave the label bare — the shape check has to reach through the
   wrapper to the label itself. This fixture is the shipped shape, named as the primitives bundle
   names it, and the mirror must still land on the label. */
const nestedMenu = () => {
  const menu = new El("div");
  menu.className = "_surface_hRNjzW_1 _list_hRNjzW_7 _root_hRNjzW_11 _wtg9ga_moreMenu _portal_hRNjzW_41";
  menu.setAttribute("role", "menu");
  const viewport = new El("div");
  viewport.className = "_viewport_hRNjzW_19";
  menu.appendChild(viewport);
  for (const label of ["浏览更多插件", "创建你的插件"]) {
    const wrap = new El("div");
    wrap.className = "_itemWrap_hRNjzW_90";
    const item = new El("button");
    item.className = "_item_hRNjzW_90 dsh-tidy-grab";
    item.setAttribute("type", "button");
    item.setAttribute("role", "menuitem");
    const icon = new El("span");
    icon.className = "_itemIcon_hRNjzW_148";
    item.appendChild(icon);
    /* The flex parent that holds the label, with the pin's slot beside it. */
    const name = new El("span");
    name.className = "_itemName_hRNjzW_170";
    const title = new El("span");
    title.className = "_itemLabel_hRNjzW_190";
    title.textContent = label;
    name.appendChild(title);
    item.appendChild(name);
    wrap.appendChild(item);
    viewport.appendChild(wrap);
  }
  return menu;
};
boot({ prefs: { order: ALL_IDS, folded: ["memory"] } });
{
  flushObserver();
  const old = menu() ?? null;
  if (old !== null) old.remove();
  doc.body.appendChild(nestedMenu());
  flushObserver();
  const item = mirrorOf("memory")?.querySelector('[role="menuitem"]') ?? null;
  const halves = item === null ? [] : [...item.children];
  const icon = halves[0] ?? null;
  const label = halves[halves.length - 1] ?? null;
  check(
    "a nested label is reached through its wrapper",
    label !== null && label.className === "_itemLabel_hRNjzW_190",
    label === null ? "no label" : String(label.className),
  );
  check(
    "the nested shape still styles the mirror's icon",
    icon !== null && icon.className === "_itemIcon_hRNjzW_148",
    icon === null ? "no icon" : String(icon.className),
  );
  check(
    "the nested label is never the wrapper's class",
    label !== null && String(label.className).includes("itemName") === false,
    label === null ? "no label" : String(label.className),
  );
  check(
    "the nested label shows the row's own name",
    label?.textContent === rowOf("memory")?.getAttribute("aria-label"),
    String(label?.textContent),
  );
}

/* ---------- 35. a column React re-drew is arranged in one delivery ---------- */
/* The 400ms scan left a freshly drawn column sitting in the Host's order until the next tick of
   the timer. The observer arranges it in the same delivery the DOM change is reported in, so the
   browser never gets to paint the order it is about to replace. */
boot();
{
  for (const node of [...column.children]) node.remove();
  const redrawn = buildColumn();
  for (const node of [...redrawn.children]) column.appendChild(node);
  flushObserver();
  check(
    "a column React re-drew is arranged in one delivery",
    rows().length === 8 && rankOrder().join(",") === PANELS.map((panel) => panel.id).join(","),
    rankOrder().join(","),
  );
}

/* ---------- 35. the Host holds the column until this half arranges it ---------- */
/* lib/index.js sets the attribute from the page's own head, so the column is hidden from the
   first paint; this half releases the hold once an arrangement is actually drawn. */
boot();
{
  const html = doc.documentElement;
  html.setAttribute("data-tidy-boot", "");
  check("the column is held while the first answer is in flight", html.hasAttribute("data-tidy-boot"), "");
  await tick();
  check("the hold is released once the column is arranged", html.hasAttribute("data-tidy-boot") === false, "");
}

/* ---------- 36. a column that is never arranged is shown anyway ---------- */
boot();
{
  const html = doc.documentElement;
  html.setAttribute("data-tidy-boot", "");
  flushRetry();
  check("a page that never arranged still shows its column", html.hasAttribute("data-tidy-boot") === false, "");
}

for (const r of results) console.log((r.pass ? "PASS " : "FAIL ") + r.name + "  ->  " + r.detail);
const failed = results.filter((r) => !r.pass);
console.log(failed.length === 0 ? "\nALL PASS (" + results.length + ")" : "\nFAILED " + failed.length);
if (failed.length !== 0) process.exitCode = 1;
