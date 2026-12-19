import { useEffect, useMemo, useRef, useState } from "react";
import { engrave, engraveSupported, type Engraved, type Paper } from "@/lib/engrave";
import { useI18n } from "@/lib/i18n";
import {
  bounceAudio,
  bounceCancel,
  bounceProgress,
  exportMidi,
  fileStem,
  scoreMusicXml,
  scoreTracks,
  writePdf,
  writeTextFile,
  type ScoreTrack,
} from "@/lib/scoreApi";

/** Sheet music, the sound itself, or the notes for another app. */
type Kind = "score" | "audio" | "midi";
type ScoreFormat = "pdf" | "musicxml";
type AudioFormat = "wav" | "mp3";
/** One mixed file, or one per instrument (stems). */
type AudioFiles = "mixed" | "stems";
type Contents = "score" | "parts";
type PartFiles = "separate" | "combined";

export interface ExportTarget {
  id: number;
  title: string;
  /** Export Claude's staged version (what is being previewed). */
  staged: boolean;
  /** The song the player has open: only that one can be rendered to audio. */
  loaded: boolean;
}

const PREFS_KEY = "otomo.export";
const PREVIEW_BARS = 24;

interface Prefs {
  kind: Kind;
  scoreFormat: ScoreFormat;
  audioFormat: AudioFormat;
  audioFiles: AudioFiles;
  partFiles: PartFiles;
  paper: Paper;
}

function loadPrefs(): Prefs {
  // Letter where it is the norm; A4 everywhere else.
  const letter = /^en-(US|CA)|^es-(MX|US)/.test(navigator.language);
  const fallback: Prefs = {
    kind: "score",
    scoreFormat: "pdf",
    audioFormat: "wav",
    audioFiles: "mixed",
    partFiles: "separate",
    paper: letter ? "letter" : "a4",
  };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs> & { format?: ScoreFormat };
    // Before audio and MIDI, the score format was saved as `format`.
    if (saved.format && !saved.scoreFormat) saved.scoreFormat = saved.format;
    delete saved.format;
    return { ...fallback, ...saved };
  } catch {
    return fallback;
  }
}

function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* only the convenience is lost */
  }
}

/**
 * A song out of the app: sheet music (the full score or one part per
 * instrument, as PDF or MusicXML), the sound (WAV or MP3, rendered as the
 * player plays it), or a MIDI file. The score preview is the same engraving
 * the PDF is made from, so what is shown is what is saved.
 */
export default function ExportDialog({ target, onClose }: { target: ExportTarget; onClose: () => void }) {
  const { t } = useI18n();
  const canEngrave = useMemo(engraveSupported, []);
  const [prefs, setPrefs] = useState<Prefs>(() => {
    const p = loadPrefs();
    return canEngrave ? p : { ...p, scoreFormat: "musicxml" };
  });
  const kind = prefs.kind;
  const audioBlocked = kind === "audio" && !target.loaded;
  const [contents, setContents] = useState<Contents>("score");
  // Scores are usually read at concert pitch, parts never are.
  const [transposedScore, setTransposedScore] = useState(false);
  const [transposedParts, setTransposedParts] = useState(true);
  const [tracks, setTracks] = useState<ScoreTrack[] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [preview, setPreview] = useState<{ pages: string[]; label: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const busy = progress != null;
  const cancelRef = useRef(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  // The elapsed time ticks while an export runs.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [busy]);
  /** Moves the progress on, or stops here if Cancel was pressed. */
  const step = (n: number, total: number, stage: Stage, fraction?: number) => {
    if (cancelRef.current) throw CANCELLED;
    setProgress((p) => ({ n, total, stage, fraction, started: p?.started ?? Date.now() }));
  };
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string[] | null>(null);

  const transposed = contents === "parts" ? transposedParts : transposedScore;
  const update = (patch: Partial<Prefs>) =>
    setPrefs((p) => {
      const next = { ...p, ...patch };
      savePrefs(next);
      return next;
    });

  useEffect(() => {
    scoreTracks(target.id, target.staged)
      .then((list) => {
        setTracks(list);
        setSelected(new Set(list.map((tr) => tr.index)));
      })
      .catch((e) => setError(String(e)));
  }, [target.id, target.staged]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const chosen = useMemo(
    () => (tracks ?? []).filter((tr) => selected.has(tr.index)),
    [tracks, selected]
  );

  // The preview follows the options, a moment after they settle.
  const previewRun = useRef(0);
  useEffect(() => {
    if (!canEngrave || chosen.length === 0 || kind !== "score") {
      setPreview(null);
      return;
    }
    const run = ++previewRun.current;
    const timer = window.setTimeout(async () => {
      setPreviewBusy(true);
      try {
        const parts = contents === "parts";
        const shown = parts ? [chosen[0]] : chosen;
        const xml = await scoreMusicXml({
          id: target.id,
          staged: target.staged,
          tracks: shown.map((tr) => tr.index),
          transposed,
          multiRests: parts,
          // Enough for the first pages; a whole symphony would take seconds.
          maxBars: PREVIEW_BARS,
        });
        const engraved = await engrave(xml, { paper: prefs.paper, kind: parts ? "part" : "score" });
        if (run !== previewRun.current) return;
        setPreview({ pages: engraved.pages, label: parts ? t.exporter.previewPart(chosen[0].name) : "" });
        setError(null);
      } catch (e) {
        if (run === previewRun.current) setError(t.exporter.failed(String(e)));
      } finally {
        if (run === previewRun.current) setPreviewBusy(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, contents, transposed, prefs.paper, canEngrave, target.id, target.staged, kind]);

  const request = (trackList: ScoreTrack[], parts: boolean) =>
    scoreMusicXml({
      id: target.id,
      staged: target.staged,
      tracks: trackList.map((tr) => tr.index),
      transposed,
      multiRests: parts,
    });

  const stems = kind === "audio" && prefs.audioFiles === "stems";
  const run = () => (kind === "score" ? runScore() : stems ? runStems() : runSound());

  /** One file: the MIDI as it is, or the song rendered to audio. */
  const runSound = async () => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const ext = kind === "midi" ? "mid" : prefs.audioFormat;
    const path = await save({
      defaultPath: `${fileStem(target.title)}.${ext}`,
      filters: [{ name: ext === "mid" ? "MIDI" : ext.toUpperCase(), extensions: [ext] }],
    });
    if (!path) return;

    setError(null);
    setSaved(null);
    cancelRef.current = false;
    setConfirmCancel(false);
    const tracks = chosen.map((tr) => tr.index);
    try {
      if (kind === "midi") {
        step(1, 1, "write");
        await exportMidi({ id: target.id, staged: target.staged, tracks, path });
      } else {
        step(1, 1, "render", 0);
        // Rendering runs in one call; its progress is read alongside.
        const poll = window.setInterval(() => {
          if (cancelRef.current) void bounceCancel();
          void bounceProgress().then((f) => {
            if (cancelRef.current) return;
            setProgress((p) => p && { ...p, stage: f >= 1 ? "write" : "render", fraction: f });
          });
        }, 150);
        try {
          await bounceAudio({ path, format: prefs.audioFormat, tracks });
        } finally {
          window.clearInterval(poll);
        }
      }
      setSaved([path]);
    } catch (e) {
      if (e === CANCELLED || String(e).includes("cancelled")) setError(t.exporter.cancelled);
      else setError(t.exporter.failed(String(e)));
    } finally {
      setProgress(null);
      setConfirmCancel(false);
    }
  };

  /**
   * One audio file per checked instrument, each rendered alone. All are cut
   * to the length of the mix of the same tracks, so they line up from 0.
   */
  const runStems = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title: t.exporter.chooseStemFolder });
    const folder = typeof picked === "string" ? picked : null;
    if (!folder) return;

    setError(null);
    setSaved(null);
    cancelRef.current = false;
    setConfirmCancel(false);
    const title = fileStem(target.title);
    const format = prefs.audioFormat;
    const total = chosen.length;
    // A lone stem is its own mix: no need to measure first.
    const measure = total > 1;
    const passes = total + (measure ? 1 : 0);
    let pass = 0;
    const written: string[] = [];
    // Each render runs in one call; its progress is read alongside.
    const poll = window.setInterval(() => {
      if (cancelRef.current) void bounceCancel();
      void bounceProgress().then((f) => {
        if (cancelRef.current) return;
        const stage: Stage = measure && pass === 0 ? "measure" : f >= 1 ? "write" : "render";
        setProgress((p) => p && { ...p, stage, fraction: (pass + Math.min(f, 1)) / passes });
      });
    }, 150);
    try {
      let lengthFrames: number | undefined;
      if (measure) {
        step(0, total, "measure", 0);
        lengthFrames = await bounceAudio({ format, tracks: chosen.map((tr) => tr.index) });
        pass = 1;
      }
      const names = new Map<string, number>();
      for (const [n, tr] of chosen.entries()) {
        step(n + 1, total, "render", pass / passes);
        // Two tracks with one name ("Violin", "Violin") get numbered.
        const base = fileStem(`${title} - ${tr.name}`);
        const seen = names.get(base) ?? 0;
        names.set(base, seen + 1);
        const path = `${folder}/${seen ? `${base} ${seen + 1}` : base}.${format}`;
        await bounceAudio({ path, format, tracks: [tr.index], lengthFrames });
        written.push(path);
        pass += 1;
      }
      setSaved(written);
    } catch (e) {
      if (written.length) setSaved(written);
      if (e === CANCELLED || String(e).includes("cancelled")) setError(t.exporter.cancelled);
      else setError(t.exporter.failed(String(e)));
    } finally {
      window.clearInterval(poll);
      setProgress(null);
      setConfirmCancel(false);
    }
  };

  const runScore = async () => {
    const { save, open } = await import("@tauri-apps/plugin-dialog");
    const title = fileStem(target.title);
    const ext = prefs.scoreFormat === "pdf" ? "pdf" : "musicxml";
    const filters = [{ name: prefs.scoreFormat === "pdf" ? "PDF" : "MusicXML", extensions: [ext] }];
    const oneFile = contents === "score" || (prefs.scoreFormat === "pdf" && prefs.partFiles === "combined");

    let destination: string | null;
    if (oneFile) {
      const name = contents === "score" ? title : `${title} (${t.exporter.partsSuffix})`;
      destination = await save({ defaultPath: `${name}.${ext}`, filters });
    } else {
      const picked = await open({ directory: true, multiple: false, title: t.exporter.chooseFolder });
      destination = typeof picked === "string" ? picked : null;
    }
    if (!destination) return;

    setError(null);
    setSaved(null);
    cancelRef.current = false;
    setConfirmCancel(false);
    const written: string[] = [];
    try {
      if (contents === "score") {
        step(1, 1, "prepare");
        const xml = await request(chosen, false);
        if (prefs.scoreFormat === "pdf") {
          step(1, 1, "engrave");
          const pdf = await engrave(xml, { paper: prefs.paper, kind: "score" });
          step(1, 1, "write");
          await writePdf(destination, pdf);
        } else {
          step(1, 1, "write");
          await writeTextFile(destination, xml);
        }
        written.push(destination);
      } else if (oneFile) {
        // Every part, one after another, each from a fresh page.
        const pages: string[] = [];
        let size: Engraved | undefined;
        for (const [n, tr] of chosen.entries()) {
          step(n + 1, chosen.length, "prepare");
          const xml = await request([tr], true);
          step(n + 1, chosen.length, "engrave");
          const part = await engrave(xml, { paper: prefs.paper, kind: "part" });
          pages.push(...part.pages);
          size ??= part;
        }
        step(chosen.length, chosen.length, "write");
        if (size) await writePdf(destination, { ...size, pages });
        written.push(destination);
      } else {
        const names = new Map<string, number>();
        for (const [n, tr] of chosen.entries()) {
          step(n + 1, chosen.length, "prepare");
          // Two tracks with one name ("Violin", "Violin") get numbered.
          const base = fileStem(`${title} - ${tr.name}`);
          const seen = names.get(base) ?? 0;
          names.set(base, seen + 1);
          const path = `${destination}/${seen ? `${base} ${seen + 1}` : base}.${ext}`;
          const xml = await request([tr], true);
          if (prefs.scoreFormat === "pdf") {
            step(n + 1, chosen.length, "engrave");
            const pdf = await engrave(xml, { paper: prefs.paper, kind: "part" });
            step(n + 1, chosen.length, "write");
            await writePdf(path, pdf);
          } else {
            step(n + 1, chosen.length, "write");
            await writeTextFile(path, xml);
          }
          written.push(path);
        }
      }
      setSaved(written);
    } catch (e) {
      if (e === CANCELLED) {
        if (written.length) setSaved(written);
        setError(t.exporter.cancelled);
      } else {
        setError(t.exporter.failed(String(e)));
      }
    } finally {
      setProgress(null);
      setConfirmCancel(false);
    }
  };

  const reveal = async () => {
    if (!saved?.length) return;
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(saved[0]).catch(() => undefined);
  };

  const toggle = (index: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        className={`modal export-modal${kind === "score" ? "" : " is-compact"}`}
        role="dialog"
        aria-label={t.exporter.title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="export-options">
          <div className="modal-head">
            <h2>{t.exporter.title}</h2>
          </div>
          <p className="export-song">{target.title}</p>
          {target.staged && <p className="export-note">{t.exporter.staged}</p>}

          <div className="export-field">
            <div className="segmented export-kinds">
              {(["score", "audio", "midi"] as const).map((k) => (
                <button key={k} className={kind === k ? "on" : ""} disabled={busy} onClick={() => update({ kind: k })}>
                  {t.exporter.kinds[k]}
                </button>
              ))}
            </div>
          </div>

          {kind === "score" && (
            <div className="export-field">
              <span className="export-label">{t.exporter.format}</span>
              <div className="segmented">
                <button
                  className={prefs.scoreFormat === "pdf" ? "on" : ""}
                  disabled={!canEngrave}
                  onClick={() => update({ scoreFormat: "pdf" })}
                >
                  PDF
                </button>
                <button
                  className={prefs.scoreFormat === "musicxml" ? "on" : ""}
                  onClick={() => update({ scoreFormat: "musicxml" })}
                >
                  MusicXML
                </button>
              </div>
              {prefs.scoreFormat === "musicxml" && <p className="export-note">{t.exporter.musicxmlHint}</p>}
              {!canEngrave && <p className="export-note">{t.exporter.noEngraving}</p>}
            </div>
          )}

          {kind === "audio" && (
            <div className="export-field">
              <span className="export-label">{t.exporter.format}</span>
              <div className="segmented">
                {(["wav", "mp3"] as const).map((f) => (
                  <button
                    key={f}
                    className={prefs.audioFormat === f ? "on" : ""}
                    disabled={busy}
                    onClick={() => update({ audioFormat: f })}
                  >
                    {f.toUpperCase()}
                  </button>
                ))}
              </div>
              <p className="export-note">{t.exporter.audioHint[prefs.audioFormat]}</p>
              {audioBlocked && <p className="export-note is-warning">{t.exporter.audioNotOpen}</p>}
            </div>
          )}

          {kind === "audio" && (
            <div className="export-field">
              <span className="export-label">{t.exporter.files}</span>
              <div className="segmented">
                {(["mixed", "stems"] as const).map((f) => (
                  <button
                    key={f}
                    className={prefs.audioFiles === f ? "on" : ""}
                    disabled={busy}
                    onClick={() => update({ audioFiles: f })}
                  >
                    {t.exporter.audioFiles[f]}
                  </button>
                ))}
              </div>
              {stems && <p className="export-note">{t.exporter.stemsHint}</p>}
            </div>
          )}

          {kind === "midi" && <p className="export-note">{t.exporter.midiHint}</p>}

          {kind === "score" && (
            <div className="export-field">
              <span className="export-label">{t.exporter.contents}</span>
              <div className="segmented">
                <button className={contents === "score" ? "on" : ""} onClick={() => setContents("score")}>
                  {t.exporter.score}
                </button>
                <button className={contents === "parts" ? "on" : ""} onClick={() => setContents("parts")}>
                  {t.exporter.parts}
                </button>
              </div>
              {contents === "parts" && prefs.scoreFormat === "pdf" && (
                <div className="export-radios">
                  {(["separate", "combined"] as const).map((v) => (
                    <label key={v}>
                      <input
                        type="radio"
                        name="part-files"
                        checked={prefs.partFiles === v}
                        onChange={() => update({ partFiles: v })}
                      />
                      {v === "separate" ? t.exporter.separate : t.exporter.combined}
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="export-field export-tracks-field">
            <div className="export-label-row">
              <span className="export-label">{t.exporter.instruments}</span>
              <button className="link-btn" onClick={() => setSelected(new Set((tracks ?? []).map((tr) => tr.index)))}>
                {t.exporter.all}
              </button>
              <button className="link-btn" onClick={() => setSelected(new Set())}>
                {t.exporter.none}
              </button>
            </div>
            <ul className="export-tracks">
              {(tracks ?? []).map((tr) => (
                <li key={tr.index}>
                  <label>
                    <input type="checkbox" checked={selected.has(tr.index)} onChange={() => toggle(tr.index)} />
                    <span className="export-track-name">{tr.name}</span>
                    {tr.name !== tr.instrument && (
                      <span className="export-track-inst">{tr.percussion ? t.midi.drums : tr.instrument}</span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          </div>

          {kind === "score" && (
            <label className="modal-toggle export-transpose">
              <input
                type="checkbox"
                checked={transposed}
                onChange={(e) =>
                  contents === "parts"
                    ? setTransposedParts(e.target.checked)
                    : setTransposedScore(e.target.checked)
                }
              />
              <span>
                {t.exporter.transposed}
                <span className="export-note">{t.exporter.transposedHint}</span>
              </span>
            </label>
          )}

          {kind === "score" && prefs.scoreFormat === "pdf" && (
            <div className="export-field">
              <span className="export-label">{t.exporter.paper}</span>
              <div className="segmented">
                {(["a4", "letter"] as const).map((p) => (
                  <button key={p} className={prefs.paper === p ? "on" : ""} onClick={() => update({ paper: p })}>
                    {p === "a4" ? t.exporter.a4 : t.exporter.letter}
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && <div className="error export-error">{error}</div>}
          {saved && (
            <div className="export-saved">
              {t.exporter.done(saved.length)}
              <button className="link-btn" onClick={() => void reveal()}>
                {t.exporter.reveal}
              </button>
            </div>
          )}

          {progress ? (
            <ExportProgress
              progress={progress}
              stages={
                stems
                  ? ["measure", "render", "write"]
                  : kind === "audio"
                    ? ["render", "write"]
                    : kind === "midi"
                      ? ["write"]
                      : prefs.scoreFormat === "pdf"
                        ? ["prepare", "engrave", "write"]
                        : ["prepare", "write"]
              }
              perInstrument={stems}
              confirming={confirmCancel}
              onCancel={() => {
                if (confirmCancel) cancelRef.current = true;
                else setConfirmCancel(true);
              }}
              onKeepGoing={() => setConfirmCancel(false)}
            />
          ) : (
            <div className="export-actions">
              <button className="btn-quiet" onClick={onClose}>
                {saved ? t.common.close : t.exporter.cancel}
              </button>
              <button
                className="btn-primary"
                disabled={chosen.length === 0 || !tracks || audioBlocked}
                onClick={() => void run()}
              >
                {t.exporter.export}
              </button>
            </div>
          )}
        </div>

        {kind === "score" && (
          <div className="export-preview">
            <div className="export-preview-head">
              <span>{t.exporter.preview}</span>
              {preview?.label && <span className="export-preview-label">{preview.label}</span>}
              {preview && <span className="export-preview-count">{t.exporter.openingOnly}</span>}
              {previewBusy && <span className="export-preview-busy">{t.exporter.engraving}</span>}
            </div>
            <div className={`export-pages${previewBusy ? " is-stale" : ""}`}>
              {chosen.length === 0 && <p className="export-empty">{t.exporter.nothingSelected}</p>}
              {!canEngrave && <p className="export-empty">{t.exporter.noEngraving}</p>}
              {preview?.pages.map((svg, i) => <PageImage key={i} svg={svg} paper={prefs.paper} />)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** One engraved page, shown as a sheet of paper. */
function PageImage({ svg, paper }: { svg: string; paper: Paper }) {
  const url = useMemo(() => URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })), [svg]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img className={`export-page is-${paper}`} src={url} alt="" />;
}

type Stage = "prepare" | "engrave" | "measure" | "render" | "write";
interface Progress {
  /** Which file (or part) of how many. */
  n: number;
  total: number;
  stage: Stage;
  /** Measured progress, when the work reports it (audio rendering). */
  fraction?: number;
  started: number;
}

/** Thrown between steps when Cancel was confirmed. */
const CANCELLED = new Error("cancelled");

const STAGE_SHARE: Record<Stage, number> = { prepare: 0, engrave: 0.35, measure: 0, render: 0, write: 0.85 };

/**
 * An export under way: a ring that fills as parts are done, the stage in
 * words, how many of how many and for how long, and Cancel, which asks once
 * before stopping (files already saved are kept).
 */
function ExportProgress({
  progress,
  stages,
  perInstrument,
  confirming,
  onCancel,
  onKeepGoing,
}: {
  progress: Progress;
  stages: Stage[];
  /** Counting instruments (stems) rather than parts. */
  perInstrument: boolean;
  confirming: boolean;
  onCancel: () => void;
  onKeepGoing: () => void;
}) {
  const { t } = useI18n();
  const { n, total, stage, started } = progress;
  const fraction = Math.min(1, progress.fraction ?? (n - 1 + STAGE_SHARE[stage]) / total);
  const r = 15;
  const c = 2 * Math.PI * r;
  const seconds = Math.max(0, Math.round((Date.now() - started) / 1000));
  return (
    <div className="export-progress" role="status" aria-live="polite">
      <svg className="export-ring" width="40" height="40" viewBox="0 0 40 40" aria-hidden>
        <circle cx="20" cy="20" r={r} className="track" />
        <circle
          cx="20"
          cy="20"
          r={r}
          className="fill"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - fraction)}
        />
      </svg>
      <div className="export-progress-text">
        <span className="export-progress-stage">{t.exporter.stages[stage]}</span>
        <ol className="export-stages">
          {stages.map((s) => (
            <li
              key={s}
              className={
                s === stage ? "now" : stages.indexOf(s) < stages.indexOf(stage) ? "done" : undefined
              }
            >
              {t.exporter.stages[s]}
            </li>
          ))}
        </ol>
        <span className="export-progress-stats">
          {perInstrument ? t.exporter.stemStats(n, total, seconds) : t.exporter.stats(n, total, seconds)}
        </span>
      </div>
      {confirming ? (
        <div className="export-progress-actions">
          <button className="btn-quiet" onClick={onKeepGoing}>
            {t.exporter.keepGoing}
          </button>
          <button className="btn-quiet is-danger" onClick={onCancel}>
            {t.exporter.stop}
          </button>
        </div>
      ) : (
        <button className="btn-quiet" onClick={onCancel}>
          {t.exporter.cancel}
        </button>
      )}
    </div>
  );
}
