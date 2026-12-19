import { useCallback, useEffect, useRef, useState } from "react";
import { messages } from "./i18n";
import type { SongInfo } from "./song";
import type { SongSource } from "@/components/Player";
import {
  applyPending,
  createProject,
  deleteProject,
  discardPending,
  getSong,
  importSong,
  listPendingEdits,
  pasteClip,
  pendingData,
  redoSong,
  undoSong,
  libraryAvailable,
  listProjects,
  listSongs,
  pickMidiFiles,
  removeSong,
  renameProject,
  renameSong,
  setSongFavorite,
  setSongProject,
  songData,
  songPlayed,
  type PasteRequest,
  type PasteResult,
  type PendingEdit,
  type ProjectRecord,
  type SongRecord,
  type Stepped,
} from "./songsApi";

/**
 * The song library: what has been opened before, what is playing now, and the
 * ways in (the open panel, drag and drop, clicking an entry).
 */
export function useSongLibrary() {
  const [songs, setSongs] = useState<SongRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState<SongRecord | null>(null);
  const [source, setSource] = useState<SongSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingEdit[]>([]);
  // Ignore bytes that arrive after another song was picked.
  const wanted = useRef<number | null>(null);
  // Bumped per request, so asking for the same song again still reloads it
  // while editing the entry (a rename) never does.
  const token = useRef(0);

  const refresh = useCallback(async (q = ""): Promise<SongRecord[]> => {
    if (!libraryAvailable()) return [];
    try {
      // Projects come along every time, since Claude can start one too.
      const [list, sets] = await Promise.all([listSongs(q), listProjects()]);
      setSongs(list);
      setProjects(sets);
      return list;
    } catch (e) {
      console.error("song library", e);
      return [];
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void refresh(query), query ? 120 : 0);
    return () => clearTimeout(t);
  }, [query, refresh]);

  const refreshPending = useCallback(async () => {
    if (!libraryAvailable()) return;
    try {
      setPending(await listPendingEdits());
    } catch (e) {
      console.error("pending edits", e);
    }
  }, []);

  // Edits can also be staged while the app is closed, so look on startup.
  useEffect(() => {
    void refreshPending();
  }, [refreshPending]);

  /**
   * Load a library entry into the player, optionally starting at `startAt`
   * seconds and playing straight away (which is what MCP's `play` asks for).
   */
  const play = useCallback(
    async (
      song: SongRecord,
      startAt?: number,
      staged = false,
      range?: { stopAt?: number; loop?: boolean; solo?: number[]; autoplay?: boolean }
    ) => {
      wanted.current = song.id;
      const mine = ++token.current;
      setError(null);
      setCurrent(song);
      try {
        const buffer = staged
          ? await pendingData(song.id)
          : await songData(song.id);
        if (token.current !== mine) return;
        setSource({
          id: song.id,
          token: mine,
          name: song.fileName,
          title: song.title,
          buffer,
          startAt,
          autoplay: startAt !== undefined,
          staged,
          ...range,
        });
      } catch (e) {
        console.error(e);
        setError(messages().app.openFailed(song.title));
      }
    },
    []
  );

  /** Import files from disk (open panel or drop) and play the first one. */
  const importPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      setError(null);
      const added: SongRecord[] = [];
      for (const path of paths) {
        try {
          added.push(await importSong(path));
        } catch (e) {
          console.error(e);
          setError(String(e));
        }
      }
      await refresh(query);
      if (added[0]) await play(added[0]);
    },
    [play, query, refresh]
  );

  const openFiles = useCallback(async () => {
    if (!libraryAvailable()) return;
    await importPaths(await pickMidiFiles());
  }, [importPaths]);

  /** Save what opening the song revealed, and count the play. */
  const onLoaded = useCallback(
    (id: number, info: SongInfo) => {
      void songPlayed(id, info.duration, info.tracks.length)
        .then(() => refresh(query))
        .catch((e) => console.error("songs_played", e));
    },
    [query, refresh]
  );

  const mutate = useCallback(
    async (id: number, run: () => Promise<void>) => {
      try {
        await run();
      } catch (e) {
        console.error(e);
        setError(String(e));
      }
      const list = await refresh(query);
      // Keep what the player shows in step with the edit (e.g. a rename).
      const updated = list.find((s) => s.id === id);
      if (updated && current?.id === id) {
        setCurrent(updated);
        setSource((s) => (s && s.id === id ? { ...s, title: updated.title } : s));
      }
    },
    [current?.id, query, refresh]
  );

  /** Run a project change, then re-read the list; errors go to the banner. */
  const changeProjects = useCallback(
    async <T,>(run: () => Promise<T>): Promise<T | null> => {
      let result: T | null = null;
      try {
        result = await run();
      } catch (e) {
        console.error(e);
        setError(String(e));
      }
      const list = await refresh(query);
      // The song on screen keeps its entry in step (its project changed).
      setCurrent((c) => (c ? (list.find((s) => s.id === c.id) ?? c) : c));
      return result;
    },
    [query, refresh]
  );

  return {
    songs,
    projects,
    query,
    setQuery,
    current,
    source,
    error,
    dismissError: useCallback(() => setError(null), []),
    play,
    openFiles,
    importPaths,
    onLoaded,
    pending,
    refreshPending,
    /** Re-read the list, for songs added from outside (Claude's create_song). */
    refreshSongs: useCallback(() => refresh(query), [query, refresh]),
    /** Play a song by id — the route the MCP server's `play` tool takes. */
    playById: useCallback(
      async (
        id: number,
        seconds: number,
        staged = false,
        range?: { stopAt?: number; loop?: boolean; solo?: number[] }
      ) => {
        try {
          await play(await getSong(id), seconds, staged, range);
        } catch (e) {
          console.error(e);
          setError(String(e));
        }
      },
      [play]
    ),
    /**
     * Hear a staged edit against the saved version: the changed stretch
     * (from a second before it), looped, as it was or as it would be.
     */
    compareEdit: useCallback(
      async (edit: PendingEdit, which: "before" | "after") => {
        try {
          const start = Math.max(0, (edit.changedFrom ?? 0) - 1);
          const range = edit.changedTo != null ? { stopAt: edit.changedTo + 1, loop: true } : undefined;
          await play(await getSong(edit.songId), start, which === "after", range);
        } catch (e) {
          console.error(e);
          setError(String(e));
        }
      },
      [play]
    ),
    /** Listen to a staged edit before deciding on it. */
    previewPending: useCallback(
      async (songId: number) => {
        try {
          await play(await getSong(songId), 0, true);
        } catch (e) {
          console.error(e);
          setError(String(e));
        }
      },
      [play]
    ),
    applyEdit: useCallback(
      async (songId: number) => {
        try {
          const record = await applyPending(songId);
          await refreshPending();
          await refresh(query);
          await play(record);
        } catch (e) {
          console.error(e);
          setError(String(e));
        }
      },
      [play, query, refresh, refreshPending]
    ),
    discardEdit: useCallback(
      async (songId: number) => {
        try {
          await discardPending(songId);
        } catch (e) {
          console.error(e);
          setError(String(e));
        }
        await refreshPending();
        // Whatever was being previewed is gone; go back to the saved song.
        if (wanted.current === songId) {
          try {
            await play(await getSong(songId));
          } catch {
            /* the song may have gone too */
          }
        }
      },
      [play, refreshPending]
    ),
    /**
     * Paste a copied range. The song reloads at the paste, ready to play;
     * when Claude has edits waiting on it, the paste joins them instead.
     */
    paste: useCallback(
      async (request: PasteRequest): Promise<PasteResult | null> => {
        try {
          const result = await pasteClip(request);
          await refresh(query);
          if (result.staged) await refreshPending();
          await play(result.record, result.atSeconds, result.staged, { autoplay: false });
          return result;
        } catch (e) {
          console.error(e);
          setError(String(e));
          return null;
        }
      },
      [play, query, refresh, refreshPending]
    ),
    /**
     * Step a song's history back (undo) or forward (redo). The song on screen
     * reloads where it was, paused; another song's entry just updates.
     * Errors come back as text ("nothing to undo") for the caller to show.
     */
    stepHistory: useCallback(
      async (songId: number, back: boolean, seconds?: number): Promise<Stepped | string> => {
        try {
          const stepped = await (back ? undoSong(songId) : redoSong(songId));
          await refresh(query);
          if (wanted.current === songId) await play(stepped.record, seconds ?? 0, false, { autoplay: false });
          return stepped;
        } catch (e) {
          return String(e);
        }
      },
      [play, query, refresh]
    ),
    rename: useCallback(
      (id: number, title: string) => mutate(id, () => renameSong(id, title)),
      [mutate]
    ),
    /** Start a project, optionally with a song already in it. */
    createProject: useCallback(
      (name: string, withSong?: number) =>
        changeProjects(async () => {
          const project = await createProject(name);
          if (withSong !== undefined) await setSongProject(withSong, project.id);
          return project;
        }),
      [changeProjects]
    ),
    renameProject: useCallback(
      (id: number, name: string) => changeProjects(() => renameProject(id, name)),
      [changeProjects]
    ),
    deleteProject: useCallback(
      (id: number) => changeProjects(() => deleteProject(id)),
      [changeProjects]
    ),
    moveToProject: useCallback(
      (songId: number, project: number | null) => changeProjects(() => setSongProject(songId, project)),
      [changeProjects]
    ),
    toggleFavorite: useCallback(
      (s: SongRecord) => mutate(s.id, () => setSongFavorite(s.id, !s.favorite)),
      [mutate]
    ),
    /** Put the open song away, leaving the player empty. */
    close: useCallback(() => {
      wanted.current = null;
      token.current++;
      setCurrent(null);
      setSource(null);
    }, []),
    remove: useCallback(
      (id: number) => {
        if (current?.id === id) {
          setCurrent(null);
          setSource(null);
          wanted.current = null;
        }
        return mutate(id, () => removeSong(id));
      },
      [current?.id, mutate]
    ),
  };
}

export type SongLibrary = ReturnType<typeof useSongLibrary>;
