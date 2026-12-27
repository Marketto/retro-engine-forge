#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Measures of things that a screenshot or a state line cannot show; usable in a case with "#@ after sh ...".
//   forge measure audio <file> [--last <s>] [--min <rms>] [--max <rms>]   level of a 16 bit WAV, or of the raw file written
//                                  by SDL_AUDIODRIVER=disk ([--rate 44100] [--channels 2])
//   forge measure leaks <log>      memory never freed, from a run of an engine built with -fsanitize=leak (or address)
//   forge measure valgrind <log>   errors and memory lost, from a run under valgrind memcheck (docs/TESTING.md, "Memory")
// Exit 1 = out of the limits, or errors or leaks found; 2 = nothing could be measured (e.g. a log without its summary).
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export function samples(buf, { rate = 44100, channels = 2 } = {}) {
  let data = buf;
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WAVE") {
    data = null;
    for (let p = 12; p + 8 <= buf.length;) {
      const id = buf.toString("latin1", p, p + 4), size = buf.readUInt32LE(p + 4), at = p + 8;
      if (id === "fmt ") {
        if (![1, 0xfffe].includes(buf.readUInt16LE(at)) || buf.readUInt16LE(at + 14) !== 16) throw new Error("expected a 16 bit PCM WAV");
        channels = buf.readUInt16LE(at + 2); rate = buf.readUInt32LE(at + 4);
      } else if (id === "data") { data = buf.subarray(at, Math.min(at + size, buf.length)); break; }
      p = at + size + (size & 1);
    }
    if (!data) throw new Error("WAV without data");
  }
  const frames = Math.floor(data.length / 2 / channels), out = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += data.readInt16LE((i * channels + c) * 2);
    out[i] = sum / channels;
  }
  return { rate, data: out };
}

export function audioLevel(buf, { last, min, max, ...format } = {}) {
  const s = samples(buf, format);
  const d = last ? s.data.subarray(Math.max(0, s.data.length - Math.round(last * s.rate))) : s.data;
  if (!d.length) throw new Error("empty recording");
  const rms = Math.sqrt(d.reduce((a, x) => a + x * x, 0) / d.length);
  return { rms: Math.round(rms * 10) / 10, seconds: Math.round(d.length / s.rate * 100) / 100, ok: (min === undefined || rms >= min) && (max === undefined || rms <= max) };
}

// A killed process prints no report: "no summary" is not the same as "no leaks", so the caller must see a normal exit.
export function leaks(log) {
  if (/^==\d+== Memcheck/m.test(log)) throw new Error("this is a valgrind log: use \"measure valgrind\"");
  if (/LeakSanitizer has encountered a fatal error/.test(log)) throw new Error("LeakSanitizer could not check (it does not work under a debugger)");
  const found = [...log.matchAll(/SUMMARY: \w+: (\d+) byte\(s\) leaked in (\d+) allocation\(s\)/g)];
  const places = new Map();
  for (const [, fn, where] of log.matchAll(/^\s*#\d+ \S+ in (.+?) (\S+:\d+)/gm))
    if (!/sanitizer|\/lib\/|\bmalloc\b|operator new/.test(fn + where)) places.set(where, (places.get(where) || 0) + 1);
  return { ok: !found.length, bytes: found.reduce((a, m) => a + +m[1], 0), allocations: found.reduce((a, m) => a + +m[2], 0),
    seenIn: [...places].sort((a, b) => b[1] - a[1]).slice(0, 10).map(p => p[0]) };
}

// Counts distinct errors (one per place in the code). Each process in the log must have its final summaries: a killed run
// has none, and that is not "clean". "Possibly lost" is reported but does not fail.
export function valgrind(log) {
  const runs = new Map();
  for (const l of log.split(/\r?\n/)) {
    const m = l.match(/^==(?:[\d:.]+ )?(\d+)== ?(.*)$/);
    if (m) runs.set(m[1], [...(runs.get(m[1]) || []), m[2]]);
  }
  if (!runs.size) throw new Error("not a valgrind log, or an empty one");
  const r = { ok: true, invalid: 0, uninitialised: 0, other: 0, definitelyLost: 0, indirectlyLost: 0, possiblyLost: 0, suppressed: 0, signal: null };
  const places = new Map();
  for (const [pid, lines] of runs) {
    const end = lines.findIndex(l => l.startsWith("ERROR SUMMARY:"));
    if (end < 0) throw new Error(`process ${pid}: no ERROR SUMMARY, the run was killed or is not finished`);
    // what follows the summary repeats the same errors (-s, -v)
    const body = lines.slice(0, end), text = body.join("\n");
    if (!/^LEAK SUMMARY:|no leaks are possible/m.test(text)) throw new Error(`process ${pid}: no leak summary, run with --leak-check=full`);
    const lost = kind => Number((text.match(new RegExp(`^ *${kind} lost: ([\\d,]+) bytes`, "m"))?.[1] || "0").replaceAll(",", ""));
    r.definitelyLost += lost("definitely"); r.indirectlyLost += lost("indirectly"); r.possiblyLost += lost("possibly");
    r.suppressed += Number(lines[end].match(/suppressed: (\d+)/)?.[1] || 0);
    r.signal ??= text.match(/^Process terminating with .*signal (.+)$/m)?.[1] ?? null;
    const found = () => r.invalid + r.uninitialised + r.other + r.definitelyLost + r.possiblyLost, before = found();
    // an error is a line at the margin followed by its stack; the details of the same error are indented
    body.forEach((head, i) => {
      if (!/^\S/.test(head) || !/^ +at 0x/.test(body[i + 1] || "") || /^Process terminating|are (possibly lost|still reachable)/.test(head)) return;
      if (/^Invalid|^Jump to the invalid|unaddressable/.test(head)) r.invalid++;
      else if (/uninitialised/.test(head)) r.uninitialised++;
      else if (!/are (definitely|indirectly) lost/.test(head)) r.other++;
      for (let j = i + 1; /^ +(at|by) 0x/.test(body[j] || ""); j++) {
        const where = body[j].match(/\(([^()\s]+:\d+)\)$/)?.[1];
        if (where && !where.startsWith("vg_replace_")) { places.set(where, (places.get(where) || 0) + 1); break; }
      }
    });
    // errors counted by valgrind but not recognised here
    if (found() === before && !lost("definitely") && !lost("possibly")) r.other += Number(lines[end].match(/from (\d+) contexts/)?.[1] || 0);
  }
  r.ok = !(r.invalid || r.uninitialised || r.other || r.definitelyLost || r.indirectlyLost || r.signal);
  return { ...r, seenIn: [...places].sort((a, b) => b[1] - a[1]).slice(0, 10).map(p => p[0]) };
}

function main([cmd, file, ...rest]) {
  if (!["audio", "leaks", "valgrind"].includes(cmd) || !file) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(2, 8).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
    return cmd && cmd !== "--help" ? 2 : 0;
  }
  const opt = {};
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i].slice(2), v = Number(rest[i + 1]);
    if (!["last", "min", "max", "rate", "channels"].includes(k) || rest[i + 1] === undefined || !Number.isFinite(v)) throw new Error(`bad option ${rest[i]}`);
    opt[k] = v;
  }
  const r = cmd === "audio" ? audioLevel(fs.readFileSync(file), opt) : (cmd === "leaks" ? leaks : valgrind)(fs.readFileSync(file, "utf8"));
  console.log(JSON.stringify(r));
  return r.ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; }
}
