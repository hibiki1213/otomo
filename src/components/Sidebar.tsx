import { useEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import ClaudeConnection from "@/components/ClaudeConnection";
import { useI18n } from "@/lib/i18n";
import type { Messages } from "@/locales/en";
import type { ProjectRecord, SongRecord } from "@/lib/songsApi";
import type { SongLibrary } from "@/lib/useSongLibrary";
import { useUpdater } from "@/lib/updater";

/** "3 min ago", "Yesterday", "Mar 4" — short enough for a sidebar row. */
function whenLabel(unix: number | null, t: Messages): string {
  if (!unix) return t.sidebar.neverPlayed;
  const d = new Date(unix * 1000);
  const mins = Math.floor((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return t.common.justNow;
  if (mins < 60) return t.common.minutesAgo(mins);
  if (mins < 60 * 24) return t.common.hoursAgo(Math.floor(mins / 60));
  if (mins < 60 * 48) return t.common.yesterday;
  if (mins < 60 * 24 * 7) return t.common.daysAgo(Math.floor(mins / 1440));
  return t.common.date(d);
}

function lengthLabel(seconds: number): string {
  if (!seconds) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

type MenuState = { x: number; y: number } & (
  | { kind: "song"; song: SongRecord; /** Showing the projects to move it to. */ moving?: boolean }
  | { kind: "project"; project: ProjectRecord }
  /** The list itself, away from any entry. */
  | { kind: "list" }
  /** The + by the search box: what to start. */
  | { kind: "add" }
);

/** Projects folded shut, remembered across launches. */
const COLLAPSED_KEY = "otomo.sidebar.collapsedProjects";

function loadCollapsed(): Set<number> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((n): n is number => typeof n === "number") : []);
  } catch {
    return new Set();
  }
}

function MoreIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <circle cx="6" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18" cy="12" r="1.6" />
    </svg>
  );
}

export default function Sidebar({
  library,
  playing,
  width,
  onResize,
  onExport,
  onHistory,
  onOpenSettings,
  onNewChat,
}: {
  library: SongLibrary;
  /** Whether the current song is sounding, for the row indicator. */
  playing: boolean;
  width: number;
  onResize: (width: number) => void;
  onExport: (song: SongRecord) => void;
  /** Undo (back) or redo a song's last change. */
  onHistory: (songId: number, back: boolean) => void;
  onOpenSettings: () => void;
  /** Back to the blank chat of the launch screen. */
  onNewChat: () => void;
}) {
  const { t } = useI18n();
  // Installed and waiting for a restart: worth a mark on the way to Settings.
  const updateReady = useUpdater().status.phase === "ready";
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [renamingProject, setRenamingProject] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(loadCollapsed);

  const setFolded = (id: number, folded: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (folded) next.add(id);
      else next.delete(id);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      return next;
    });

  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    // A press outside closes it — not a click: on a Mac the release of the
    // secondary click that opened the menu can arrive as a click and would
    // close it the moment it appears.
    const outside = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", esc);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", esc);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  const { songs, projects, query, setQuery, current } = library;
  const searching = query.trim() !== "";
  const known = new Set(projects.map((p) => p.id));
  const favorites = songs.filter((s) => s.favorite);
  // A project shows all its songs, favorites too; while searching, only the
  // projects with a match.
  const groups = projects
    .map((project) => ({ project, songs: songs.filter((s) => s.projectId === project.id) }))
    .filter((g) => !searching || g.songs.length > 0);
  const rest = songs.filter((s) => !s.favorite && (s.projectId == null || !known.has(s.projectId)));

  /** Start a project (with a song in it, from the song's menu) and name it. */
  const startProject = async (withSong?: number) => {
    // An empty project would be hidden by the search it was made during.
    if (withSong === undefined) setQuery("");
    const project = await library.createProject(t.sidebar.untitledProject, withSong);
    if (!project) return;
    setFolded(project.id, false);
    setRenamingProject(project.id);
  };

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => onResize(Math.min(400, Math.max(200, ev.clientX)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const row = (song: SongRecord) => (
    <li key={song.id} className="song-item">
      <button
        className={`song-row${current?.id === song.id ? " current" : ""}`}
        onClick={() => void library.play(song)}
        onDoubleClick={() => setRenaming(song.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ kind: "song", song, x: e.clientX, y: e.clientY });
        }}
      >
        <span className={`song-state${playing && current?.id === song.id ? " playing" : ""}`}>
          <i />
          <i />
          <i />
        </span>
        <span className="song-text">
          {renaming === song.id ? (
            <RenameField
              value={song.title}
              onDone={(title) => {
                setRenaming(null);
                if (title && title !== song.title) void library.rename(song.id, title);
              }}
            />
          ) : (
            <span className="song-title" title={song.sourcePath ?? song.fileName}>
              {song.title}
            </span>
          )}
          <span className="song-sub">
            {[lengthLabel(song.duration), whenLabel(song.lastPlayed, t)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {song.favorite && <span className="song-star">★</span>}
      </button>
      {/* The context menu, for those who don't think to right-click. */}
      <button
        className={`song-more${current?.id === song.id ? " current" : ""}${menu?.kind === "song" && menu.song.id === song.id ? " open" : ""}`}
        title={t.sidebar.more}
        aria-label={t.sidebar.more}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ kind: "song", song, x: r.left, y: r.bottom + 4 });
        }}
      >
        <MoreIcon />
      </button>
    </li>
  );

  const group = ({ project, songs: inside }: { project: ProjectRecord; songs: SongRecord[] }) => {
    // A search opens every project with a match.
    const open = searching || !collapsed.has(project.id);
    return (
      <section key={project.id} className="project">
        <div className="project-item">
          <button
            className="project-row"
            aria-expanded={open}
            onClick={() => !searching && setFolded(project.id, open)}
            onDoubleClick={() => setRenamingProject(project.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ kind: "project", project, x: e.clientX, y: e.clientY });
            }}
          >
            <svg className="project-chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <path d="M3.5 2 7 5 3.5 8" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {renamingProject === project.id ? (
              <RenameField
                value={project.name}
                onDone={(name) => {
                  setRenamingProject(null);
                  if (name && name !== project.name) void library.renameProject(project.id, name);
                }}
              />
            ) : (
              <span className="project-name">{project.name}</span>
            )}
            <span className="project-count">{inside.length}</span>
          </button>
          <button
            className={`song-more${menu?.kind === "project" && menu.project.id === project.id ? " open" : ""}`}
            title={t.sidebar.more}
            aria-label={t.sidebar.more}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ kind: "project", project, x: r.left, y: r.bottom + 4 });
            }}
          >
            <MoreIcon />
          </button>
        </div>
        {open &&
          (inside.length > 0 ? (
            <ul className="project-songs">{inside.map(row)}</ul>
          ) : (
            <p className="project-empty">{t.sidebar.projectEmpty}</p>
          ))}
      </section>
    );
  };

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-resize" onPointerDown={startResize} />
      {/* The title bar: traffic lights, the toggle over it, and room to drag. */}
      <div className="sidebar-drag" data-tauri-drag-region />

      <div className="sidebar-search">
        <input
          type="search"
          placeholder={t.sidebar.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          className="icon-btn"
          title={t.sidebar.add}
          aria-label={t.sidebar.add}
          aria-haspopup="menu"
          aria-expanded={menu?.kind === "add"}
          onClick={(e) => {
            if (menu?.kind === "add") {
              setMenu(null);
              return;
            }
            const r = e.currentTarget.getBoundingClientRect();
            // Right edge under the button's, as menus from a corner button open.
            setMenu({ kind: "add", x: Math.max(8, r.right - 200), y: r.bottom + 4 });
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" aria-hidden>
            <path d="M12 5.5v13M5.5 12h13" />
          </svg>
        </button>
      </div>

      <nav
        className="sidebar-list"
        onContextMenu={(e) => {
          // An entry's own menu comes first.
          if (e.defaultPrevented) return;
          e.preventDefault();
          setMenu({ kind: "list", x: e.clientX, y: e.clientY });
        }}
      >
        {songs.length === 0 && groups.length === 0 && (
          <p className="sidebar-empty">
            {query ? t.sidebar.noMatches : t.sidebar.empty}
          </p>
        )}
        {favorites.length > 0 && (
          <>
            <h2 className="sidebar-head">{t.sidebar.favorites}</h2>
            <ul>{favorites.map(row)}</ul>
          </>
        )}
        {groups.length > 0 && (
          <>
            <div className="sidebar-head-row">
              <h2 className="sidebar-head">{t.sidebar.projects}</h2>
              <button
                className="sidebar-head-add"
                title={t.sidebar.newProject}
                aria-label={t.sidebar.newProject}
                onClick={() => void startProject()}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                  <path d="M12 5.5v13M5.5 12h13" />
                </svg>
              </button>
            </div>
            {groups.map(group)}
          </>
        )}
        {rest.length > 0 && (
          <>
            {(favorites.length > 0 || groups.length > 0) && <h2 className="sidebar-head">{t.sidebar.library}</h2>}
            <ul>{rest.map(row)}</ul>
          </>
        )}
      </nav>

      <ClaudeConnection />
      <div className="sidebar-foot">
        <button className="sidebar-settings" onClick={onOpenSettings} title={t.settings.open}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          <span>{t.settings.title}</span>
          {updateReady && <span className="sidebar-settings-dot" role="img" aria-label={t.settings.updateWaiting} />}
        </button>
      </div>

      {menu && (
        <div ref={menuRef} className="context-menu" style={{ left: menu.x, top: menu.y }}>
          {menu.kind === "add" && (
            <>
              <button
                onClick={() => {
                  setMenu(null);
                  onNewChat();
                }}
              >
                <span>{t.sidebar.newChat}</span>
                <span className="context-menu-key">⌘N</span>
              </button>
              <button
                onClick={() => {
                  setMenu(null);
                  void library.openFiles();
                }}
              >
                <span>{t.sidebar.openMidi}</span>
                <span className="context-menu-key">⌘O</span>
              </button>
            </>
          )}
          {menu.kind === "list" && (
            <button
              onClick={() => {
                void startProject();
                setMenu(null);
              }}
            >
              {t.sidebar.newProject}
            </button>
          )}
          {menu.kind === "project" && (
            <>
              <button
                onClick={() => {
                  setRenamingProject(menu.project.id);
                  setMenu(null);
                }}
              >
                {t.sidebar.rename}
              </button>
              <div className="context-sep" />
              <button
                className="danger"
                onClick={() => {
                  void library.deleteProject(menu.project.id);
                  setMenu(null);
                }}
              >
                {t.sidebar.deleteProject}
              </button>
            </>
          )}
          {menu.kind === "song" && menu.moving && (
            <>
              {projects.map((p) => (
                <button
                  key={p.id}
                  role="menuitemradio"
                  aria-checked={menu.song.projectId === p.id}
                  onClick={() => {
                    if (menu.song.projectId !== p.id) void library.moveToProject(menu.song.id, p.id);
                    setMenu(null);
                  }}
                >
                  {p.name}
                </button>
              ))}
              {projects.length > 0 && <div className="context-sep" />}
              <button
                onClick={() => {
                  void startProject(menu.song.id);
                  setMenu(null);
                }}
              >
                {t.sidebar.newProject}
              </button>
              {menu.song.projectId != null && (
                <button
                  onClick={() => {
                    void library.moveToProject(menu.song.id, null);
                    setMenu(null);
                  }}
                >
                  {t.sidebar.removeFromProject}
                </button>
              )}
            </>
          )}
          {menu.kind === "song" && !menu.moving && (
            <>
              <button
                onClick={() => {
                  setRenaming(menu.song.id);
                  setMenu(null);
                }}
              >
                {t.sidebar.rename}
              </button>
              <button
                onClick={() => {
                  void library.toggleFavorite(menu.song);
                  setMenu(null);
                }}
              >
                {menu.song.favorite ? t.sidebar.unfavorite : t.sidebar.favorite}
              </button>
              <button className="submenu" onClick={() => setMenu({ ...menu, moving: true })}>
                {t.sidebar.moveToProject}
              </button>
              {menu.song.canUndo && (
                <button
                  onClick={() => {
                    onHistory(menu.song.id, true);
                    setMenu(null);
                  }}
                >
                  {t.sidebar.undoEdit}
                </button>
              )}
              {menu.song.canRedo && (
                <button
                  onClick={() => {
                    onHistory(menu.song.id, false);
                    setMenu(null);
                  }}
                >
                  {t.sidebar.redoEdit}
                </button>
              )}
              <button
                onClick={() => {
                  onExport(menu.song);
                  setMenu(null);
                }}
              >
                {t.sidebar.exportScore}
              </button>
              {menu.song.sourcePath && (
                <button
                  onClick={() => {
                    void revealItemInDir(menu.song.sourcePath!).catch(() => undefined);
                    setMenu(null);
                  }}
                >
                  {t.sidebar.showInFinder}
                </button>
              )}
              <div className="context-sep" />
              <button
                className="danger"
                onClick={() => {
                  void library.remove(menu.song.id);
                  setMenu(null);
                }}
              >
                {t.sidebar.remove}
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

function RenameField({
  value,
  onDone,
}: {
  value: string;
  onDone: (title: string | null) => void;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      className="song-rename"
      defaultValue={value}
      autoFocus
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => onDone(e.currentTarget.value.trim())}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") onDone(e.currentTarget.value.trim());
        if (e.key === "Escape") onDone(null);
      }}
    />
  );
}
