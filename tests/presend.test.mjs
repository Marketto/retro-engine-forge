import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { presend } from "../tools/presend.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "../tools/cli.mjs");
const ME = "Ann Example <ann@example.com>";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const up = path.join(dir, "up"), fork = path.join(dir, "fork.git");
  execFileSync("git", ["init", "-q", "--bare", fork]);
  execFileSync("git", ["init", "-q", "-b", "master", up]);
  const g = (...a) => execFileSync("git", ["-C", up, "-c", "user.name=Ann Example", "-c", "user.email=ann@example.com", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (file, msg, ...opt) => {
    fs.mkdirSync(path.dirname(path.join(up, file)), { recursive: true });
    fs.appendFileSync(path.join(up, file), `${msg}\n`);
    g("add", "-A"); g("commit", "-q", "-m", msg, ...opt);
  };
  commit("readme", "start");
  g("remote", "add", "fork", fork);
  g("checkout", "-q", "-b", "toy-fixes-1");
  commit("engines/toy/a.cpp", "TOY: Fix lamp");
  const conf = { __dir: dir, UPSTREAM: "up", MAIN_BRANCH: "master", PUSH_REMOTE: "fork", AUTHOR: ME, SCOPE: "engines/toy/" };
  return { dir, up, fork, g, commit, conf, check: (more = {}, commits) => presend({ conf: { ...conf, ...more }, branch: "toy-fixes-1", commits }) };
}

test("first push, then only the new commits", t => {
  const s = setup(t);
  assert.deepEqual([s.check().problems, s.check().sent, s.check().commits.length], [[], null, 1]);
  s.g("push", "-q", "fork", "toy-fixes-1");
  assert.match(s.check().problems.join(), /no new commits/);
  s.commit("engines/toy/a.cpp", "TOY: Fix door");
  const r = s.check({}, 1);
  assert.deepEqual([r.problems, r.commits.map(c => c.title)], [[], ["TOY: Fix door"]]);
  assert.match(s.check({}, 2).problems.join(), /1 commits to send, 2 approved/);
  assert.equal(s.g("ls-remote", "fork", "refs/heads/toy-fixes-1").slice(0, 40), s.g("rev-parse", "HEAD~1"), "nothing was pushed");
});

test("rewritten branch, or commits on the remote that are not here", t => {
  const s = setup(t);
  s.g("push", "-q", "fork", "toy-fixes-1");
  s.g("commit", "-q", "--amend", "-m", "TOY: Keep the lamp lit");
  assert.match(s.check().problems.join(), /force push/);
  const other = path.join(s.dir, "other");
  execFileSync("git", ["clone", "-q", "-b", "toy-fixes-1", s.fork, other]);
  execFileSync("git", ["-C", other, "-c", "user.name=B", "-c", "user.email=b@example.com", "commit", "-q", "--allow-empty", "-m", "x"]);
  execFileSync("git", ["-C", other, "push", "-q"], { stdio: "ignore" });
  assert.match(s.check().problems.join(), /unknown here/);
});

test("author, committer and folders", t => {
  const s = setup(t);
  s.commit("engines/toy2/b.cpp", "TOY: Fix wall", "--author=Bob <bob@example.com>");
  assert.deepEqual(s.check().problems.map(p => p.slice(10)), [`author is "Bob <bob@example.com>", expected "${ME}"`, "engines/toy2/b.cpp is outside engines/toy"]);
  assert.equal(s.check({ ALLOWED_PATHS: "engines/toy engines/toy2/b.cpp" }).problems.length, 1);
  s.g("-c", "user.email=ann@work.example.com", "commit", "-q", "--amend", "--reset-author", "--no-edit");
  assert.equal(s.check({ ALLOWED_PATHS: "engines" }).problems.length, 2);
  s.g("-c", "user.email=ann@work.example.com", "commit", "-q", "--amend", "--no-edit", `--author=${ME}`);
  assert.match(s.check({ ALLOWED_PATHS: "engines" }).problems.join(), /^\w+: committer is/);
});

test("what cannot be checked is not approved", t => {
  const s = setup(t);
  assert.match(s.check({ AUTHOR: "", SCOPE: "" }).problems.join(), /AUTHOR missing.*ALLOWED_PATHS/);
  assert.throws(() => s.check({ PUSH_REMOTE: "" }), /ask the human/);
  assert.throws(() => s.check({ PUSH_REMOTE: "nowhere" }));
  const cli = (...a) => spawnSync(process.execPath, [CLI, "presend", ...a], { cwd: s.dir, encoding: "utf8", env: { ...process.env, FORGE_CONF: "" } });
  assert.equal(cli("toy-fixes-1").status, 2);
  fs.writeFileSync(path.join(s.dir, "forge.conf"), `UPSTREAM="up"\nPUSH_REMOTE="fork"\nAUTHOR="${ME}"\nSCOPE="engines/toy"\n`);
  const ok = cli("toy-fixes-1", "--commits", "1");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /first push; 1 commits.*\n.*TOY: Fix lamp\nNothing was pushed/);
  assert.equal(cli("toy-fixes-1", "--commits", "3").status, 1);
  assert.equal(cli("no-such-branch").status, 2);
});
