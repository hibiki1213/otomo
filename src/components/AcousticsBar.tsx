import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import {
  setSpatial,
  spatialOptions,
  type OutputMode,
  type SpatialConfig,
  type VenueInfo,
} from "@/lib/rustEngine";

const STORAGE_KEY = "otomo.spatial";
const OUTPUTS: OutputMode[] = ["speakers", "headphones"];

function loadSaved(): SpatialConfig | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SpatialConfig) : null;
  } catch {
    return null;
  }
}

function save(config: SpatialConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* ignore */
  }
}

/**
 * Where the music plays: the venue as a list, one line each with its
 * reverb time, then the seat and the output as segmented controls. A
 * change is applied at once and remembered.
 */
export default function AcousticsBar({ onOpenLibrary }: { onOpenLibrary: () => void }) {
  const { t, lang } = useI18n();
  const [venues, setVenues] = useState<VenueInfo[]>([]);
  const [config, setConfig] = useState<SpatialConfig | null>(null);
  const [building, setBuilding] = useState(false);

  const apply = async (next: SpatialConfig) => {
    setConfig(next);
    save(next);
    setBuilding(true);
    try {
      await setSpatial(next);
    } catch (e) {
      console.error("spatial", e);
    } finally {
      setBuilding(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    spatialOptions()
      .then(({ venues, current }) => {
        if (cancelled) return;
        setVenues(venues);
        const saved = loadSaved();
        const valid =
          saved &&
          (saved.room === "original" ||
            saved.room === "dry" ||
            venues.some((v) => v.id === saved.room));
        if (valid && JSON.stringify(saved) !== JSON.stringify(current)) {
          void apply(saved);
        } else {
          setConfig(current);
        }
      })
      .catch((e) => console.error("spatial options", e));
    return () => {
      cancelled = true;
    };
  }, []);

  // Venue names come from the backend in the current language.
  useEffect(() => {
    if (venues.length === 0) return;
    spatialOptions()
      .then(({ venues }) => setVenues(venues))
      .catch((e) => console.error("spatial options", e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  if (!config) return null;
  const isVenue = config.room !== "original" && config.room !== "dry";

  const rooms = [
    { id: "original", name: t.acoustics.originalTile, detail: null, hint: t.acoustics.originalHint },
    { id: "dry", name: t.acoustics.dry, detail: null, hint: t.acoustics.dryHint },
    ...venues.map((v) => ({ id: v.id, name: v.name, detail: `${v.rt60.toFixed(1)} s`, hint: t.acoustics.reverbTime(v.rt60.toFixed(1)) })),
  ];

  return (
    <div className="acoustics">
      <section className="pane-section">
        <h3 className="pane-heading">
          {t.acoustics.venue}
          {building && <span className="pane-status">{t.acoustics.building}</span>}
        </h3>
        <div className="option-list" role="radiogroup" aria-label={t.acoustics.venue}>
          {rooms.map((r) => (
            <button
              key={r.id}
              role="radio"
              aria-checked={config.room === r.id}
              className={config.room === r.id ? "on" : ""}
              title={r.hint}
              onClick={() => config.room !== r.id && apply({ ...config, room: r.id })}
            >
              <span className="option-name">{r.name}</span>
              {r.detail && <span className="option-detail">{r.detail}</span>}
            </button>
          ))}
        </div>
      </section>

      <section className="pane-section">
        <h3 className="pane-heading">{t.acoustics.seat}</h3>
        <div
          className="segmented"
          role="radiogroup"
          aria-label={t.acoustics.seat}
          aria-disabled={!isVenue}
          title={isVenue ? t.acoustics.seatHint : t.acoustics.seatNeedsVenue}
        >
          {t.acoustics.seats.map((label, i) => (
            <button
              key={i}
              role="radio"
              aria-checked={config.seat === i}
              className={config.seat === i ? "on" : ""}
              disabled={!isVenue}
              onClick={() => apply({ ...config, seat: i })}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      <section className="pane-section">
        <h3 className="pane-heading">{t.acoustics.output}</h3>
        <div className="segmented" role="radiogroup" aria-label={t.acoustics.output}>
          {OUTPUTS.map((o) => (
            <button
              key={o}
              role="radio"
              aria-checked={config.output === o}
              className={config.output === o ? "on" : ""}
              title={o === "speakers" ? t.acoustics.speakersHint : t.acoustics.headphonesHint}
              onClick={() => config.output !== o && apply({ ...config, output: o })}
            >
              {o === "speakers" ? t.acoustics.speakers : t.acoustics.headphones}
            </button>
          ))}
        </div>
      </section>

      <section className="pane-section">
        <button className="row-link" onClick={onOpenLibrary}>
          {t.acoustics.libraries}
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
      </section>
    </div>
  );
}
