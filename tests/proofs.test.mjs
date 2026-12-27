import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { record, load, coverage, markdown, verdict } from "../tools/proofs.mjs";
import { audioLevel, leaks } from "../tools/measure.mjs";
import { init } from "../tools/init.mjs";
import { readConf } from "../tools/check-commits.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  g("init", "-q", "-b", "master");
  const commit = (text, msg) => { fs.writeFileSync(path.join(dir, "a.txt"), text); g("add", "a.txt"); g("commit", "-q", "-m", msg); return g("rev-parse", "HEAD"); };
  commit("1\n", "start");
  return { dir, g, commit, file: path.join(dir, "p", "proofs.tsv") };
}

test("a proof follows the change through a new message, not through new code", t => {
  const r = repo(t);
  const c = r.commit("2\n", "ENGINE: Fix lamp");
  record(r.file, r.dir, { commit: c, case: "lamp", version: "A DOS", before: "failed", after: "ok" });
  r.g("commit", "-q", "--amend", "-m", "ENGINE: Keep the lamp lit");
  let res = coverage(r.file, r.dir, "HEAD~1..HEAD", ["A DOS", "A Amiga"]);
  assert.equal(res.commits[0].versions["A DOS"][0].verdict, "fixed");
  assert.deepEqual(res.notProven.length, 1);
  assert.match(markdown(res, ["A DOS", "A Amiga"]), /lamp: fixed \| — \|/);
  fs.writeFileSync(path.join(r.dir, "a.txt"), "3\n");
  r.g("commit", "-q", "-a", "--amend", "-m", "ENGINE: Keep the lamp lit");
  res = coverage(r.file, r.dir, "HEAD~1..HEAD", ["A DOS"]);
  assert.equal(res.commits[0].versions["A DOS"].length, 0);
});

test("a repeated case replaces its row; regressions alone do not prove the fix", t => {
  const r = repo(t);
  const c = r.commit("2\n", "Fix lamp");
  const row = { commit: c, case: "walk", version: "A", kind: "regression", before: "ok" };
  record(r.file, r.dir, { ...row, after: "failed" });
  assert.equal(coverage(r.file, r.dir, "HEAD~1..HEAD", ["A"]).commits[0].versions.A[0].verdict, "FAILED");
  record(r.file, r.dir, { ...row, after: "ok", note: "a\tb\nc" });
  assert.equal(load(r.file).length, 1);
  assert.equal(load(r.file)[0].note, "a b c");
  assert.deepEqual(coverage(r.file, r.dir, "HEAD~1..HEAD", ["A"]).notProven.map(g => g.split(": ").pop()), ["the fix itself"]);
});

test("verdicts and refused values", t => {
  assert.equal(verdict({ kind: "fix", before: "ok", after: "ok" }), "bug not seen before");
  assert.equal(verdict({ kind: "regression", before: "failed", after: "ok" }), "changed");
  assert.equal(verdict({ kind: "fix", before: "failed", after: "not-run" }), "not run");
  const r = repo(t);
  assert.throws(() => record(r.file, r.dir, { commit: "HEAD", case: "x", version: "A", before: "maybe", after: "ok" }), /maybe/);
  assert.throws(() => record(r.file, r.dir, { commit: "HEAD", case: "x", version: "", before: "ok", after: "ok" }), /required/);
  assert.throws(() => coverage(r.file, r.dir, "HEAD", ["A"]), /range/);
});

test("init creates a forge.conf that node and bash read in the same way, and proofs works with it", t => {
  const r = repo(t);
  r.commit("2\n", "Fix lamp");
  const work = path.join(r.dir, "work");
  fs.mkdirSync(work);
  init(work);
  const f = path.join(work, "forge.conf");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace('GAME_TITLE=""', 'GAME_TITLE="Fog Lighthouse"').replace('PLATFORM=""', 'PLATFORM="DOS"').replace('UPSTREAM="../target"', 'UPSTREAM=".."'));
  const conf = readConf(f);
  delete conf.__dir;
  const names = Object.keys(conf);
  const out = execFileSync("bash", ["-c", `. "$1"; shift; for n; do printf '%s\\n' "\${!n}"; done`, "x", f, ...names], { encoding: "utf8" });
  assert.deepEqual(out.split("\n").slice(0, -1), names.map(n => conf[n]));
  const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, "tools/cli.mjs"), "proofs", ...a], { cwd: work, encoding: "utf8", env: { ...process.env, FORGE_CONF: "" } });
  assert.equal(cli("record", "HEAD", "--case", "lamp", "--before", "failed", "--after", "ok").status, 0);
  const cov = cli("coverage", "HEAD~1..HEAD");
  assert.equal(cov.status, 0, cov.stderr);
  assert.match(cov.stdout, /Fog Lighthouse DOS.*\n.*\n.*lamp: fixed/);
  assert.equal(cli("coverage", "HEAD~1..HEAD", "--versions", "Fog Lighthouse DOS, Fog Lighthouse Amiga").status, 1);
});

test("audio level of raw and WAV recordings", () => {
  const raw = Buffer.alloc(44100 * 4);
  for (let i = 22050; i < 44100; i++) { raw.writeInt16LE(1000, i * 4); raw.writeInt16LE(1000, i * 4 + 2); }
  assert.equal(audioLevel(raw).rms, 707.1);
  assert.deepEqual(audioLevel(raw, { last: 0.5, max: 500 }), { rms: 1000, seconds: 0.5, ok: false });
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(22050, 24); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(raw.length, 40);
  assert.equal(audioLevel(Buffer.concat([h, raw])).seconds, 4);
  assert.throws(() => audioLevel(Buffer.alloc(0)), /empty/);
});

test("leaks: bytes, allocations and the first places outside the libraries", () => {
  const log = "    #0 0x1 in malloc (/usr/lib/liblsan.so)\n    #1 0x2 in Disk::open(char const*) engines/x/disk.cpp:42\nSUMMARY: LeakSanitizer: 97 byte(s) leaked in 3 allocation(s).\n";
  assert.deepEqual(leaks(log), { ok: false, bytes: 97, allocations: 3, seenIn: ["engines/x/disk.cpp:42"] });
  assert.equal(leaks("bye\n").ok, true);
  assert.throws(() => leaks("==1==LeakSanitizer has encountered a fatal error."), /debugger/);
});
