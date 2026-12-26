/**
 * Scores a benchmark run: word error rate per model and test set, the difference between
 * models with a confidence interval, speed and peak memory. Prints Markdown.
 *
 *   node bench/score.ts .bench/out
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2] ?? ".bench/out";
const read = (...p: string[]) => readFileSync(join(out, ...p), "utf8");

// --- text normalisation -------------------------------------------------------------------
// The references are upper-case words with numbers spelled out and no punctuation. The
// model writes "Mr. Smith paid $20". Both sides are reduced to the same plain form so that
// formatting is not counted as an error. This is simpler than the normaliser used for
// published Whisper figures, so absolute numbers here run slightly higher; both models
// are treated identically, so the comparison is fair.
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
function numberWords(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + numberWords(n % 100) : "");
  if (n < 1_000_000) return numberWords(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + numberWords(n % 1000) : "");
  return String(n);
}
const ABBREVIATIONS: Record<string, string> = { mr: "mister", mrs: "missus", dr: "doctor", st: "saint", vs: "versus", ok: "okay" };
// Spelling variants the two sides disagree on without either being wrong.
const VARIANTS: Record<string, string> = { "o": "oh", "alright": "all right", "grey": "gray", "towards": "toward", "anyone": "any one", "everyone": "every one", "someone": "some one", "forever": "for ever" };

export function normalise(text: string): string[] {
  let t = text.toLowerCase();
  t = t.replace(/\[[^\]]*\]|\([^)]*\)/g, " "); // sound annotations such as [music] are not words
  t = t.replace(/&/g, " and ").replace(/(\d),(\d)/g, "$1$2");
  t = t.replace(/\b(\d+)(st|nd|rd|th)\b/g, "$1").replace(/\d+/g, (d) => " " + numberWords(Number(d)) + " ");
  t = t.replace(/[’']/g, "").replace(/[^a-z ]+/g, " ");
  const words = t.split(/\s+/).filter(Boolean).map((w) => ABBREVIATIONS[w] ?? w).map((w) => VARIANTS[w] ?? w);
  return words.join(" ").split(" ").filter(Boolean);
}

/** Word-level edit distance: the fewest substitutions, deletions and insertions turning ref into hyp. */
export function errors(ref: string[], hyp: string[]): number {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const row = [i];
    for (let j = 1; j <= hyp.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[hyp.length]!;
}

// --- load the run --------------------------------------------------------------------------
const meta = JSON.parse(read("meta.json"));
const durations = new Map(read("durations.tsv").trim().split("\n").map((l) => l.split("\t") as [string, string]).map(([id, s]) => [id, Number(s)]));
const runs = read("runs.tsv").trim().split("\n").map((l) => l.split("\t")).map(([model, seconds, peakKb]) => ({ model: model!, seconds: Number(seconds), peakMb: Number(peakKb) / 1024 }));
const ids = [...durations.keys()].sort();
const audioSeconds = [...durations.values()].reduce((a, b) => a + b, 0);

type Row = { id: string; set: string; words: number; err: Record<string, number> };
const rows: Row[] = ids.map((id) => {
  const ref = normalise(read("ref", id + ".txt"));
  const err: Record<string, number> = {};
  for (const { model } of runs) err[model] = errors(ref, normalise(read("hyp", model, id + ".txt")));
  return { id, set: id.split("_")[0]!, words: ref.length, err };
});

const wer = (sample: Row[], model: string) => (100 * sample.reduce((a, r) => a + r.err[model]!, 0)) / sample.reduce((a, r) => a + r.words, 0);

// Bootstrap: resample chapters with replacement many times; the spread of the statistic
// over the resamples estimates how far it could be from the truth with this much data.
// A fixed seed makes the report reproducible.
let seed = 20261226;
const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
function interval(sample: Row[], stat: (s: Row[]) => number): [number, number] {
  const values: number[] = [];
  for (let i = 0; i < 5000; i++) values.push(stat(sample.map(() => sample[Math.floor(random() * sample.length)]!)));
  values.sort((a, b) => a - b);
  return [values[Math.floor(0.025 * values.length)]!, values[Math.floor(0.975 * values.length)]!];
}

// --- report --------------------------------------------------------------------------------
const f = (n: number, d = 1) => n.toFixed(d);
const models = runs.map((r) => r.model);
const sets = [...new Set(rows.map((r) => r.set))];
const lines: string[] = [];
lines.push(`Machine: ${meta.cpu} (${meta.arch}), ${meta.cpus_visible} CPUs visible to the container, ${meta.threads} threads. ${meta.whisper_cpp}.`);
lines.push(`Audio: ${ids.length} chapters, ${f(audioSeconds / 60)} minutes, ${rows.reduce((a, r) => a + r.words, 0)} reference words (every ${meta.step}th chapter of each set).`, "");
lines.push("| Model | " + sets.map((s) => `Word error rate, ${s}`).join(" | ") + " | Both sets | Speed | Peak memory |", "|---|" + sets.map(() => "---|").join("") + "---|---|---|");
for (const run of runs) {
  const cells = [...sets.map((s) => rows.filter((r) => r.set === s)), rows].map((sample) => {
    const [lo, hi] = interval(sample, (s) => wer(s, run.model));
    return `${f(wer(sample, run.model))}% (${f(lo)}–${f(hi)})`;
  });
  lines.push(`| ${run.model} | ${cells.join(" | ")} | ${f(audioSeconds / run.seconds)}× real time | ${f(run.peakMb, 0)} MB |`);
}
if (models.length === 2) {
  const [a, b] = models as [string, string];
  lines.push("", `Difference in word error rate, ${b} minus ${a} (paired over the same chapters, 95% interval):`, "");
  for (const [name, sample] of [...sets.map((s) => [s, rows.filter((r) => r.set === s)] as const), ["both sets", rows] as const]) {
    const [lo, hi] = interval(sample, (s) => wer(s, b) - wer(s, a));
    lines.push(`- ${name}: ${f(wer(sample, b) - wer(sample, a))} points (${f(lo)} to ${f(hi)})`);
  }
}
lines.push("", "Output for clips with no speech (should be empty):", "", "| Model | " + readdirSync(join(out, "stress", models[0]!)).sort().map((n) => n.replace(".txt", "")).join(" | ") + " |", "|---|" + readdirSync(join(out, "stress", models[0]!)).map(() => "---|").join(""));
for (const m of models) lines.push(`| ${m} | ` + readdirSync(join(out, "stress", m)).sort().map((n) => { const t = read("stress", m, n).trim(); return t ? "`" + t.slice(0, 40) + "`" : "empty"; }).join(" | ") + " |");

console.log(lines.join("\n"));
writeFileSync(join(out, "results.json"), JSON.stringify({ meta, audioSeconds, runs, rows }, null, 1));
