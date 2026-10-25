// Cut a release: bump the patch version, record it in CHANGELOG.md, run the
// tests, then commit, tag and push. The plugin market compares the repository's
// `package.json` version with the installed one, so a release without a version
// bump is invisible to it — this script exists so that never happens by hand.
//
//   node scripts/release.mjs            # 0.1.0 -> 0.1.1
//   node scripts/release.mjs 0.2.0      # explicit version
//   node scripts/release.mjs --dry-run  # print the plan, change nothing
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifestPath = new URL("../package.json", import.meta.url);
const changelogPath = new URL("../CHANGELOG.md", import.meta.url);
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
/** Words that become the changelog entry; without them the entry just names the version. */
const noteIndex = args.indexOf("--note");
const note = noteIndex === -1 ? null : args[noteIndex + 1] ?? null;
if (noteIndex !== -1 && (note === null || note.startsWith("--"))) throw new Error("release: --note needs a message after it");
const consumed = noteIndex === -1 ? [] : [noteIndex, noteIndex + 1];
const requested = args.find((arg, index) => !arg.startsWith("--") && !consumed.includes(index));

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const next = requested ?? bumpPatch(manifest.version);
if (!/^\d+\.\d+\.\d+$/.test(next)) throw new Error(`release: "${next}" is not a plain x.y.z version`);
if (next === manifest.version) throw new Error(`release: ${next} is already the current version`);

const run = (command, commandArgs) => {
	const output = execFileSync(command, commandArgs, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	return output.trim();
};

console.log(`release: ${manifest.version} -> ${next}`);
if (dryRun) {
	console.log("release: dry run, nothing written");
	process.exit(0);
}

manifest.version = next;
const manifestSource = readFileSync(manifestPath, "utf8");
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

// The browser half carries the version it was built for, so a page that is still
// running an older bundle can tell the Host has a newer one even when the file
// watcher missed the replacement.
const clientPath = new URL("../lib/client.js", import.meta.url);
const clientSource = readFileSync(clientPath, "utf8");
const stampPattern = /(const BUNDLE_VERSION = ")\d+\.\d+\.\d+(";)/;
if (!stampPattern.test(clientSource)) throw new Error("release: lib/client.js has no BUNDLE_VERSION to stamp");
const stamped = clientSource.replace(stampPattern, `$1${next}$2`);
if (stamped !== clientSource) writeFileSync(clientPath, stamped, "utf8");

const today = new Date().toISOString().slice(0, 10);
const existing = readFileSync(changelogPath, "utf8").replace(/^\uFEFF/, "");
const changelogSource = readFileSync(changelogPath, "utf8");
const heading = "# Changelog\n\n";
const body = existing.startsWith(heading) ? existing.slice(heading.length) : existing;
writeFileSync(changelogPath, `${heading}## ${next} — ${today}\n\n- ${note ?? `Release ${next}.`}\n\n${body}`, "utf8");

// A failing suite must not leave the tree half-bumped, so put the files back first.
console.log("release: running the test harnesses");
try {
	run(process.execPath, ["test/render.test.mjs"]);
	run(process.execPath, ["test/host.test.mjs"]);
} catch (error) {
	writeFileSync(manifestPath, manifestSource, "utf8");
	writeFileSync(clientPath, clientSource, "utf8");
	writeFileSync(changelogPath, changelogSource, "utf8");
	throw new Error(`release: ${next} was not released, the tree is unchanged\n${error.stdout ?? error.message}`);
}

console.log("release: committing and pushing");
run("git", ["add", "-A"]);
run("git", ["commit", "-m", `chore(release): ${next}`]);
run("git", ["tag", "-a", `v${next}`, "-m", `v${next}`]);
run("git", ["push", "--follow-tags"]);
console.log(`release: ${next} is published — the plugin market now offers it`);

function bumpPatch(version) {
	const parts = version.split(".").map((part) => Number.parseInt(part, 10));
	if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) throw new Error(`release: cannot read version "${version}"`);
	parts[2] += 1;
	return parts.join(".");
}
