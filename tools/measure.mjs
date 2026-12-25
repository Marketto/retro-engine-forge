#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Measures of things that a screenshot or a state line cannot show; usable in a case with "#@ after sh ...".
//   forge measure audio <file> [--last <s>] [--min <rms>] [--max <rms>]   level of a 16 bit WAV, or of the raw file written
//                                  by SDL_AUDIODRIVER=disk ([--rate 44100] [--channels 2])
//   forge measure leaks <log>      memory never freed, from a run of an engine built with -fsanitize=leak (or address)
// Exit 1 = out of the limits, or leaks found.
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
  if (/LeakSanitizer has encountered a fatal error/.test(log)) throw new Error("LeakSanitizer could not check (it does not work under a debugger)");
  const found = [...log.matchAll(/SUMMARY: \w+: (\d+) byte\(s\) leaked in (\d+) allocation\(s\)/g)];
  const places = new Map();
  for (const [, fn, where] of log.matchAll(/^\s*#\d+ \S+ in (.+?) (\S+:\d+)/gm))
    if (!/sanitizer|\/lib\/|\bmalloc\b|operator new/.test(fn + where)) places.set(where, (places.get(where) || 0) + 1);
  return { ok: !found.length, bytes: found.reduce((a, m) => a + +m[1], 0), allocations: found.reduce((a, m) => a + +m[2], 0),
    seenIn: [...places].sort((a, b) => b[1] - a[1]).slice(0, 10).map(p => p[0]) };
}

function main([cmd, file, ...rest]) {
  if (!["audio", "leaks"].includes(cmd) || !file) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(2, 7).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
    return cmd && cmd !== "--help" ? 2 : 0;
  }
  const opt = {};
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i].slice(2), v = Number(rest[i + 1]);
    if (!["last", "min", "max", "rate", "channels"].includes(k) || rest[i + 1] === undefined || !Number.isFinite(v)) throw new Error(`bad option ${rest[i]}`);
    opt[k] = v;
  }
  const r = cmd === "audio" ? audioLevel(fs.readFileSync(file), opt) : leaks(fs.readFileSync(file, "utf8"));
  console.log(JSON.stringify(r));
  return r.ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 2; }
}
