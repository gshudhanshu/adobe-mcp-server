// Turns a Whisper transcript (openai-whisper, faster-whisper / WhisperX, whisper.cpp) into the
// JSON Premiere imports, so clips can be edited by their words without Adobe's language packs.
type Word = { text: string; start: number; end: number };
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const SPEAKER = "00000000-0000-4000-8000-000000000001";
const num = (v: unknown) => (v === undefined || v === null || v === "" ? NaN : Number(v));

/** Words per segment, in seconds, from any of the formats above. */
export function readSegments(data: Any): Word[][] {
  // whisper.cpp --output-json-full: tokens with millisecond offsets; a leading space starts a word.
  if (Array.isArray(data.transcription)) {
    return data.transcription.map((s: Any) => {
      const words: Word[] = [];
      for (const t of s.tokens ?? []) {
        const text = String(t.text ?? "");
        if (/^\[_.*\]$/.test(text.trim()) || !text.trim()) continue;
        const start = num(t.offsets?.from) / 1000, end = num(t.offsets?.to) / 1000;
        const last = words[words.length - 1];
        if (last && !/^\s/.test(text)) { last.text += text; last.end = end; } else words.push({ text: text.trim(), start, end });
      }
      return words;
    });
  }
  if (Array.isArray(data.segments)) {
    return data.segments.map((s: Any) => (s.words ?? []).map((w: Any) => {
      const start = num(w.start);
      return { text: String(w.word ?? w.text ?? "").trim(), start, end: w.end !== undefined ? num(w.end) : start + num(w.duration) };
    }));
  }
  throw new Error("Not a transcript this tool knows: expected Whisper JSON with word times, or Premiere's transcript JSON.");
}

export function toPremiereTranscript(data: Any, language?: string): { json: string; words: number } {
  const segments = readSegments(data)
    .map((ws) => ws.filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start))
    .filter((ws) => ws.length);
  const words = segments.reduce((n, s) => n + s.length, 0);
  if (!words) throw new Error("The file has no word times. Make it with word timestamps (openai-whisper: --word_timestamps True; whisper.cpp: --output-json-full).");
  const said = String(language ?? data.language ?? data.result?.language ?? "en-us").toLowerCase();
  const lang = said === "en" ? "en-us" : said;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return {
    words,
    json: JSON.stringify({
      language: lang,
      segments: segments.map((ws) => ({
        start: r(ws[0].start), duration: r(ws[ws.length - 1].end - ws[0].start), language: lang, speaker: SPEAKER,
        words: ws.map((w, i) => ({ text: w.text, start: r(w.start), duration: r(w.end - w.start), confidence: 1, eos: i === ws.length - 1, tags: [], type: "word" })),
      })),
      speakers: [{ id: SPEAKER, name: "Speaker 1" }],
    }),
  };
}
