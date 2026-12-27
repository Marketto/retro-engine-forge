#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Register of what was really tested (R34): one row per change, case and game version. A proof belongs to a change by its
// patch-id (it survives a rebase or a new message) or by its title. "forge test" adds the rows; the human's plays by hand.
//   forge proofs record <commit> --case <name> --before <r> --after <r> [--version <v>] [--kind fix|regression] [--note <text>]
//   forge proofs coverage <A..B> [--versions "v1,v2"] [--json]        r = ok | failed | not-run
// For a fix, --before failed means that the bug was seen on the parent. Exit 1 from coverage = something is not proven.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readConf } from "./check-commits.mjs";

export const FIELDS = ["date", "commit", "patch", "title", "case", "version", "kind", "before", "after", "note"];
const RESULTS = ["ok", "failed", "not-run"];
const KINDS = ["fix", "regression"];
const clean = s => String(s ?? "").replace(/\s+/g, " ").trim();
const git = (repo, args, input) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", input, maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"] });

export function identity(repo, commit) {
  const patch = git(repo, ["patch-id", "--stable"], git(repo, ["show", commit])).split(" ")[0];
  return { commit: git(repo, ["rev-parse", "--short=10", `${commit}^{commit}`]).trim(), patch: patch.slice(0, 12) || "-",
    title: clean(git(repo, ["log", "-1", "--format=%s", commit])).replace(/^DRAFT /, "") };
}

export function load(file) {
  if (!fs.existsSync(file)) return [];
  const [head, ...rows] = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(l => l.split("\t"));
  if (!head) return [];
  if (head.join() !== FIELDS.join()) throw new Error(`${file}: unexpected header`);
  return rows.map(r => Object.fromEntries(FIELDS.map((f, i) => [f, r[i] ?? ""])));
}

// One writer at a time: several tests, also from different work folders, may share the register. The lock file is created
// exclusively and names its owner. It is abandoned when that process, on this computer, no longer exists; in any other
// doubtful case the human decides.
const LOCK_WAIT = 30000;
const readLock = f => { try { return fs.readFileSync(f, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; } };
const create = f => { try { fs.writeFileSync(f, `${process.pid} ${os.hostname()}\n`, { flag: "wx" }); return true; } catch (e) { if (e.code === "EEXIST") return false; throw e; } };
function abandoned(f) {
  const [, pid, host] = (readLock(f) || "").match(/^(\d+) (.+)\n$/) || [];
  if (!pid || host !== os.hostname()) return false;
  try { process.kill(Number(pid), 0); return false; } catch (e) { return e.code === "ESRCH"; }
}

export function locked(file, action, wait = LOCK_WAIT) {
  const lock = `${file}.lock`, cleaning = `${lock}.cleaning`, end = Date.now() + wait;
  while (!create(lock)) {
    // removed by one process at a time, after a second look: another one may have just replaced it
    if (abandoned(lock) && create(cleaning)) {
      try { if (abandoned(lock)) fs.rmSync(lock); } finally { fs.rmSync(cleaning, { force: true }); }
      continue;
    }
    if (Date.now() > end) throw new Error(`${lock} held by "${(readLock(lock) || "?").trim()}" for too long: if no test is running, delete it${fs.existsSync(cleaning) ? ` and ${cleaning}` : ""}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 + Math.random() * 40);
  }
  try { return action(); } finally { fs.rmSync(lock, { force: true }); }
}

export function record(file, repo, { commit, version, kind = "fix", before, after, note, case: name, now = new Date() }) {
  if (!clean(name) || !clean(version)) throw new Error("case and version are required");
  if (!KINDS.includes(kind)) throw new Error(`kind "${kind}": use ${KINDS.join(", ")}`);
  for (const r of [before, after]) if (!RESULTS.includes(r)) throw new Error(`result "${r}": use ${RESULTS.join(", ")}`);
  const row = { date: now.toISOString().slice(0, 16).replace("T", " "), ...identity(repo, commit), case: clean(name), version: clean(version), kind, before, after, note: clean(note) };
  const same = r => (r.patch === row.patch && row.patch !== "-" || r.commit === row.commit) && r.case === row.case && r.version === row.version;
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  locked(file, () => {
    const rows = [...load(file).filter(r => !same(r)), row];
    fs.writeFileSync(`${file}.tmp`, [FIELDS, ...rows.map(r => FIELDS.map(f => r[f]))].map(r => r.join("\t")).join("\n") + "\n");
    fs.renameSync(`${file}.tmp`, file);
  });
  return row;
}

// a fix is proven only when the bug was seen before; a regression case when it is fine on both sides
export function verdict(r) {
  if (r.after === "failed") return "FAILED";
  if (r.after !== "ok") return "not run";
  if (r.kind === "regression") return r.before === "ok" ? "no regression" : "changed";
  return r.before === "failed" ? "fixed" : "bug not seen before";
}

export function coverage(file, repo, range, versions) {
  if (!range?.includes("..")) throw new Error("expected a range: A..B");
  if (!versions.length) throw new Error("no game versions: --versions, or GAME_TITLE and OTHER_GAMES in forge.conf");
  const rows = load(file);
  const commits = git(repo, ["rev-list", "--reverse", range]).split("\n").filter(Boolean).map(c => {
    const me = identity(repo, c);
    const mine = rows.filter(r => r.title === me.title || (me.patch !== "-" && r.patch === me.patch));
    return { ...me, versions: Object.fromEntries(versions.map(v => [v, mine.filter(r => r.version === v).map(r => ({ case: r.case, verdict: verdict(r), date: r.date, note: r.note }))])) };
  });
  const good = c => ["fixed", "no regression"].includes(c.verdict);
  const gaps = commits.flatMap(c => [
    ...versions.filter(v => !c.versions[v].some(good) || c.versions[v].some(x => x.verdict === "FAILED")).map(v => `${c.commit} ${c.title}: ${v}`),
    ...(versions.some(v => c.versions[v].some(x => x.verdict === "fixed")) ? [] : [`${c.commit} ${c.title}: the fix itself`])]);
  return { commits, notProven: gaps };
}

export function markdown({ commits, notProven }, versions) {
  const cell = l => l.map(x => `${x.case}: ${x.verdict}`).join("<br>") || "—";
  return [`| Commit | Title | ${versions.join(" | ")} |`, `|${"---|".repeat(2 + versions.length)}`,
    ...commits.map(c => `| \`${c.commit}\` | ${c.title.replaceAll("|", "/")} | ${versions.map(v => cell(c.versions[v])).join(" | ")} |`),
    "", notProven.length ? `Not proven (say so, never fill it from memory):\n${notProven.map(g => `- ${g}`).join("\n")}` : "Everything is proven."].join("\n");
}

export const versionOf = conf => clean([conf.GAME_TITLE, conf.GAME_VERSION, conf.PLATFORM].filter(Boolean).join(" "));

function main([cmd, target, ...rest]) {
  const opt = {};
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i].replace(/^--/, "");
    if (k === "json") opt.json = true;
    else if (["case", "before", "after", "version", "versions", "kind", "note"].includes(k) && rest[i].startsWith("--") && i + 1 < rest.length) opt[k] = rest[++i];
    else throw new Error(`unknown option ${rest[i]}`);
  }
  if (!["record", "coverage"].includes(cmd) || !target) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(2, 7).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
    return cmd && cmd !== "--help" ? 2 : 0;
  }
  const conf = readConf(process.env.FORGE_CONF || path.join(process.cwd(), "forge.conf"));
  if (!conf.__dir) throw new Error("forge.conf not found: run \"forge init\"");
  const abs = p => (path.isAbsolute(p) ? p : path.join(conf.__dir, p));
  const file = abs(conf.PROOFS || "proofs.tsv"), repo = abs(conf.UPSTREAM);
  if (cmd === "record") { console.log(JSON.stringify(record(file, repo, { ...opt, commit: target, version: opt.version || versionOf(conf) }))); return 0; }
  const versions = (opt.versions ? opt.versions : [versionOf(conf), conf.OTHER_GAMES].filter(Boolean).join(",")).split(",").map(clean).filter(Boolean);
  const res = coverage(file, repo, target, versions);
  console.log(opt.json ? JSON.stringify(res, null, 2) : markdown(res, versions));
  return res.notProven.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error((e.stderr || e.message).toString().trim()); process.exitCode = 2; }
}
