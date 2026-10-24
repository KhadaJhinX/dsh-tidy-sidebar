/** Host half of dsh-tidy-sidebar: keeps the shared panel arrangement on disk so a desktop page and a phone page read one order. */
import { watch } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
/** Route the sidebar client reads and writes. */
const PREFS_ROUTE = "/tidy-sidebar/prefs";
/** Route a client holds open so a write anywhere reaches every open page at once. */
const WATCH_ROUTE = "/tidy-sidebar/watch";
/** Upper bound on one stored arrangement; the real payload is a few hundred bytes. */
const PREFS_BODY_LIMIT = 64 * 1024;
/** How long an idle watch waits before it answers; short enough that a tunnel cannot cut it first. */
const WATCH_IDLE_MS = 90000;
const EMPTY_PREFS = {
	order: [],
	folded: [],
	open: false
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
		folded: asIds(value.folded),
		open: value.open === true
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
/** The installed browser bundle, so a page can tell whether the code it runs is that code. */
function bundleFile() {
	return fileURLToPath(new URL("./client.js", import.meta.url));
}
/** The version installed on disk, so a page can tell it is running an older bundle. */
async function packageVersion() {
	try {
		const text = await readFile(new URL("../package.json", import.meta.url), "utf8");
		const version = JSON.parse(text)?.version;
		return typeof version === "string" ? version : null;
	} catch {
		return null;
	}
}
/** Identity of the browser bundle on disk; a page compares it with the one it loaded. */
async function bundleBuild() {
	try {
		const info = await stat(bundleFile());
		return `${Math.round(info.mtimeMs)}:${info.size}`;
	} catch {
		return null;
	}
}
/** Bumped on every stored arrangement; a watcher answers as soon as it differs. */
let revision = 1;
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
		writeJson(res, 200, {
			...await readPrefs(),
			revision,
			build: await bundleBuild(),
			version: await packageVersion()
		});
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
		writeJson(res, 200, {
			...await readPrefs(),
			revision,
			build: await bundleBuild(),
			version: await packageVersion()
		});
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
/**
* Calls `onChange` whenever the browser bundle is replaced on disk. A replaced file drops its
* watch, so the watch is re-armed after a rename and after an error.
*/
function watchBundle(onChange) {
	let watcher = null;
	let timer = null;
	const close = () => {
		try {
			watcher?.close();
		} catch {}
		watcher = null;
	};
	const arm = () => {
		try {
			watcher = watch(bundleFile(), () => {
				onChange();
				if (timer !== null) return;
				timer = setTimeout(() => {
					timer = null;
					close();
					arm();
				}, 200);
				timer.unref?.();
			});
			watcher.on("error", () => {});
			watcher.unref?.();
		} catch {}
	};
	arm();
	return () => {
		if (timer !== null) clearTimeout(timer);
		close();
	};
}
/** Web host routes; the sidebar's own page already runs against this Host. */
function apply(ctx) {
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
		/* A new bundle on disk wakes every held watch, whose answer carries the new build. */
		webCtx.effect(() => watchBundle(() => publish()), "tidy-sidebar: bundle watch");
	});
}
export { apply };
