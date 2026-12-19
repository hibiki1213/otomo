import { describeChange } from "@/lib/changeText";
import { useI18n } from "@/lib/i18n";
import type { PendingEdit } from "@/lib/songsApi";
import type { SongLibrary } from "@/lib/useSongLibrary";

/**
 * What Claude changed and the decision it waits on, as one review bar like
 * Cap's above its chat box: how many changes, what they were in plain words,
 * then Preview, Discard and Apply. Edits made over MCP never touch the
 * library on their own; they wait here until someone has heard them and said
 * yes. `compact` is the one-line form shown over the song while the chat is
 * out of sight.
 */
export default function ReviewBar({
  edit,
  library,
  previewing,
  compact = false,
}: {
  edit: PendingEdit;
  library: SongLibrary;
  /** Whether the player is currently sounding the staged version. */
  previewing: boolean;
  compact?: boolean;
}) {
  const { t, lang } = useI18n();
  const lines = edit.changes.map((c) => describeChange(c, lang));
  const shown = compact ? lines.slice(-1) : lines.slice(-3);
  const more = lines.length - shown.length;
  return (
    <div className={`review${compact ? " compact" : ""}`} role="region" aria-label={t.review.label}>
      <div className="review-text">
        <div className="review-head">
          <span className="review-dot" aria-hidden />
          <span className="review-title">{t.review.changes(lines.length)}</span>
          <span className="review-song">{edit.title}</span>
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
        <button
          className="btn-quiet"
          onClick={() => void library.previewPending(edit.songId)}
          disabled={previewing}
        >
          {previewing ? t.common.previewing : t.common.preview}
        </button>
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
