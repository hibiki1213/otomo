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

function SpeakersIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="3" width="14" height="18" rx="2.5" />
      <circle cx="12" cy="14" r="3.2" />
      <circle cx="12" cy="7.2" r="1" />
    </svg>
  );
}

function HeadphonesIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 15v-3a8 8 0 0 1 16 0v3" />
      <rect x="3.5" y="14" width="4" height="6.5" rx="1.6" />
      <rect x="16.5" y="14" width="4" height="6.5" rx="1.6" />
    </svg>
  );
}

/**
 * Where the music plays, for the native engine: the venue as a grid of
 * tiles, the seat, and the output as two cards, the way Cap's Style tab
 * lays out its choices. A change is applied at once and remembered.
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
    { id: "original", name: t.acoustics.originalTile, detail: t.acoustics.originalHint },
    { id: "dry", name: t.acoustics.dry, detail: t.acoustics.dryHint },
    ...venues.map((v) => ({ id: v.id, name: v.name, detail: t.acoustics.reverbTime(v.rt60.toFixed(1)) })),
  ];

  return (
    <div className="acoustics">
      <section className="pane-section">
        <h3 className="pane-heading">
          {t.acoustics.venue}
          {building && <span className="pane-status">{t.acoustics.building}</span>}
        </h3>
        <div className="tile-grid" role="radiogroup" aria-label={t.acoustics.venue}>
          {rooms.map((r) => (
            <button
              key={r.id}
              role="radio"
              aria-checked={config.room === r.id}
              className={`tile${config.room === r.id ? " on" : ""}`}
              onClick={() => config.room !== r.id && apply({ ...config, room: r.id })}
            >
              <span className="tile-name">{r.name}</span>
              <span className="tile-detail">{r.detail}</span>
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
        <p className="pane-hint">{isVenue ? t.acoustics.seatHint : t.acoustics.seatNeedsVenue}</p>
      </section>

      <section className="pane-section">
        <h3 className="pane-heading">{t.acoustics.output}</h3>
        <div className="feature-list" role="radiogroup" aria-label={t.acoustics.output}>
          {OUTPUTS.map((o) => (
            <button
              key={o}
              role="radio"
              aria-checked={config.output === o}
              className={`feature${config.output === o ? " on" : ""}`}
              onClick={() => config.output !== o && apply({ ...config, output: o })}
            >
              <span className="feature-icon">{o === "speakers" ? <SpeakersIcon /> : <HeadphonesIcon />}</span>
              <span className="feature-text">
                <span className="feature-name">{o === "speakers" ? t.acoustics.speakers : t.acoustics.headphones}</span>
                <span className="feature-detail">
                  {o === "speakers" ? t.acoustics.speakersHint : t.acoustics.headphonesHint}
                </span>
              </span>
              <span className="choice-dot" aria-hidden />
            </button>
          ))}
        </div>
      </section>

      <section className="pane-section">
        <button className="feature link" onClick={onOpenLibrary}>
          <span className="feature-text">
            <span className="feature-name">{t.acoustics.libraries}</span>
            <span className="feature-detail">{t.acoustics.librariesHint}</span>
          </span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
      </section>
    </div>
  );
}
