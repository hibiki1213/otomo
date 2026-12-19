import { useState } from "react";
import { describeChange } from "@/lib/changeText";
import { useI18n } from "@/lib/i18n";
import type { PendingEdit } from "@/lib/songsApi";
import type { SongLibrary } from "@/lib/useSongLibrary";

/**
 * What Claude changed and the decision it waits on, as one review bar like
 * Cap's above its chat box: what the change is for (Claude's own words), what
 * it did, then Before / After to hear the changed stretch both ways, Discard
 * and Apply. Edits made over MCP never touch the library on their own; they
 * wait here until someone has heard them and said yes. `compact` is the
 * one-line form shown over the song while the chat is out of sight.
 */
export default function ReviewBar({
  edit,
  library,
  compact = false,
}: {
  edit: PendingEdit;
  library: SongLibrary;
  compact?: boolean;
}) {
  const { t, lang } = useI18n();
  const lines = edit.changes.map((c) => describeChange(c, lang));
  const shown = compact ? lines.slice(-1) : lines.slice(-3);
  const more = lines.length - shown.length;
  const intent = edit.intents.at(-1);
  // Which side was asked for last, while the player still has that song open
  // in that version.
  const [picked, setPicked] = useState<"before" | "after" | null>(null);
  const source = library.source;
  const hearing =
    picked && source?.id === edit.songId && (source.staged === true) === (picked === "after") ? picked : null;
  const listen = (which: "before" | "after") => {
    setPicked(which);
    void library.compareEdit(edit, which);
  };
  return (
    <div className={`review${compact ? " compact" : ""}`} role="region" aria-label={t.review.label}>
      <div className="review-text">
        <div className="review-head">
          <span className="review-dot" aria-hidden />
          <span className="review-title">{intent ?? t.review.changes(lines.length)}</span>
          <span className="review-song">{intent ? t.review.changes(lines.length) : edit.title}</span>
        </div>
        <ul className="review-lines">
          {shown.map((line, i) => (
            <li key={i} title={edit.changes[lines.length - shown.length + i]?.split("\n")[0]}>
              {line}
            </li>
          ))}
          {more > 0 && !compact && <li className="review-more">{t.review.more(more)}</li>}
        </ul>
      </div>
      <div className="review-actions">
        <div className="segmented review-compare" role="group" aria-label={t.review.compare}>
          <button className={hearing === "before" ? "on" : ""} onClick={() => listen("before")} title={t.review.beforeTitle}>
            {t.review.before}
          </button>
          <button className={hearing === "after" ? "on" : ""} onClick={() => listen("after")} title={t.review.afterTitle}>
            {t.review.after}
          </button>
        </div>
        <span className="review-spacer" />
        <button className="btn-quiet" onClick={() => void library.discardEdit(edit.songId)}>
          {t.common.discard}
        </button>
        <button className="btn-primary" onClick={() => void library.applyEdit(edit.songId)}>
          {t.common.apply}
        </button>
      </div>
    </div>
  );
}
