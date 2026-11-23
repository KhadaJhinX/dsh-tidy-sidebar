/** Host half of dsh-tidy-sidebar: keeps the shared panel arrangement on disk so a desktop page and a phone page read one order. */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
/** Route the sidebar client reads and writes. */
const PREFS_ROUTE = "/tidy-sidebar/prefs";
/** Route a client holds open so a write anywhere reaches every open page at once. */
const WATCH_ROUTE = "/tidy-sidebar/watch";
/** Attribute the page carries while the column is not arranged yet. */
const BOOT_ATTR = "data-tidy-boot";
/** Keep the column out of the first paint: the Host draws it in its own order and the page re-orders it. */
const BOOT_STYLE = `[${BOOT_ATTR}] [class*="panelList"]>*{visibility:hidden}`;
/** Set that hold before the page draws anything, and drop it if nothing ever arranges the column. */
const BOOT_SCRIPT = `document.documentElement.setAttribute("${BOOT_ATTR}",""),setTimeout(function(){document.documentElement.removeAttribute("${BOOT_ATTR}")},1200)`;
/** Upper bound on one stored arrangement; the real payload is a few hundred bytes. */
const PREFS_BODY_LIMIT = 64 * 1024;
/** How long an idle watch waits before it answers; short enough that a tunnel cannot cut it first. */
const WATCH_IDLE_MS = 90000;
const EMPTY_PREFS = {
	order: [],
	folded: []
};
/** Arrangement file inside the DSH home. */
function prefsFile() {
	const home = process.env.DSH_HOME || join(homedir(), ".dsh");
	return join(home, "tidy-sidebar", "panel-prefs.json");
}
const asIds = (value) => Array.isArray(value) ? value.filter((id) => typeof id === "string").slice(0, 256) : [];
/** Keep only the fields the client uses, whatever arrives. */
function sanitizePrefs(value) {
	if (value === null || typeof value !== "object") return EMPTY_PREFS;
	return {
		order: asIds(value.order),
		folded: asIds(value.folded)
	};
}
async function readPrefs() {
	try {
		return sanitizePrefs(JSON.parse(await readFile(prefsFile(), "utf8")));
	} catch {
		return EMPTY_PREFS;
	}
}
/** Write through a temporary file so a half-written arrangement is never read. */
async function writePrefs(prefs) {
	const file = prefsFile();
	await mkdir(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	await writeFile(temp, JSON.stringify(prefs), "utf8");
	await rename(temp, file);
}
function writeJson(res, status, body) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(body));
}
/** Bumped on every stored arrangement; a watcher answers as soon as it differs. */
let revision = 1;
/** The body every read answers with: the arrangement and the revision it belongs to. */
async function currentState() {
	return {
		...await readPrefs(),
		revision
	};
}
/** Held responses waiting for the next write. Each entry answers its own response. */
const watchers = new Set();
function publish() {
	revision += 1;
	for (const wake of [...watchers]) wake();
}
/** Answer once this response's arrangement is newer than the caller's, or the idle limit passes. */
function holdWatch(req, res, since) {
	/* The answer carries the arrangement itself, so a woken page needs no second request. */
	const reply = async () => {
		if (res.writableEnded === true) return;
		writeJson(res, 200, await currentState());
	};
	if (since !== revision) {
		void reply();
		return;
	}
	let settled = false;
	const answer = () => {
		if (settled) return;
		settled = true;
		watchers.delete(answer);
		clearTimeout(timer);
		void reply();
	};
	const timer = setTimeout(answer, WATCH_IDLE_MS);
	watchers.add(answer);
	req.on?.("close", answer);
	res.on?.("close", answer);
}
async function prefsHandler(req, res) {
	if (req.method === "GET") {
		writeJson(res, 200, await currentState());
		return;
	}
	if (req.method !== "POST") {
		writeJson(res, 405, { error: "method-not-allowed" });
		return;
	}
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > PREFS_BODY_LIMIT) {
			writeJson(res, 413, { error: "body-too-large" });
			return;
		}
		chunks.push(chunk);
	}
	let parsed;
	try {
		parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		writeJson(res, 400, { error: "invalid-json" });
		return;
	}
	const prefs = sanitizePrefs(parsed);
	try {
		await writePrefs(prefs);
	} catch (error) {
		writeJson(res, 500, {
			error: "write-failed",
			message: String(error)
		});
		return;
	}
	publish();
	writeJson(res, 200, {
		...prefs,
		revision
	});
}
function watchHandler(req, res, url) {
	if (req.method !== "GET") {
		writeJson(res, 405, { error: "method-not-allowed" });
		return;
	}
	const raw = url.searchParams.get("since");
	const since = raw === null ? -1 : Number(raw);
	holdWatch(req, res, Number.isFinite(since) ? since : -1);
}
const handler = (req, res) => {
	const url = new URL(req.url ?? "/", "http://dsh.internal");
	const pathname = url.pathname;
	const onPrefs = pathname === PREFS_ROUTE || pathname === `${PREFS_ROUTE}/`;
	const onWatch = pathname === WATCH_ROUTE || pathname === `${WATCH_ROUTE}/`;
	if (!onPrefs && !onWatch) {
		writeJson(res, 404, { error: "not-found" });
		return;
	}
	return onWatch ? watchHandler(req, res, url) : prefsHandler(req, res);
};
/** Web host routes; the sidebar's own page already runs against this Host. */
function apply(ctx) {
	ctx.effect(() => ctx.on("webserver/index-inject", (table) => {
		table.push({
			kind: "style",
			text: BOOT_STYLE
		}, {
			kind: "script",
			placement: "head",
			text: BOOT_SCRIPT
		});
	}), "tidy-sidebar: hold the column until it is arranged");
	ctx.inject(["webServer"], (webCtx) => {
		webCtx.effect(() => {
			const offPrefs = webCtx.webServer.register({
				kind: "prefix",
				path: PREFS_ROUTE,
				handler
			});
			const offWatch = webCtx.webServer.register({
				kind: "prefix",
				path: WATCH_ROUTE,
				handler
			});
			return () => {
				offPrefs?.();
				offWatch?.();
			};
		}, "tidy-sidebar: shared panel arrangement");
	});
}
export { apply };
