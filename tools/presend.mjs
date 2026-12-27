#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// What would a push of this branch send? (R41) Reads only: it never pushes and never changes the checkout.
//   forge presend <branch> [--commits <n>] [--json]      n = number of commits the human approved
// Compared with the branch of the same name on PUSH_REMOTE as it is now: only forward (no force push), author and
// committer (AUTHOR), files inside ALLOWED_PATHS (or SCOPE), number of commits. Rules and tests: "forge ready".
// Exit 0 = nothing against it (the human still decides), 1 = problems, 2 = could not check.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readConf } from "./check-commits.mjs";

export function presend({ conf, branch, commits: expected }) {
  if (!conf.UPSTREAM) throw new Error("UPSTREAM missing in forge.conf");
  const repo = path.isAbsolute(conf.UPSTREAM) ? conf.UPSTREAM : path.join(conf.__dir || process.cwd(), conf.UPSTREAM);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const known = sha => spawnSync("git", ["-C", repo, "cat-file", "-e", `${sha}^{commit}`]).status === 0;
  const remote = conf.PUSH_REMOTE;
  if (!remote) throw new Error("PUSH_REMOTE missing in forge.conf: ask the human which remote receives the branch");
  if (remote.startsWith("-")) throw new Error(`invalid remote: ${remote}`);
  const tip = git("rev-parse", "--verify", `refs/heads/${branch}^{commit}`);
  const main = git("rev-parse", "--verify", `refs/heads/${conf.MAIN_BRANCH || "master"}^{commit}`);

  // asked to the remote itself: the local copy of its branch may be old
  const sent = git("ls-remote", remote, `refs/heads/${branch}`).split(/\s/)[0] || null;
  const problems = [];
  const res = { branch, remote, tip, sent, commits: [], problems };
  if (sent && !known(sent)) { problems.push(`${remote}/${branch} is at ${sent.slice(0, 8)}, unknown here: fetch it and look at what was added`); return res; }
  if (sent && spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", sent, tip]).status !== 0)
    problems.push(`${branch} does not contain ${remote}/${branch} (${sent.slice(0, 8)}): only a force push could send it (R22)`);

  if (!conf.AUTHOR) problems.push("AUTHOR missing in forge.conf: ask the human for the name and email to use");
  const allowed = (conf.ALLOWED_PATHS || conf.SCOPE || "").split(/\s+/).filter(Boolean).map(p => p.replace(/\/+$/, ""));
  if (!allowed.length) problems.push("ALLOWED_PATHS and SCOPE missing in forge.conf: the files were not checked");
  for (const sha of git("rev-list", "--reverse", tip, `^${main}`, ...(sent ? [`^${sent}`] : [])).split("\n").filter(Boolean)) {
    const [title, author, committer] = git("log", "-1", "--no-mailmap", "--format=%s%x00%an <%ae>%x00%cn <%ce>", sha).split("\0");
    const id = sha.slice(0, 8);
    res.commits.push({ sha: id, title });
    if (conf.AUTHOR) for (const [role, who] of [["author", author], ["committer", committer]])
      if (who !== conf.AUTHOR) problems.push(`${id}: ${role} is "${who}", expected "${conf.AUTHOR}"`);
    const files = [...new Set(git("diff-tree", "-r", "-m", "--root", "--no-commit-id", "--name-only", "--no-renames", "-z", sha).split("\0").filter(Boolean))];
    if (allowed.length) for (const f of files)
      if (!allowed.some(p => f === p || f.startsWith(`${p}/`))) problems.push(`${id}: ${f} is outside ${allowed.join(", ")}`);
  }
  if (!res.commits.length) problems.push("no new commits to send");
  if (expected !== undefined && expected !== res.commits.length) problems.push(`${res.commits.length} commits to send, ${expected} approved`);
  return res;
}

function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") opt.json = true;
    else if (argv[i] === "--commits" && /^\d+$/.test(argv[i + 1] || "")) opt.commits = Number(argv[++i]);
    else if (!argv[i].startsWith("-") && !opt.branch) opt.branch = argv[i];
    else if (["-h", "--help"].includes(argv[i])) opt.help = true;
    else throw new Error(`bad option ${argv[i]}`);
  }
  if (opt.help || !opt.branch) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(2, 7).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
    return opt.help ? 0 : 2;
  }
  const conf = readConf(process.env.FORGE_CONF || path.join(process.cwd(), "forge.conf"));
  if (!conf.__dir) throw new Error("forge.conf not found: run \"forge init\"");
  const r = presend({ conf, ...opt });
  if (opt.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`${r.branch} -> ${r.remote}: ${r.sent ? `now at ${r.sent.slice(0, 8)}` : "not there yet, first push"}; ${r.commits.length} commits to send, tip ${r.tip.slice(0, 8)}`);
    for (const c of r.commits) console.log(`  ${c.sha} ${c.title}`);
    for (const p of r.problems) console.log(`PROBLEM ${p}`);
    console.log("Nothing was pushed. The human's approval is for this push only: this tip, these commits (R41).");
  }
  return r.problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error((e.stderr || e.message).toString().trim()); process.exitCode = 2; }
}
