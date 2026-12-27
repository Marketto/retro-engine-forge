import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { record, load, locked, coverage, markdown, verdict } from "../tools/proofs.mjs";
import { audioLevel, leaks, valgrind } from "../tools/measure.mjs";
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

test("writers in parallel lose no row, even when they start from an abandoned lock", async t => {
  const r = repo(t);
  fs.mkdirSync(path.dirname(r.file));
  fs.writeFileSync(`${r.file}.lock`, `${spawnSync(process.execPath, ["-e", ""]).pid} ${os.hostname()}\n`);
  r.commit("2\n", "Fix lamp");
  const src = `import { record } from ${JSON.stringify(path.join(ROOT, "tools/proofs.mjs"))};
    const [file, dir, id] = process.argv.slice(2);
    for (let i = 0; i < 5; i++) record(file, dir, { commit: "HEAD", case: id + "-" + i, version: "A", before: "failed", after: "ok" });`;
  const codes = await Promise.all(Array.from({ length: 8 }, (_, id) => new Promise(done =>
    spawn(process.execPath, ["--input-type=module", "-e", src, ROOT, r.file, r.dir, `w${id}`], { stdio: "inherit" }).on("close", done))));
  assert.deepEqual(codes, Array(8).fill(0));
  assert.equal(new Set(load(r.file).map(x => x.case)).size, 40);
  assert.deepEqual(fs.readdirSync(path.dirname(r.file)), ["proofs.tsv"]);
});

test("lock: abandoned by a dead process is removed, held by a live or unknown one is respected", t => {
  const r = repo(t), file = path.join(r.dir, "x.tsv"), lock = `${file}.lock`;
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  fs.writeFileSync(lock, `${dead} ${os.hostname()}\n`);
  assert.equal(locked(file, () => 7, 1000), 7);
  assert.ok(!fs.existsSync(lock));
  for (const owner of [`${process.pid} ${os.hostname()}\n`, `${dead} another-computer\n`, ""]) {
    fs.writeFileSync(lock, owner);
    assert.throws(() => locked(file, () => 7, 60), /too long.*delete it/);
    assert.equal(fs.readFileSync(lock, "utf8"), owner);
  }
  fs.rmSync(lock);
  assert.throws(() => locked(file, () => { throw new Error("inside"); }), /inside/);
  assert.ok(!fs.existsSync(lock));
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

const memcheck = (body, { pid = 7, lost = [0, 0, 0], errors = 0 } = {}) => ["Memcheck, a memory error detector", "", ...body, "", "HEAP SUMMARY:", "    in use at exit: 0 bytes in 0 blocks", "",
  "LEAK SUMMARY:", `   definitely lost: ${lost[0]} bytes in 1 blocks`, `   indirectly lost: ${lost[1]} bytes in 1 blocks`, `     possibly lost: ${lost[2]} bytes in 1 blocks`, "",
  `ERROR SUMMARY: ${errors} errors from ${errors} contexts (suppressed: 2 from 1)`].map(l => `==${pid}== ${l}\n`).join("");
const at = (...places) => places.map((p, i) => `   ${i ? "by" : "at"} 0x${i + 1}: fn (${p})`);

test("valgrind: clean, possibly lost, errors of each kind", () => {
  const clean = valgrind("game says hello\n" + memcheck([]));
  assert.deepEqual([clean.ok, clean.suppressed, clean.seenIn], [true, 2, []]);
  const maybe = valgrind(memcheck(["9 bytes in 1 blocks are possibly lost in loss record 1 of 1", ...at("in /usr/lib/libsound.so")], { lost: [0, 0, "1,009"], errors: 1 }));
  assert.deepEqual([maybe.ok, maybe.possiblyLost], [true, 1009]);
  const bad = valgrind(memcheck([
    "Invalid write of size 4", ...at("lamp.cpp:12", "room.cpp:3"), " Address 0x9 is 0 bytes after a block of size 8 alloc'd", ...at("vg_replace_malloc.c:1", "lamp.cpp:2"), "",
    "Conditional jump or move depends on uninitialised value(s)", ...at("lamp.cpp:12"), " Uninitialised value was created by a heap allocation", ...at("lamp.cpp:2"), "",
    "Syscall param write(buf) points to uninitialised byte(s)", ...at("in /usr/lib/libc.so", "save.cpp:5"), "",
    "Mismatched free() / delete / delete []", ...at("vg_replace_malloc.c:9", "save.cpp:8"), "",
    "30 (10 direct, 20 indirect) bytes in 1 blocks are definitely lost in loss record 1 of 1", ...at("vg_replace_malloc.c:1", "disk.cpp:4")], { lost: ["1,010", 20, 0], errors: 5 }));
  assert.deepEqual(bad, { ok: false, invalid: 1, uninitialised: 2, other: 1, definitelyLost: 1010, indirectlyLost: 20, possiblyLost: 0, suppressed: 2, signal: null,
    seenIn: ["lamp.cpp:12", "save.cpp:5", "save.cpp:8", "disk.cpp:4"] });
  assert.equal(valgrind(memcheck([], { lost: [0, 8, 0] })).ok, false);
  assert.equal(valgrind(memcheck([], { errors: 3 })).other, 3);
});

test("valgrind: a crash is not clean, an unfinished or missing report is an error", t => {
  assert.equal(valgrind(memcheck(["Process terminating with default action of signal 6 (SIGABRT)", ...at("lamp.cpp:1")])).signal, "6 (SIGABRT)");
  const killed = memcheck([]).split("==7== HEAP")[0];
  assert.throws(() => valgrind(killed), /no ERROR SUMMARY/);
  assert.throws(() => valgrind(memcheck([]) + memcheck([], { pid: 8 }).split("==8== HEAP")[0]), /process 8/);
  assert.throws(() => valgrind("==7== ERROR SUMMARY: 0 errors from 0 contexts (suppressed: 0 from 0)\n"), /leak-check/);
  assert.throws(() => valgrind(""), /empty/);
  assert.throws(() => leaks(memcheck([])), /measure valgrind/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const run = text => { fs.writeFileSync(path.join(dir, "v.log"), text); return spawnSync(process.execPath, [path.join(ROOT, "tools/cli.mjs"), "measure", "valgrind", path.join(dir, "v.log")]).status; };
  assert.deepEqual([memcheck([]), memcheck([], { lost: [1, 0, 0] }), killed].map(run), [0, 1, 2]);
});
