// Exercises lib/index.js directly: the routes it registers, the file it writes,
// and the shapes it refuses. Run with `node test/host.test.mjs`.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HOST = process.env.HOST_JS ?? fileURLToPath(new URL("../lib/index.js", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "dsh-tidy-sidebar-"));
process.env.DSH_HOME = home;

const results = [];
const check = (name, pass, detail) => results.push({ name, pass, detail });

/* ---------- load the patched host module ---------- */
const mod = await import(pathToFileURL(HOST).href);
check("the host half exports apply", typeof mod.apply === "function", typeof mod.apply);
check("the host half declares no blocking inject list", mod.inject === void 0, String(mod.inject));

/* ---------- fake cordis context ---------- */
const routes = [];
const disposed = [];
/** The rows the host half pushes into every page's head. */
let injectRows = null;
const ctx = {
  effect(fn, label) {
    const dispose = fn();
    disposed.push(label);
    return dispose;
  },
  on(event, fn) {
    check("the column hold rides the page-injection table", event === "webserver/index-inject", event);
    injectRows = fn;
    return () => {
      injectRows = null;
    };
  },
  inject(names, fn) {
    check("the route waits for the webServer service", names.length === 1 && names[0] === "webServer", JSON.stringify(names));
    fn({
      effect(fn2, label) {
        const dispose = fn2();
        disposed.push(label);
        return dispose;
      },
      webServer: {
        register(next) {
          routes.push(next);
          return () => {};
        },
      },
    });
  },
};
mod.apply(ctx);
/* ---------- the head rows every page gets ---------- */
const table = [];
injectRows?.(table);
const styleRow = table.find((row) => row.kind === "style") ?? null;
const scriptRow = table.find((row) => row.kind === "script") ?? null;
check(
  "the page hides the column before it is arranged",
  styleRow !== null && styleRow.text.includes('data-tidy-boot') && styleRow.text.includes('panelList') && styleRow.text.includes("visibility:hidden"),
  String(styleRow?.text),
);
check(
  "the hold is set from the page's own head",
  scriptRow !== null && scriptRow.placement === "head" && scriptRow.text.includes("documentElement.setAttribute") && scriptRow.text.includes("data-tidy-boot"),
  String(scriptRow?.text),
);
check(
  "a page whose client half never runs drops the hold",
  scriptRow !== null && scriptRow.text.includes("removeAttribute") && scriptRow.text.includes("1200"),
  String(scriptRow?.text),
);
const route = routes.find((r) => r.path === "/tidy-sidebar/prefs") ?? null;
const watchRoute = routes.find((r) => r.path === "/tidy-sidebar/watch") ?? null;
check("apply registers the prefs prefix route", route !== null && route.kind === "prefix", JSON.stringify(route && route.kind));
check("the route lives under /tidy-sidebar", route !== null && route.path === "/tidy-sidebar/prefs", String(route && route.path));
check("apply registers the watch prefix route", watchRoute !== null && watchRoute.kind === "prefix", String(watchRoute && watchRoute.path));
/** The arrangement alone; the revision the client uses to notice a change travels with it. */
const body = (json) => {
  const { revision, ...rest } = json ?? {};
  return rest;
};

/* ---------- request helpers ---------- */
function makeReq(method, path, body) {
  const chunks = body === void 0 ? [] : [Buffer.from(body, "utf8")];
  const closers = [];
  return {
    method,
    url: path,
    on(event, fn) {
      if (event === "close") closers.push(fn);
    },
    /** Let the server see the peer go away, so a held watch is released. */
    close() {
      for (const fn of closers) fn();
    },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}
function makeRes() {
  const out = { status: 0, headers: null, body: "" };
  return {
    out,
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers;
    },
    end(text) {
      out.body = text;
    },
  };
}
async function call(method, path, body) {
  const res = makeRes();
  await route.handler(makeReq(method, path, body), res);
  let parsed = null;
  try {
    parsed = JSON.parse(res.out.body);
  } catch {}
  return { status: res.out.status, headers: res.out.headers, json: parsed, raw: res.out.body };
}

/* ---------- behaviour ---------- */
let got = await call("GET", "/tidy-sidebar/prefs");
check(
  "an empty home answers an empty arrangement",
  got.status === 200 && JSON.stringify(body(got.json)) === JSON.stringify({ order: [], folded: [] }),
  got.raw,
);

got = await call("POST", "/tidy-sidebar/prefs", JSON.stringify({ order: ["skills", "plugins"], folded: ["purge"], junk: 1 }));
check(
  "a POST stores only the three known fields",
  got.status === 200 && JSON.stringify(body(got.json)) === JSON.stringify({ order: ["skills", "plugins"], folded: ["purge"] }),
  got.raw,
);
const file = join(home, "tidy-sidebar", "panel-prefs.json");
check("the arrangement lands under the DSH home", existsSync(file), file);
check(
  "the file holds exactly what the client sent",
  JSON.stringify(JSON.parse(readFileSync(file, "utf8"))) === JSON.stringify({ order: ["skills", "plugins"], folded: ["purge"] }),
  readFileSync(file, "utf8"),
);

got = await call("GET", "/tidy-sidebar/prefs");
check(
  "the next GET reads the stored arrangement back",
  JSON.stringify(body(got.json)) === JSON.stringify({ order: ["skills", "plugins"], folded: ["purge"] }),
  got.raw,
);

got = await call("GET", "/tidy-sidebar/prefs/");
check("a trailing slash answers too", got.status === 200, got.raw);

got = await call("GET", "/tidy-sidebar/other");
check("another path under the prefix is a 404", got.status === 404, got.raw);

got = await call("DELETE", "/tidy-sidebar/prefs");
check("an unsupported method is a 405", got.status === 405, got.raw);

got = await call("POST", "/tidy-sidebar/prefs", "{not json");
check("broken JSON is a 400", got.status === 400, got.raw);

got = await call("POST", "/tidy-sidebar/prefs", JSON.stringify({ order: Array.from({ length: 400 }, (_, i) => "p" + i) }));
check("the order list is capped at 256 ids", got.status === 200 && got.json.order.length === 256, String(got.json && got.json.order.length));

got = await call("POST", "/tidy-sidebar/prefs", JSON.stringify({ order: [1, null, "ok"], folded: "nope", open: "yes" }));
check(
  "non-string ids are dropped and folded is not an array",
  JSON.stringify(body(got.json)) === JSON.stringify({ order: ["ok"], folded: [] }),
  got.raw,
);

got = await call("POST", "/tidy-sidebar/prefs", "x".repeat(70 * 1024));
check("an oversized body is a 413", got.status === 413, got.raw);

check(
  "both halves are registered through an effect",
  disposed.length === 2 &&
    disposed.includes("tidy-sidebar: shared panel arrangement") &&
    disposed.includes("tidy-sidebar: hold the column until it is arranged"),
  JSON.stringify(disposed),
);

/* ---------- a stale temporary file never survives ---------- */
writeFileSync(join(home, "tidy-sidebar", "panel-prefs.json.999.tmp"), "{broken", "utf8");
got = await call("GET", "/tidy-sidebar/prefs");
check("a leftover temporary file does not corrupt the read", got.status === 200 && got.json.order.length === 1, got.raw);

/* ---------- the held watch route ---------- */
function watchRes() {
  const out = { status: 0, headers: null, body: "" };
  let settle;
  const done = new Promise((resolve) => {
    settle = resolve;
  });
  return {
    out,
    done,
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers;
    },
    end(text) {
      out.body = text;
      settle();
    },
  };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

let current = (await call("GET", "/tidy-sidebar/prefs")).json.revision;
const openWatchers = [];
let held = watchRes();
watchRoute.handler(makeReq("GET", "/tidy-sidebar/watch?since=0"), held);
await held.done;
check(
  "a watch behind the current revision answers at once",
  held.out.status === 200 && JSON.parse(held.out.body).revision === current,
  held.out.body,
);

/* the answer carries the arrangement, so a woken page needs no second request */
check(
  "the immediate watch answer carries the arrangement",
  JSON.parse(held.out.body).order.length === 1,
  held.out.body,
);

held = watchRes();
let heldReq = makeReq("GET", `/tidy-sidebar/watch?since=${current}`);
openWatchers.push(heldReq);
watchRoute.handler(heldReq, held);
await tick();
check("a watch that is up to date stays open", held.out.status === 0, String(held.out.status));

await call("POST", "/tidy-sidebar/prefs", JSON.stringify({ order: ["memory"], folded: [] }));
await held.done;
const woken = JSON.parse(held.out.body).revision;
check("a stored arrangement wakes the held watch", held.out.status === 200 && woken > current, held.out.body);
check(
  "the woken watch answers with the arrangement it woke for",
  JSON.parse(held.out.body).order.join(",") === "memory" && JSON.parse(held.out.body).folded.length === 0,
  held.out.body,
);

current = woken;
held = watchRes();
heldReq = makeReq("GET", "/tidy-sidebar/watch?since=" + current);
openWatchers.push(heldReq);
watchRoute.handler(heldReq, held);
await tick();
check("the next watch opens again after a wake", held.out.status === 0, String(held.out.status));

for (const watcher of openWatchers) watcher.close();

const del = watchRes();
watchRoute.handler(makeReq("DELETE", "/tidy-sidebar/watch"), del);
await del.done;
check("a watch only accepts GET", del.out.status === 405, del.out.body);

const nowhere = await call("GET", "/tidy-sidebar/other");
check("an unrelated path under the prefix is a 404", nowhere.status === 404, nowhere.raw);

rmSync(home, { recursive: true, force: true });

for (const r of results) console.log((r.pass ? "PASS " : "FAIL ") + r.name + "  ->  " + r.detail);
const failed = results.filter((r) => !r.pass);
console.log(failed.length === 0 ? "\nALL PASS (" + results.length + ")" : "\nFAILED " + failed.length);
