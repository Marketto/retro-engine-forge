// A real run of tools/test-commits.sh on a toy engine: a shell script "built" from a temporary git repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { load } from "../tools/proofs.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../tools/test-commits.sh");

// the engine: counts how many games run together, then plays the driver's script
const ENGINE = (lamp, door) => `#!/bin/bash
mkdir "$GAMEDIR/running.$$"; ls -d "$GAMEDIR"/running.* | wc -l >> "$GAMEDIR/together"
while read -r cmd arg; do case $cmd in
wait) sleep "$arg" ;;
lamp) say "lamp ${lamp}" ;;
door) say "door ${door}" ;;
save) say "save $(cat save.dat)" ;;
esac; done < "$TOY_AUTOTEST"
rmdir "$GAMEDIR/running.$$"
`.replace('while', '[ -f "$DRIVER" ] && . "$DRIVER"\nwhile');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const up = path.join(dir, "up"), work = path.join(dir, "work");
  execFileSync("git", ["init", "-q", "-b", "master", up]);
  const g = (...a) => execFileSync("git", ["-C", up, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const commit = (file, text, msg) => { fs.writeFileSync(path.join(up, file), text); g("add", "-A"); g("commit", "-q", "-m", msg); };
  commit("engine.sh", ENGINE("off", "stuck"), "start");
  g("checkout", "-q", "-b", "test-driver");
  commit("driver.sh", 'say() { echo "AutoTest: $*"; }\n', "driver");
  g("checkout", "-q", "-b", "toy-fixes-1", "master");
  commit("engine.sh", ENGINE("on", "stuck"), "TOY: Fix lamp");
  commit("engine.sh", ENGINE("on", "open"), "TOY: Fix door");
  fs.mkdirSync(path.join(work, "cases"), { recursive: true });
  fs.mkdirSync(path.join(work, "game"));
  fs.writeFileSync(path.join(work, "forge.conf"), `UPSTREAM="../up"
GAME_TITLE="Fog Lighthouse"
BUILD='cat "$SRC/engine.sh" > game; cat "$SRC/driver.sh" > driver.sh; chmod +x game'
CONFIGURE=""
BINARY="game"
GAME="game"
TEST_BRANCH="test-driver"
RUN='env GAMEDIR="$GAME" DRIVER="$WORK/build-test/driver.sh" "$BIN"'
DRIVER_ENV="TOY_AUTOTEST"
WORK="../build"
`);
  const cases = {
    lamp: "#@ subject lamp\n#@ before grep lamp off\n#@ after grep lamp on\nwait 0.3\nlamp\n",
    lamp2: "#@ subject lamp\n#@ before grep lamp off\n#@ after grep lamp blue\nlamp\n",
    lamp3: "#@ subject lamp\n#@ prepare printf 'one ' > save.dat\n#@ prepare test -d \"$GAME\" && test -x \"$BIN\" && echo two >> \"$CASE_DIR/save.dat\"\n#@ check grep save one two\n#@ before grep lamp off\n#@ after grep lamp on\nsave\nlamp\n",
    door: "#@ subject door\n#@ prepare false\n#@ before nogrep open\n#@ after nogrep stuck\ndoor\n",
    "r-door": "#@ regression\n#@ check grep door\nwait 0.2\ndoor\n",
    "r-wait": "#@ regression\n#@ check exit 0\nwait 0.1\n",
    "r-wrong": "#@ regression\n#@ check exit 5\n",
  };
  for (const [n, text] of Object.entries(cases)) fs.writeFileSync(path.join(work, "cases", `${n}.txt`), text);
  return (jobs, ...args) => {
    const res = { proofs: path.join(work, "proofs.tsv"), out: path.join(work, ".forge/tests") };
    for (const f of [res.proofs, res.out, path.join(work, "game/together")]) fs.rmSync(f, { recursive: true, force: true });
    const env = { ...process.env, FORGE_CONF: "" };
    delete env.TEST_JOBS;
    if (jobs) env.TEST_JOBS = jobs;
    const p = spawnSync("bash", [SCRIPT, ...args], { cwd: work, encoding: "utf8", env });
    const read = f => fs.readFileSync(f, "utf8");
    if (!fs.existsSync(res.proofs)) return p;
    return { status: p.status, stdout: p.stdout, stderr: p.stderr.replace(/^  build .*\n/gm, ""), summary: read(path.join(res.out, "summary.txt")).replace(/^# \S+ \S+/, "#"),
      results: fs.readdirSync(res.out).filter(d => d !== "summary.txt").sort().map(d => read(path.join(res.out, d, "result.txt"))), leftovers: fs.readdirSync(res.out).flatMap(d => fs.statSync(path.join(res.out, d)).isDirectory() ? fs.readdirSync(path.join(res.out, d)) : []).filter(f => f.startsWith(".")),
      rows: load(res.proofs).map(({ date, ...r }) => r), together: Math.max(...read(path.join(work, "game/together")).trim().split("\n").map(Number)) };
  };
}

test("one at a time and in parallel give the same output, results and register", t => {
  const run = setup(t);
  const { together: one, ...serial } = run(null, "toy-fixes-1");
  const { together: three, ...parallel } = run("3", "toy-fixes-1");
  assert.equal(serial.status, 0, serial.stderr);
  assert.deepEqual(parallel, serial);
  assert.equal(one, 1);
  assert.ok(three > 1 && three <= 3, `${three} games together`);
  assert.deepEqual(serial.leftovers, []);
  const lines = serial.results.flatMap(r => r.trim().split("\n"));
  for (const l of ["fix lamp OK OK OK", "fix lamp2 OK FAILED FAILED", "fix lamp3 OK OK OK", "fix door FAILED FAILED FAILED",
    "regression r-door OK OK OK", "regression r-door OK OK CHANGED", "regression r-wait OK OK OK", "regression r-wrong FAILED FAILED BROKEN-CASE"]) assert.ok(lines.includes(l), `${l} not in\n${lines.join("\n")}`);
  assert.match(serial.stdout, /before: prepare failed, not played/);
  assert.match(serial.stdout, /after: missing \/lamp blue\/\n\w+ +Fix lamp +lamp2/);
  // not played = no proof; nor is a difference that nobody explained
  assert.ok(!serial.rows.some(r => r.case === "door"));
  assert.equal(serial.rows.filter(r => r.case === "r-door").length, 1);
});

test("a case named twice, a missing case, a wrong TEST_JOBS", t => {
  const run = setup(t);
  const r = run("4", "toy-fixes-1~1", "lamp", "nowhere", "lamp");
  assert.equal(r.results[0].match(/^fix lamp OK OK OK$/gm).length, 2);
  assert.match(r.stdout, /case nowhere missing/);
  assert.equal(run("many", "toy-fixes-1").status, 1);
});
