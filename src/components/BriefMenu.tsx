import { useEffect, useRef, useState } from "react";
import { briefIsEmpty, emptyBrief, type Brief, type Purpose } from "@/lib/chatApi";
import { useI18n } from "@/lib/i18n";

const PURPOSES: Purpose[] = ["game", "video", "song", "sketch"];

/** "2:05" → 125, "90" → 90; null when it isn't a time. */
export function parseTime(text: string): number | null {
  const t = text.trim().replace("：", ":");
  if (!t) return null;
  const m = /^(\d{1,3}):([0-5]?\d)$/.exec(t);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return /^\d{1,4}$/.test(t) ? Number(t) : null;
}

export const formatTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/**
 * What the music is for, as a chip beside the model and effort pickers: a
 * purpose, a length, whether it loops, and where it should peak. It holds for
 * the whole conversation and reaches Claude with every message.
 */
export default function BriefMenu({ brief, onChange }: { brief: Brief | null; onChange: (brief: Brief) => void }) {
  const { t } = useI18n();
  const b = brief ?? emptyBrief();
  const [open, setOpen] = useState(false);
  const [length, setLength] = useState("");
  const [peaks, setPeaks] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  // The text fields start from what is set each time the menu opens.
  useEffect(() => {
    if (!open) return;
    setLength(b.length != null ? formatTime(b.length) : "");
    setPeaks(b.peaks.map(formatTime).join(", "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);

  const commitLength = () => {
    const v = parseTime(length);
    if (v !== b.length && (v != null || !length.trim())) onChange({ ...b, length: v });
  };
  const commitPeaks = () => {
    const list = peaks
      .split(/[,、\s]+/)
      .map(parseTime)
      .filter((v): v is number => v != null)
      .sort((x, y) => x - y);
    if (list.join() !== b.peaks.join()) onChange({ ...b, peaks: list });
  };

  const summary = [
    b.purpose ? t.chat.brief.purposes[b.purpose] : null,
    b.length != null ? formatTime(b.length) : null,
    b.loop ? t.chat.brief.loop : null,
  ].filter(Boolean);
  const display = summary.length ? summary.join(" · ") : t.chat.brief.label;

  return (
    <div className="chip-menu brief-menu" ref={ref}>
      <button
        className={`chat-chip-btn${open ? " open" : ""}${briefIsEmpty(brief) ? "" : " is-set"}`}
        title={t.chat.brief.title}
        aria-label={`${t.chat.brief.label}: ${display}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="brief-display">{display}</span>
        <svg width="8" height="8" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M2.5 6.5 5 4l2.5 2.5" />
        </svg>
      </button>
      {open && (
        <div className="chip-pop brief-pop" role="dialog" aria-label={t.chat.brief.label}>
          <div className="chip-pop-head">{t.chat.brief.purpose}</div>
          {[null, ...PURPOSES].map((p) => (
            <button
              key={p ?? "none"}
              role="option"
              aria-selected={b.purpose === p}
              className={b.purpose === p ? "on" : ""}
              onClick={() => b.purpose !== p && onChange({ ...b, purpose: p })}
            >
              <span>{p ? t.chat.brief.purposes[p] : t.chat.brief.none}</span>
              {b.purpose === p && (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M5 12.5 10 17.5 19 7" />
                </svg>
              )}
            </button>
          ))}
          <div className="brief-sep" />
          <label className="brief-field">
            <span>{t.chat.brief.length}</span>
            <input
              value={length}
              placeholder={t.chat.brief.lengthPlaceholder}
              inputMode="numeric"
              onChange={(e) => setLength(e.target.value)}
              onBlur={commitLength}
              onKeyDown={(e) => e.key === "Enter" && commitLength()}
            />
          </label>
          <label className="brief-field">
            <span>{t.chat.brief.peaks}</span>
            <input
              value={peaks}
              placeholder={t.chat.brief.peaksPlaceholder}
              onChange={(e) => setPeaks(e.target.value)}
              onBlur={commitPeaks}
              onKeyDown={(e) => e.key === "Enter" && commitPeaks()}
            />
          </label>
          <label className="brief-check">
            <input type="checkbox" checked={b.loop} onChange={(e) => onChange({ ...b, loop: e.target.checked })} />
            <span>{t.chat.brief.loopLong}</span>
          </label>
        </div>
      )}
    </div>
  );
}
