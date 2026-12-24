import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const out = await build({ entryPoints: ["src/apps/premiere/transcript.ts"], bundle: true, platform: "node", format: "esm", write: false });
const { toPremiereTranscript } = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

test("transcript: openai-whisper words become Premiere words", () => {
  const r = toPremiereTranscript({ language: "en", segments: [{ words: [{ word: " Um,", start: 1, end: 1.25 }, { word: " today", start: 1.5, end: 2 }] }, { words: [] }] });
  const j = JSON.parse(r.json);
  assert.equal(r.words, 2);
  assert.equal(j.language, "en-us");
  assert.equal(j.segments.length, 1);
  assert.deepEqual([j.segments[0].start, j.segments[0].duration], [1, 1]);
  assert.deepEqual(j.segments[0].words.map((w) => [w.text, w.start, w.duration, w.eos]), [["Um,", 1, 0.25, false], ["today", 1.5, 0.5, true]]);
});

test("transcript: whisper.cpp tokens are joined into words", () => {
  const t = (text, from, to) => ({ text, offsets: { from, to } });
  const r = toPremiereTranscript({ result: { language: "en" }, transcription: [{ tokens: [t("[_BEG_]", 0, 0), t(" edit", 100, 300), t("ing", 300, 500), t(".", 500, 520), t(" Uh", 900, 1100)] }] });
  assert.deepEqual(JSON.parse(r.json).segments[0].words.map((w) => [w.text, w.start, w.duration]), [["editing.", 0.1, 0.42], ["Uh", 0.9, 0.2]]);
});

test("transcript: refuses files without word times", () => {
  assert.throws(() => toPremiereTranscript({ segments: [{ start: 0, end: 2, text: "Hi" }] }), /no word times/);
  assert.throws(() => toPremiereTranscript({ foo: 1 }), /Not a transcript/);
});
