/**
 * The engine logs each edit as one English line ("Added track 0 \"Bass\"
 * (Acoustic Bass)"). Claude reads those; people read this: the same change,
 * short, in the app's language. A line it doesn't know is shown as logged.
 */

type Lang = "ja" | "en";

const span = (s: string, lang: Lang) => {
  // "bar 3" / "bars 1–8"
  const m = /^bars? (\d+)(?:–(\d+))?$/.exec(s);
  if (!m) return s;
  if (lang === "en") return s;
  return m[2] ? `${m[1]}–${m[2]} 小節` : `${m[1]} 小節目`;
};

const notes = (s: string, lang: Lang) => {
  const m = /^(\d+) notes?$/.exec(s);
  if (!m) return s;
  return lang === "ja" ? `${m[1]} 音` : s;
};

const RULES: [RegExp, (m: RegExpExecArray, lang: Lang) => string][] = [
  [/^Added track \d+ "(.+?)" \((.+)\)$/, (m, l) => (l === "ja" ? `トラック「${m[1]}」を追加（${m[2]}）` : `Added “${m[1]}” (${m[2]})`)],
  [/^Removed track \d+ "(.+?)"$/, (m, l) => (l === "ja" ? `トラック「${m[1]}」を削除` : `Removed “${m[1]}”`)],
  [/^Set track \d+ to "(.+?)" \((.+)\)$/, (m, l) => (l === "ja" ? `トラック「${m[1]}」を ${m[2]} に` : `Set “${m[1]}” to ${m[2]}`)],
  [
    /^Rewrote (bars? [\d–]+) of track \d+ "(.+?)" \((.+?) → (.+?)\)/,
    (m, l) =>
      l === "ja"
        ? `「${m[2]}」の${span(m[1], l)}を書き直し（${notes(m[3], l)} → ${notes(m[4], l)}）`
        : `Rewrote ${m[1]} of “${m[2]}” (${m[3]} → ${m[4]})`,
  ],
  [
    /^(Layered|Copied) (\d+ notes?) from (bars? [\d–]+) of track \d+ "(.+?)" to track \d+ "(.+?)"/,
    (m, l) =>
      l === "ja"
        ? `「${m[4]}」の${span(m[3], l)}を「${m[5]}」に${m[1] === "Layered" ? "重ねた" : "コピー"}（${notes(m[2], l)}）`
        : `${m[1]} ${m[3]} of “${m[4]}” to “${m[5]}” (${m[2]})`,
  ],
  [
    /^Shaped (bars? [\d–]+) of track \d+ "(.+?)" from (.+?) to (.+?) \(/,
    (m, l) =>
      l === "ja" ? `「${m[2]}」の${span(m[1], l)}の強弱を ${m[3]} → ${m[4]} に` : `Shaped ${m[1]} of “${m[2]}” from ${m[3]} to ${m[4]}`,
  ],
  [
    /^Set (bars? [\d–]+) of track \d+ "(.+?)" to (.+?) \(/,
    (m, l) => (l === "ja" ? `「${m[2]}」の${span(m[1], l)}の強弱を ${m[3]} に` : `Set ${m[1]} of “${m[2]}” to ${m[3]}`),
  ],
  [
    /^Set the tempo to (\d+) BPM(?: from bar (\d+))?$/,
    (m, l) => (l === "ja" ? `テンポを ${m[1]} BPM に${m[2] ? `（${m[2]} 小節目から）` : ""}` : m[0]),
  ],
  [
    /^(Slowed|Sped up) the tempo over (bars? [\d–]+) from (\d+) to (\d+) BPM/,
    (m, l) => (l === "ja" ? `${span(m[2], l)}でテンポを ${m[3]} → ${m[4]} BPM に` : m[0]),
  ],
  [
    /^Set the time signature to (\d+\/\d+)(?: from bar (\d+))?$/,
    (m, l) => (l === "ja" ? `拍子を ${m[1]} に${m[2] ? `（${m[2]} 小節目から）` : ""}` : m[0]),
  ],
  [/^Set the key to (.+)$/, (m, l) => (l === "ja" ? `調を ${m[1]} に` : m[0])],
  [
    /^Inserted (\d+) empty bars? before bar (\d+)$/,
    (m, l) => (l === "ja" ? `${m[2]} 小節目の前に空の小節を ${m[1]} つ挿入` : m[0]),
  ],
  [/^Deleted (bars? [\d–]+)$/, (m, l) => (l === "ja" ? `${span(m[1], l)}を削除` : m[0])],
  [
    /^Made bar 1 a pickup of ([\d.]+) beats?/,
    (m, l) => (l === "ja" ? `1 小節目を ${m[1]} 拍の弱起に` : m[0]),
  ],
];

export function describeChange(change: string, lang: Lang): string {
  const line = change.split("\n")[0].trim();
  for (const [re, fmt] of RULES) {
    const m = re.exec(line);
    if (m) return fmt(m, lang);
  }
  return line;
}
