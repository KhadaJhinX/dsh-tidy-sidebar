// Dependency-free render test for lib/client.js.
// Fakes just enough React + host stubs to render SidebarRoot, then exercises
// drag-and-drop reordering, the 更多 bucket and the cross-device sync loop
// through the real component code. Run with `node test/render.test.mjs`.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TARGET = process.env.CLIENT_JS ?? fileURLToPath(new URL("../lib/client.js", import.meta.url));
const code = readFileSync(TARGET, "utf8");

/* ---------- minimal React ---------- */
const hookStore = [];
let hookIndex = 0;
let dirty = false;
const react = {
  useState(init) {
    const i = hookIndex++;
    if (!(i in hookStore)) hookStore[i] = typeof init === "function" ? init() : init;
    const set = (value) => {
      hookStore[i] = typeof value === "function" ? value(hookStore[i]) : value;
      dirty = true;
    };
    return [hookStore[i], set];
  },
  useRef(init) {
    const i = hookIndex++;
    if (!(i in hookStore)) hookStore[i] = { current: init };
    return hookStore[i];
  },
  useEffect(fn, deps) {
    const i = hookIndex++;
    const prev = hookStore[i];
    const same =
      prev !== void 0 &&
      prev.deps !== void 0 &&
      deps !== void 0 &&
      prev.deps.length === deps.length &&
      deps.every((d, k) => Object.is(d, prev.deps[k]));
    if (same) return;
    if (prev !== void 0 && typeof prev.cleanup === "function") prev.cleanup();
    const entry = { source: fn, deps };
    hookStore[i] = entry;
    const cleanup = fn();
    if (typeof cleanup === "function") entry.cleanup = cleanup;
  },
  useMemo(fn) {
    hookIndex++;
    return fn();
  },
  useCallback(fn) {
    hookIndex++;
    return fn;
  },
};
const jsx = (type, props) => ({ $$el: true, type, props: props ?? {} });
const jsxRuntime = { jsx, jsxs: jsx, Fragment: "Fragment" };

/* ---------- host stubs ---------- */
/* The bundle polls with a bare setInterval; keep it under the test's control. */
const intervals = new Map();
let intervalSeq = 0;
globalThis.setInterval = (fn) => {
  const id = ++intervalSeq;
  intervals.set(id, fn);
  return id;
};
globalThis.clearInterval = (id) => {
  intervals.delete(id);
};
/** Fire every live poll once, then let its fetch settle. */
const poll = async () => {
  for (const fn of [...intervals.values()]) fn();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};
const storage = new Map();
const listeners = new Map();
/** What the host route answers: null means the route is absent (404). */
let remoteState = null;
/** Whether the host exposes the held watch route. */
let watchSupported = false;
/** Host revision, bumped by every stored arrangement. */
let revisionState = 1;
/** Watch requests held open, waiting for the next bump. */
const heldWatches = [];
let watchRequests = 0;
/** Plain GET /prefs reads; a watch answer that already carries the arrangement must not add one. */
let prefsReads = 0;
const posted = [];
/** The arrangement a watch answer carries; a host without one answers the revision alone. */
const watchPayload = () => (remoteState === null ? { revision: revisionState } : { ...remoteState, revision: revisionState });
const bumpWatches = () => {
  revisionState += 1;
  for (const resolve of heldWatches.splice(0)) resolve({ ok: true, status: 200, json: async () => watchPayload() });
};
/** Store an arrangement the way the other device would. */
const setRemote = (next) => {
  remoteState = next;
  bumpWatches();
};
globalThis.fetch = async (url, init) => {
  const method = init?.method ?? "GET";
  if (method === "POST") {
    const body = JSON.parse(init.body);
    posted.push(body);
    /* the real host stores it, so a later read returns what was just written */
    remoteState = { order: body.order, folded: body.folded, open: body.open };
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
  return { ok: true, status: 200, json: async () => remoteState };
};
const windowStub = {
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
  setTimeout: () => 0,
  clearTimeout: () => {},
  addEventListener: (type, fn) => {
    const list = listeners.get(type) ?? [];
    list.push(fn);
    listeners.set(type, list);
  },
  removeEventListener: (type, fn) => {
    const list = listeners.get(type);
    if (list === void 0) return;
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  },
  __ModuleLoader__: { load: () => {} },
};
const emit = (type, event) => {
  for (const fn of listeners.get(type) ?? []) fn(event);
};
/** The row a finger is over, or null. */
let hitRow = null;
const docListeners = new Map();
const documentStub = {
  baseURI: "http://test.local/",
  hidden: false,
  focused: true,
  hasFocus() {
    return this.focused;
  },
  documentElement: { hasAttribute: () => false },
  querySelector: () => ({}),
  createElement: () => ({ dataset: {}, textContent: "" }),
  head: { appendChild: () => {} },
  addEventListener: (type, fn) => {
    const list = docListeners.get(type) ?? [];
    list.push(fn);
    docListeners.set(type, list);
  },
  removeEventListener: (type, fn) => {
    const list = docListeners.get(type);
    if (list === void 0) return;
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  },
  emitDoc: (type) => {
    for (const fn of docListeners.get(type) ?? []) fn();
  },
  elementFromPoint: () => {
    if (hitRow === null) return null;
    const row = {
      getAttribute: () => hitRow.id,
      getBoundingClientRect: () => ({ top: hitRow.top, height: hitRow.height }),
    };
    return { closest: (selector) => (selector === "[data-panel-row]" ? row : null) };
  },
};

/* ---------- fake module deps ---------- */
const Tooltip = (props) => props.children;
const primitives = new Proxy(
  {
    Tooltip,
    isDarwinDesktop: () => false,
    ShortcutKeys: () => null,
  },
  { get: (t, k) => (k in t ? t[k] : () => null) },
);
const slots = { resolveSlotLabel: (label) => (typeof label === "string" ? label : null) };
const store = {
  createSnapshotStore(initial) {
    let value = initial;
    return {
      getSnapshot: () => value,
      set: (next) => {
        value = next;
      },
    };
  },
};
const modules = {
  react,
  "react/jsx-runtime": jsxRuntime,
  "@deepseek-ai/dsh-client-store": store,
  "@deepseek-ai/dsh-client-ui-slots": slots,
  "@deepseek-ai/dsh-client-ui-primitives": primitives,
};

/* ---------- load the bundle ---------- */
let exported = null;
const windowProxy = {
  ...windowStub,
  __ModuleLoader__: {
    load({ factory }) {
      exported = factory((spec) => {
        if (!(spec in modules)) throw new Error("unstubbed module: " + spec);
        return modules[spec];
      });
    },
  },
};
new Function("window", "document", "console", code)(windowProxy, documentStub, console);

/* ---------- drive apply() ---------- */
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
const components = {};
const ctx = {
  get: (name) => ({ startSession() {}, track() {}, toggleSidebar() {}, selectPanel() {} }),
  effect: (fn) => {
    fn();
  },
  locale: { register: () => {}, subscribe: () => () => {} },
  layout: { toggleSidebar() {}, selectPanel() {} },
  shortcuts: { catalog: () => [] },
  uiWorkspace: { startSession() {} },
  slots: {
    entriesOfSlot: (name) => (name === "sidebar.panellist" ? PANELS.map((p) => ({ options: p })) : []),
    subscribe: () => () => {},
    inject: (name, register) => register(),
    register: (options, component) => {
      components[options.name] = component;
      return () => {};
    },
  },
};
exported.apply(ctx);
const SidebarRoot = components.sidebar;
if (typeof SidebarRoot !== "function") throw new Error("sidebar component not registered");

/* ---------- render helpers ---------- */
const panelsSnapshot = PANELS.slice().sort((a, b) => a.order - b.order);
const selected = [];
const props = {
  collapsed: false,
  width: 280,
  startSession() {},
  toggleSidebar() {},
  selectPanel: (id) => selected.push(id),
  usePanels: (selector) => selector(panelsSnapshot),
  useShortcuts: (selector) => selector([]),
  usePanelInfo: (selector) => selector({ activePanelId: null }),
  t: (key) => key,
  renderSlot: () => null,
};

function walk(node, out) {
  if (node === null || node === void 0 || node === false || node === true) return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return;
  }
  if (typeof node === "string" || typeof node === "number") {
    out.push({ text: String(node) });
    return;
  }
  if (!node.$$el) return;
  if (typeof node.type === "function") {
    walk(node.type(node.props), out);
    return;
  }
  out.push({ tag: node.type, props: node.props });
  walk(node.props.children, out);
}

function remount(nextProps) {
  hookStore.length = 0;
  /* A fresh mount never inherits the previous mount's poll or held watch. */
  intervals.clear();
  heldWatches.length = 0;
  Object.assign(props, nextProps);
  return render();
}

function render() {
  hookIndex = 0;
  dirty = false;
  const tree = SidebarRoot(props);
  const nodes = [];
  walk(tree, nodes);
  return nodes;
}

const ROW_LABELS = new Set([...PANELS.map((p) => p.label), "更多", "收起"]);
function rows(nodes) {
  return nodes
    .filter((n) => n.tag === "button" && ROW_LABELS.has(n.props["aria-label"]))
    .map((n) => n.props["aria-label"]);
}
function button(nodes, label) {
  return nodes.find((n) => n.tag === "button" && n.props["aria-label"] === label);
}
function texts(nodes, label) {
  const b = button(nodes, label);
  if (b === void 0) return [];
  const out = [];
  walk(b.props.children, out);
  return out.filter((n) => n.text).map((n) => n.text);
}

/* ---------- drag gestures ---------- */
const ROW_BOX = { getBoundingClientRect: () => ({ top: 100, height: 36 }) };
const dragEvent = (clientY) => ({
  preventDefault() {},
  dataTransfer: { setData() {}, effectAllowed: "", dropEffect: "" },
  clientY,
  currentTarget: ROW_BOX,
});
const start = (nodes, label) => button(nodes, label).props.onDragStart(dragEvent(100));
const hover = (nodes, label, clientY = 110) => button(nodes, label).props.onDragOver(dragEvent(clientY));
const leave = (nodes, label) => button(nodes, label).props.onDragLeave();
const dropOn = (nodes, label, clientY = 110) => button(nodes, label).props.onDrop(dragEvent(clientY));
const endDrag = (nodes, label) => button(nodes, label).props.onDragEnd();

/** Pick a row up and hover a target, leaving the drag open. */
function liftOnto(fromLabel, toLabel, clientY = 110) {
  let nodes = render();
  start(nodes, fromLabel);
  nodes = render();
  if (toLabel !== void 0) {
    hover(nodes, toLabel, clientY);
    nodes = render();
  }
  return nodes;
}
/** Pick a row up, hover a target and drop it there. */
function dropAt(fromLabel, toLabel, clientY = 110) {
  const nodes = liftOnto(fromLabel, toLabel, clientY);
  dropOn(nodes, toLabel, clientY);
  return render();
}

/* ---------- assertions ---------- */
const results = [];
const check = (name, pass, detail) => results.push({ name, pass, detail });
const prefs = () => JSON.parse(storage.get("dsh.sidebar.panelPrefs.v1") ?? "null");

let nodes = render();
let labels = rows(nodes);
check(
  "fresh: all 8 rows, no 更多 while the bucket is empty",
  labels.length === 8 && !labels.includes("更多") && !labels.includes("收起"),
  labels.join(" | "),
);

/* 更多 appears as a drop target as soon as a row is lifted */
nodes = liftOnto("技能管理");
labels = rows(nodes);
check("lifting a row reveals 更多 as a drop target", labels.length === 9 && labels[8] === "更多", labels.join(" | "));
endDrag(nodes, "技能管理");
nodes = render();
labels = rows(nodes);
check("ending the drag hides 更多 again", labels.length === 8 && !labels.includes("更多"), labels.join(" | "));

/* drag 技能管理 into the 更多 bucket */
nodes = liftOnto("技能管理", "更多");
check("hovering 更多 highlights the bucket", button(nodes, "更多").props.className.includes("panelDropInto"), button(nodes, "更多").props.className);
nodes = dropAt("技能管理", "更多");
labels = rows(nodes);
check(
  "dropping on 更多 files the row away",
  labels.length === 8 && !labels.includes("技能管理") && labels[7] === "更多",
  labels.join(" | "),
);
check("the drop does not also toggle the bucket", !labels.includes("收起"), labels.join(" | "));
check("更多 never shows a count", !texts(nodes, "更多").some((t) => /^\d+$/.test(t)), texts(nodes, "更多").join(","));
check("folded state persisted", JSON.stringify(prefs()?.folded) === JSON.stringify(["skills"]), JSON.stringify(prefs()));

/* a second row joins the bucket */
nodes = dropAt("记忆系统", "更多");
labels = rows(nodes);
check("a second row also files away", labels.length === 7 && !labels.includes("记忆系统"), labels.join(" | "));

/* expand the bucket: filed rows collect at the bottom, newest on top */
button(nodes, "更多").props.onClick();
nodes = render();
labels = rows(nodes);
check(
  "opening 更多 lists the bucket in place",
  labels.length === 9 && labels[8] === "收起" && labels.includes("技能管理") && labels.includes("记忆系统"),
  labels.join(" | "),
);
check("the bucket keeps its own order, newest first", labels.indexOf("记忆系统") < labels.indexOf("技能管理"), labels.join(" | "));
check(
  "the bucket sits below the ordinary rows",
  labels[labels.length - 3] === "记忆系统" && labels[labels.length - 2] === "技能管理",
  labels.join(" | "),
);

/* drag a filed row back out onto an ordinary row */
nodes = dropAt("技能管理", "插件", 90);
labels = rows(nodes);
check("dragging a filed row out restores it at the top", labels[0] === "技能管理", labels.join(" | "));
check("the row left the bucket", JSON.stringify(prefs()?.folded) === JSON.stringify(["memory"]), JSON.stringify(prefs()));
check("order persisted", prefs()?.order?.[0] === "skills", JSON.stringify(prefs()?.order));

/* reorder two ordinary rows */
nodes = dropAt("Purge", "插件市场", 110);
labels = rows(nodes);
check("ordinary rows reorder", labels.indexOf("Purge") < labels.indexOf("插件市场"), labels.join(" | "));

/* collapse the bucket */
button(nodes, "收起").props.onClick();
nodes = render();
labels = rows(nodes);
check(
  "closing 更多 hides the filed row again",
  labels.length === 8 && labels[7] === "更多" && !labels.includes("记忆系统") && labels[0] === "技能管理",
  labels.join(" | "),
);

/* a row inside the bucket shows the same edge line as ordinary rows */
button(nodes, "更多").props.onClick();
nodes = render();
nodes = liftOnto("上下文洞察", "记忆系统", 110);
const foldedCls = button(nodes, "记忆系统").props.className;
check(
  "a row inside 更多 shows the same edge line as outside",
  foldedCls.includes("panelDropBefore") && !foldedCls.includes("panelDropInto"),
  foldedCls,
);
const plainCls = button(nodes, "插件").props.className;
check("an ordinary row shows the edge line too", plainCls.includes("panelDraggable"), plainCls);
nodes = dropAt("上下文洞察", "记忆系统", 110);
labels = rows(nodes);
check(
  "dropping inside the bucket places the row on the marked side",
  labels[labels.length - 3] === "上下文洞察" && labels[labels.length - 2] === "记忆系统",
  labels.join(" | "),
);
check(
  "both rows are in the bucket",
  JSON.stringify(prefs()?.folded) === JSON.stringify(["context-insight", "memory"]),
  JSON.stringify(prefs()?.folded),
);

/* emptying the bucket removes 更多 again */
for (const label of ["上下文洞察", "记忆系统"]) {
  nodes = dropAt(label, "插件", 90);
}
labels = rows(nodes);
check("emptying the bucket removes 更多", labels.length === 8 && !labels.includes("更多"), labels.join(" | "));

/* rail mode keeps every icon and drops the bucket */
nodes = remount({ collapsed: true });
labels = rows(nodes);
check("rail shows all 8, no 更多", labels.length === 8 && !labels.includes("更多"), labels.join(" | "));

/* ---------- touch gestures: the phone path, mouse untouched ---------- */
const tick = () => new Promise((resolve) => setTimeout(resolve, 340));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* Mount asks once immediately; give the mocked round trip a few turns to land. */
const settleFallback = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};
const press = (nodes, label, pointerType) =>
  button(nodes, label).props.onPointerDown({ pointerType, clientX: 60, clientY: 120 });
const nudge = (nodes, label, x, y) =>
  button(nodes, label).props.onPointerMove({ pointerType: "touch", clientX: x, clientY: y });

nodes = remount({ collapsed: false });
press(nodes, "插件", "mouse");
await tick();
nodes = render();
labels = rows(nodes);
check("a mouse press never starts a touch drag", labels.length === 8 && !labels.includes("更多"), labels.join(" | "));

nodes = render();
press(nodes, "插件", "mouse");
nudge(nodes, "插件", 200, 400);
await tick();
nodes = render();
labels = rows(nodes);
check("moving the mouse never starts a touch drag either", labels.length === 8, labels.join(" | "));

nodes = render();
press(nodes, "记忆系统", "touch");
await tick();
nodes = render();
labels = rows(nodes);
check(
  "a long press on a row arms the touch drag and reveals 更多",
  labels.length === 9 && labels[8] === "更多",
  labels.join(" | "),
);

hitRow = { id: "context-insight", top: 100, height: 36 };
emit("touchmove", { cancelable: true, preventDefault() {}, touches: [{ clientX: 60, clientY: 110 }] });
nodes = render();
const touchCls = button(nodes, "上下文洞察").props.className;
check("the row under the finger shows the same edge line", touchCls.includes("panelDropBefore"), touchCls);
emit("touchend", {});
await new Promise((resolve) => setImmediate(resolve));
nodes = render();
labels = rows(nodes);
check(
  "dropping by touch reorders the rows",
  labels[1] === "记忆系统" && labels[2] === "上下文洞察",
  labels.join(" | "),
);
check(
  "the touch drop is written to the host",
  posted.length > 0 && posted[posted.length - 1].order[1] === "memory",
  JSON.stringify(posted[posted.length - 1] ?? null),
);

button(nodes, "记忆系统").props.onClick();
check("the click after a touch drop is swallowed", selected.length === 0, JSON.stringify(selected));

/* ---------- the host holds the arrangement both clients read ---------- */
/* This block covers the fallback path: the host has no watch route. */
watchSupported = false;
storage.clear();
hitRow = null;
setRemote({ order: ["skills", "plugins"], folded: ["purge"], open: false });
nodes = remount({ collapsed: false });
await settleFallback();
nodes = render();
labels = rows(nodes);
check(
  "the arrangement stored on the host wins on mount",
  labels[0] === "技能管理" && labels[1] === "插件",
  labels.join(" | "),
);

/* a fresh install with an empty host must push what the desktop already had */
storage.clear();
setRemote({ order: [], folded: [], open: false });
storage.set("dsh.sidebar.panelPrefs.v1", JSON.stringify({ order: ["memory", "plugins"], folded: [], open: false }));
posted.length = 0;
nodes = remount({ collapsed: false });
await settleFallback();
check(
  "a local arrangement is uploaded when the host has none yet",
  posted.length === 1 && posted[0].order[0] === "memory",
  JSON.stringify(posted),
);

/* an older Host without the route must not disturb the local copy */
storage.clear();
storage.set("dsh.sidebar.panelPrefs.v1", JSON.stringify({ order: ["memory", "plugins"], folded: [], open: false }));
remoteState = null;
posted.length = 0;
nodes = remount({ collapsed: false });
await settleFallback();
nodes = render();
labels = rows(nodes);
check(
  "an unreachable host route leaves the local arrangement alone",
  labels[0] === "记忆系统" && posted.length === 0,
  labels.join(" | ") + " posted=" + posted.length,
);

/* the phone reorders while the page sits there: the fallback has to notice by itself */
storage.clear();
hitRow = null;
setRemote({ order: ["plugins", "purge", "memory"], folded: [], open: false });
nodes = remount({ collapsed: false });
await settleFallback();
nodes = render();
check("both devices start from the shared arrangement", rows(nodes)[0] === "插件", rows(nodes).join(" | "));

setRemote({ order: ["memory", "skills", "plugins"], folded: [], open: false });
await sleep(2800);
nodes = render();
labels = rows(nodes);
check(
  "a change made on the other device is adopted without a reload",
  labels[0] === "记忆系统" && labels[1] === "技能管理",
  labels.join(" | "),
);

/* a hidden page must not keep asking */
documentStub.hidden = true;
setRemote({ order: ["purge", "memory", "skills"], folded: [], open: false });
await sleep(2800);
nodes = render();
labels = rows(nodes);
check("a hidden page skips the ask", labels[0] === "记忆系统", labels.join(" | "));

documentStub.hidden = false;
documentStub.emitDoc("visibilitychange");
await settleFallback();
nodes = render();
labels = rows(nodes);
check("coming back to the page syncs at once", labels[0] === "Purge", labels.join(" | "));

/* a local drag must win over an ask that was already in flight */
storage.clear();
posted.length = 0;
setRemote({ order: ["plugins", "purge", "memory"], folded: [], open: false });
nodes = remount({ collapsed: false });
await settleFallback();
nodes = render();
press(nodes, "记忆系统", "touch");
await tick();
nodes = render();
hitRow = { id: "plugins", top: 100, height: 36 };
emit("touchmove", { cancelable: true, preventDefault() {}, touches: [{ clientX: 60, clientY: 110 }] });
emit("touchend", {});
await settleFallback();
nodes = render();
const afterDrop = rows(nodes).join(" | ");
/* the host still holds the pre-drag order here, so a naive ask would undo the drop */
await sleep(400);
nodes = render();
labels = rows(nodes);
check("an ask right after a local drop never undoes it", labels.join(" | ") === afterDrop, afterDrop + "  ->  " + labels.join(" | "));

/* ---------- the held watch makes a change arrive without asking ---------- */
const drain = async () => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
};

storage.clear();
documentStub.hidden = false;
documentStub.focused = true;
hitRow = null;
posted.length = 0;
watchSupported = true;
setRemote({ order: ["plugins", "purge", "memory"], folded: [], open: false });
nodes = remount({ collapsed: false });
await drain();
nodes = render();
labels = rows(nodes);
check("the held watch delivers the shared arrangement", labels[0] === "插件" && labels[1] === "Purge", labels.join(" | "));

const watchesBefore = watchRequests;
setRemote({ order: ["memory", "skills", "plugins"], folded: [], open: false });
await drain();
nodes = render();
labels = rows(nodes);
check(
  "a change on the other device arrives while the page just waits",
  labels[0] === "记忆系统" && labels[1] === "技能管理",
  labels.join(" | "),
);

/* the woken watch already carried the arrangement, so no follow-up read happens */
const readsBefore = prefsReads;
setRemote({ order: ["skills", "memory", "plugins"], folded: [], open: false });
await drain();
nodes = render();
labels = rows(nodes);
check(
  "a woken watch adopts its payload without a follow-up read",
  labels[0] === "技能管理" && prefsReads === readsBefore,
  labels.join(" | ") + "  reads: " + (prefsReads - readsBefore),
);

/* a held connection is one request, not a stream of them */
check(
  "watching costs one held request, not a polling loop",
  watchRequests - watchesBefore <= 2,
  "watch requests since the change: " + (watchRequests - watchesBefore),
);

/* a local drag still wins over a stale held reply */
posted.length = 0;
setRemote({ order: ["plugins", "purge", "memory"], folded: [], open: false });
await drain();
nodes = render();
press(nodes, "记忆系统", "touch");
await tick();
nodes = render();
hitRow = { id: "plugins", top: 100, height: 36 };
emit("touchmove", { cancelable: true, preventDefault() {}, touches: [{ clientX: 60, clientY: 110 }] });
emit("touchend", {});
await new Promise((resolve) => setImmediate(resolve));
nodes = render();
const heldDrop = labels = rows(nodes);
await drain();
nodes = render();
check(
  "a stale held reply never undoes a local drop",
  rows(nodes).join(" | ") === heldDrop.join(" | "),
  heldDrop.join(" | ") + "  ->  " + rows(nodes).join(" | "),
);

for (const r of results) console.log((r.pass ? "PASS " : "FAIL ") + r.name + "  ->  " + r.detail);
const failed = results.filter((r) => !r.pass);
console.log(failed.length === 0 ? "\nALL PASS (" + results.length + ")" : "\nFAILED " + failed.length);
