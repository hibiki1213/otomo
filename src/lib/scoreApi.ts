import { invoke } from "@tauri-apps/api/core";
import type { Engraved } from "./engrave";

/** A track as the export dialog lists it (see `src-tauri/src/export.rs`). */
export interface ScoreTrack {
  index: number;
  name: string;
  /** The General MIDI instrument, or "Drums". */
  instrument: string;
  percussion: boolean;
  notes: number;
}

export const scoreTracks = (id: number, staged: boolean) =>
  invoke<ScoreTrack[]>("score_tracks", { id, staged });

export interface ScoreRequest {
  id: number;
  /** Claude's staged version rather than the saved one. */
  staged: boolean;
  /** Track numbers, in the order to print. */
  tracks: number[];
  /** Transposing instruments at the pitch their players read. */
  transposed: boolean;
  /** Runs of empty bars as one rest (a player's part). */
  multiRests: boolean;
  /** Only the first bars: a quick preview of a long piece. */
  maxBars?: number;
}

export const scoreMusicXml = (request: ScoreRequest) => invoke<string>("score_musicxml", { request });

export const writeTextFile = (path: string, contents: string) =>
  invoke<void>("export_write_text", { path, contents });

export const writePdf = (path: string, engraved: Engraved) =>
  invoke<void>("pdf_write", {
    path,
    pages: engraved.pages,
    widthMm: engraved.widthMm,
    heightMm: engraved.heightMm,
  });

/** The song as a MIDI file, with only the chosen tracks when not all are. */
export const exportMidi = (request: { id: number; staged: boolean; tracks: number[]; path: string }) =>
  invoke<void>("export_midi", request);

/**
 * The open song rendered as the player plays it (instruments, levels, venue)
 * and saved as WAV or MP3; resolves with its length in frames. Without a
 * path nothing is saved (to learn the length). `lengthFrames` fixes the
 * length instead of trimming the silence after the last sound, so stems
 * line up. Rejects with "cancelled" after `bounceCancel`.
 */
export const bounceAudio = (request: {
  path?: string;
  format: "wav" | "mp3";
  tracks: number[];
  lengthFrames?: number;
}) => invoke<number>("engine_bounce", { request });

/** 0–1; 1 once rendering is done and the file is being encoded. */
export const bounceProgress = () => invoke<number>("engine_bounce_progress");

export const bounceCancel = () => invoke<void>("engine_bounce_cancel");

/** A file name from a title: no path separators or characters Finder refuses. */
export function fileStem(text: string): string {
  return text.replace(/[/\\:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim() || "Score";
}

/** A chord symbol on the timeline (see `score_chords` in export.rs). */
export interface ChordAt {
  /** Seconds from the start. */
  time: number;
  /** "F", "Bbmaj7", "G7/B"; "—" for silence, "?" when nothing fits. */
  name: string;
}

/** The song's harmony beat by beat, as Claude's `harmony` tool reads it. */
export const scoreChords = (id: number, staged: boolean) =>
  invoke<ChordAt[]>("score_chords", { id, staged });
