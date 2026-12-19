/**
 * A MIDI file read into what the app shows and the engine plays: tracks,
 * notes, tempo, meter, key and text events. Independent of playback.
 */
import { messages } from "./i18n";
import { chordsFromText, decodeText, type ChordEvent } from "./midiText";
import { prettyInstrumentName, instrumentFamily } from "./gm";

export type PlayerState =
  | "idle"
  | "loading"
  | "ready"
  | "playing"
  | "paused";

export interface NoteEvent {
  trackIndex: number;
  midi: number;
  time: number;
  /** Original note duration in seconds (display / piano roll). */
  duration: number;
  /** Audible duration after applying sustain pedal extension. */
  effectiveDuration: number;
  velocity: number;
  /** Program in effect at note start (used to pick the right soundfont). */
  program: number;
}

export interface TrackInfo {
  index: number;
  channel: number;
  name: string;
  instrument: string;
  family: string;
  isPercussion: boolean;
  noteCount: number;
  color: string;
  programs: number[];
  /** The program the user picked instead (the MIDI file's when unset). */
  program: number;
}

export interface TempoEvent {
  time: number;
  bpm: number;
}

export interface TimeSignatureEvent {
  time: number;
  numerator: number;
  denominator: number;
}

export interface KeySignatureEvent {
  time: number;
  key: string;
  scale: "major" | "minor";
}

export interface MarkerEvent {
  time: number;
  text: string;
  kind: "marker" | "cuePoint" | "lyrics" | "text";
}

export interface SongInfo {
  name: string;
  duration: number;
  bpm: number;
  bpmMin: number;
  bpmMax: number;
  minMidi: number;
  maxMidi: number;
  /** Longest note duration in seconds — used to size lookback windows. */
  maxNoteDuration: number;
  tracks: TrackInfo[];
  notes: NoteEvent[];
  tempos: TempoEvent[];
  timeSignatures: TimeSignatureEvent[];
  keySignatures: KeySignatureEvent[];
  markers: MarkerEvent[];
  textMeta: string[];
  /** Chord symbols the file writes as text events (a chord chart), if any. */
  chords: ChordEvent[];
  /** What each of the 16 channels does besides notes, for the lanes. */
  channels: ChannelControls[];
}

/** A controller (or bend, or pressure) value from `time` on. */
export interface ControlPoint {
  time: number;
  value: number;
}

export interface ChannelControls {
  /** Pitch bend in semitones, scaled by the bend range in force then. */
  bend: ControlPoint[];
  /** Controller number → raw values (0–127), in time order. */
  cc: Record<number, ControlPoint[]>;
  /** Channel pressure (aftertouch), 0–127. */
  pressure: ControlPoint[];
}

interface CCPoint {
  time: number;
  value: number;
}

interface BendPoint {
  time: number;
  /** Normalized -1..1; cents = value * bendRangeSemitones * 100 */
  value: number;
}

interface ProgramChange {
  time: number;
  program: number;
}

export interface InternalTrackData {
  channel: number;
  programs: number[];
  programChanges: ProgramChange[];
  volume: CCPoint[];
  expression: CCPoint[];
  pan: CCPoint[];
  pedal: CCPoint[];
  reverbSend: CCPoint[];
  modulation: CCPoint[];
  channelAftertouch: CCPoint[];
  pitchBends: BendPoint[];
  bendRangeSemitones: number;
}

// Calm, even colours: one lightness and a low chroma in OKLCH (0.72, 0.085),
// the hues spread so neighbouring tracks differ. They read on both themes and
// none shouts over the others.
const TRACK_COLORS = [
  "#7ba9d8",
  "#7eb488",
  "#c79b69",
  "#d5908a",
  "#ad99d2",
  "#5db5b5",
  "#a7aa6a",
  "#ce8fac",
  "#95a1da",
  "#d29478",
  "#6bb69c",
  "#63b1c9",
];

const KEY_NAMES = [
  "Cb",
  "Gb",
  "Db",
  "Ab",
  "Eb",
  "Bb",
  "F",
  "C",
  "G",
  "D",
  "A",
  "E",
  "B",
  "F#",
  "C#",
];

const clamp = (lo: number, v: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));


/** Everything extracted from a MIDI file, independent of any audio backend. */
export interface ParsedSong {
  info: SongInfo;
  tracksData: InternalTrackData[];
  /** Channel voice messages (controllers, pitch bend) in time order. */
  channelEvents: RawChannelEvent[];
}

export interface RawChannelEvent {
  time: number;
  channel: number;
  status: number;
  data1: number;
  data2: number;
}

export async function parseSong(
  buffer: ArrayBuffer,
  fileName: string
): Promise<ParsedSong> {
  const { Midi } = await import("@tonejs/midi");
  const midiFile = await import("midi-file");

  const midi = new Midi(buffer);

  /* ----- tempos ----- */
  const rawTempos = midi.header.tempos
    .map((t) => ({ time: t.time ?? 0, bpm: t.bpm }))
    .sort((a, b) => a.time - b.time);
  const tempos: TempoEvent[] =
    rawTempos.length === 0
      ? [{ time: 0, bpm: 120 }]
      : rawTempos[0].time > 0.0001
      ? [{ time: 0, bpm: rawTempos[0].bpm }, ...rawTempos]
      : rawTempos;
  const bpm = Math.round(tempos[0].bpm);
  const bpmMin = Math.round(Math.min(...tempos.map((t) => t.bpm)));
  const bpmMax = Math.round(Math.max(...tempos.map((t) => t.bpm)));

  /* ----- time signatures ----- */
  const rawTS = midi.header.timeSignatures
    .map((t) => ({
      time: midi.header.ticksToSeconds(t.ticks),
      numerator: t.timeSignature[0],
      denominator: t.timeSignature[1],
    }))
    .sort((a, b) => a.time - b.time);
  const timeSignatures: TimeSignatureEvent[] =
    rawTS.length === 0
      ? [{ time: 0, numerator: 4, denominator: 4 }]
      : rawTS[0].time > 0.0001
      ? [{ time: 0, numerator: 4, denominator: 4 }, ...rawTS]
      : rawTS;

  /* ----- key signatures ----- */
  const keySignatures: KeySignatureEvent[] = midi.header.keySignatures
    .map((k) => ({
      time: midi.header.ticksToSeconds(k.ticks),
      key: k.key as string,
      scale: (k.scale as "major" | "minor") || "major",
    }))
    .sort((a, b) => a.time - b.time);

  /* ----- low-level pass for events @tonejs/midi does not expose ----- */
  const raw = midiFile.parseMidi(new Uint8Array(buffer));
  const markers: MarkerEvent[] = [];
  const channelEvents: RawChannelEvent[] = [];
  const textMeta: string[] = [];
  const texts: { time: number; text: string }[] = [];
  // Per-channel low-level events:
  const lowChannel: {
    programChanges: ProgramChange[];
    channelAftertouch: CCPoint[];
    // CC subset by controllerType:
    cc: Map<number, CCPoint[]>;
  }[] = Array.from({ length: 16 }, () => ({
    programChanges: [],
    channelAftertouch: [],
    cc: new Map(),
  }));

  // RPN state per channel for pitch bend range parsing
  const rpnState: {
    msb: number;
    lsb: number;
    dataMsb?: number;
  }[] = Array.from({ length: 16 }, () => ({ msb: 0x7f, lsb: 0x7f }));
  const bendRangeSemitones: number[] = Array.from(
    { length: 16 },
    () => 2
  );

  for (const trackEvents of raw.tracks) {
    let ticks = 0;
    for (const ev of trackEvents) {
      ticks += ev.deltaTime;
      const time = midi.header.ticksToSeconds(ticks);
      switch (ev.type) {
        case "marker":
          markers.push({ time, text: decodeText(ev.text), kind: "marker" });
          break;
        case "cuePoint":
          markers.push({ time, text: decodeText(ev.text), kind: "cuePoint" });
          break;
        case "lyrics":
          markers.push({ time, text: decodeText(ev.text), kind: "lyrics" });
          break;
        case "text":
          texts.push({ time, text: decodeText(ev.text) });
          break;
        case "copyrightNotice": {
          const text = decodeText(ev.text);
          if (text && !textMeta.includes(text)) textMeta.push(text);
          break;
        }
        case "programChange": {
          const ch = ev.channel ?? 0;
          lowChannel[ch].programChanges.push({
            time,
            program: ev.programNumber,
          });
          break;
        }
        case "pitchBend": {
          // midi-file reports -8192..8191; the wire format is 14-bit unsigned.
          const raw = clamp(0, ev.value + 8192, 16383);
          channelEvents.push({
            time,
            channel: ev.channel ?? 0,
            status: 0xe0,
            data1: raw & 0x7f,
            data2: raw >> 7,
          });
          break;
        }
        case "channelAftertouch": {
          const ch = ev.channel ?? 0;
          lowChannel[ch].channelAftertouch.push({
            time,
            value: ev.amount / 127,
          });
          break;
        }
        case "controller": {
          const ch = ev.channel ?? 0;
          const ct = ev.controllerType;
          const v = ev.value;
          channelEvents.push({ time, channel: ch, status: 0xb0, data1: ct, data2: v });
          const arr = lowChannel[ch].cc.get(ct) ?? [];
          arr.push({ time, value: v / 127 });
          lowChannel[ch].cc.set(ct, arr);
          // RPN parsing for bend range
          if (ct === 101) rpnState[ch].msb = v;
          else if (ct === 100) rpnState[ch].lsb = v;
          else if (ct === 6) {
            rpnState[ch].dataMsb = v;
            if (rpnState[ch].msb === 0 && rpnState[ch].lsb === 0) {
              bendRangeSemitones[ch] = v;
            }
          }
          break;
        }
      }
    }
  }
  markers.sort((a, b) => a.time - b.time);
  channelEvents.sort((a, b) => a.time - b.time);

  // Text events are either a chord chart or notes to the reader.
  texts.sort((a, b) => a.time - b.time);
  const chords = chordsFromText(texts);
  if (chords.length === 0) {
    for (const { text } of texts) {
      if (text.trim() && !textMeta.includes(text)) textMeta.push(text);
    }
  }
  const channels = channelControls(channelEvents, lowChannel);

  const sourceTracks = midi.tracks.filter((t) => t.notes.length > 0);
  const notes: NoteEvent[] = [];
  const tracksData: InternalTrackData[] = [];
  const tracks: TrackInfo[] = [];
  let minMidi = 127;
  let maxMidi = 0;
  const t = messages().midi;

  sourceTracks.forEach((track, index) => {
    const color = TRACK_COLORS[index % TRACK_COLORS.length];
    const channel = track.channel;
    const isPercussion = track.instrument.percussion;
    const program = track.instrument.number ?? 0;

    // Note on programs: we deliberately do NOT use the channel-scoped
    // programChanges here, because orchestral Format-1 files often have
    // multiple "tracks" sharing one channel.
    const lc = lowChannel[channel] ?? {
      programChanges: [],
      channelAftertouch: [],
      cc: new Map(),
    };
    const getCC = (n: number) => (lc.cc.get(n) ?? []).slice();
    const programChanges: ProgramChange[] = [{ time: 0, program }];
    const programs = [program];

    const pitchBends: BendPoint[] = track.pitchBends.map((p) => ({
      time: p.time,
      value: clamp(-1, p.value / 8192, 1),
    }));

    const pedalCC = getCC(64);
    tracksData.push({
      channel,
      programs,
      programChanges,
      volume: getCC(7),
      expression: getCC(11),
      pan: getCC(10),
      pedal: pedalCC,
      reverbSend: getCC(91),
      modulation: getCC(1),
      channelAftertouch: lc.channelAftertouch.slice(),
      pitchBends,
      bendRangeSemitones: bendRangeSemitones[channel] ?? 2,
    });

    const trackNotes: NoteEvent[] = track.notes.map((n) => ({
      trackIndex: index,
      midi: n.midi,
      time: n.time,
      duration: Math.max(0.05, n.duration),
      effectiveDuration: Math.max(0.05, n.duration),
      velocity: clamp(0.05, n.velocity, 1),
      program: programAtTime(programChanges, n.time),
    }));
    applySustainPedal(trackNotes, pedalCC);

    for (const note of trackNotes) {
      notes.push(note);
      if (note.midi < minMidi) minMidi = note.midi;
      if (note.midi > maxMidi) maxMidi = note.midi;
    }

    tracks.push({
      index,
      channel,
      name:
        decodeText(track.name ?? "").trim() ||
        (isPercussion ? t.drums : t.track(index + 1)),
      instrument: isPercussion
        ? t.drumsAndPercussion
        : prettyInstrumentName(program),
      family: isPercussion ? t.drums : instrumentFamily(program),
      isPercussion,
      noteCount: track.notes.length,
      color,
      programs,
      program,
    });
  });

  notes.sort((a, b) => a.time - b.time);

  if (minMidi > maxMidi) {
    minMidi = 48;
    maxMidi = 72;
  }

  let maxNoteDuration = 0;
  for (const n of notes) {
    if (n.duration > maxNoteDuration) maxNoteDuration = n.duration;
  }

  return {
    info: {
      name: fileName,
      duration: midi.duration,
      bpm,
      bpmMin,
      bpmMax,
      minMidi,
      maxMidi,
      maxNoteDuration,
      tracks,
      notes,
      tempos,
      timeSignatures,
      keySignatures,
      markers,
      textMeta,
      chords,
      channels,
    },
    tracksData,
    channelEvents,
  };
}

/**
 * Each channel's controllers, bends and pressure, for the piano roll's lanes.
 * Bends are in semitones: the range is followed through RPN 0/0 as it
 * changes, which is how the synth hears them.
 */
function channelControls(
  events: RawChannelEvent[],
  low: { channelAftertouch: CCPoint[] }[]
): ChannelControls[] {
  const out: ChannelControls[] = Array.from({ length: 16 }, (_, ch) => ({
    bend: [],
    cc: {},
    pressure: (low[ch]?.channelAftertouch ?? [])
      .map((p) => ({ time: p.time, value: Math.round(p.value * 127) }))
      .sort((a, b) => a.time - b.time),
  }));
  const range = Array.from({ length: 16 }, () => 2);
  // The parameter data entry goes to: an RPN (msb, lsb) or an NRPN.
  const param = Array.from({ length: 16 }, () => ({ rpn: true, msb: 127, lsb: 127 }));
  for (const e of events) {
    const ch = e.channel & 15;
    if (e.status === 0xe0) {
      const raw = ((e.data2 << 7) | e.data1) - 8192;
      out[ch].bend.push({ time: e.time, value: (raw / 8192) * range[ch] });
      continue;
    }
    if (e.status !== 0xb0) continue;
    (out[ch].cc[e.data1] ??= []).push({ time: e.time, value: e.data2 });
    const p = param[ch];
    if (e.data1 === 101 || e.data1 === 100) {
      if (!p.rpn) Object.assign(p, { rpn: true, msb: 127, lsb: 127 });
      if (e.data1 === 101) p.msb = e.data2;
      else p.lsb = e.data2;
    } else if (e.data1 === 99 || e.data1 === 98) {
      if (p.rpn) Object.assign(p, { rpn: false, msb: 127, lsb: 127 });
      if (e.data1 === 99) p.msb = e.data2;
      else p.lsb = e.data2;
    } else if (p.rpn && p.msb === 0 && p.lsb === 0) {
      if (e.data1 === 6) range[ch] = e.data2;
      else if (e.data1 === 38) range[ch] = Math.floor(range[ch]) + e.data2 / 100;
    }
  }
  return out;
}

/** What the player drives: the native (Rust) engine. */
export interface PlaybackEngine {
  state: PlayerState;
  duration: number;
  onState?: (s: PlayerState) => void;
  onTick?: (position: number) => void;
  onEnd?: () => void;
  onTrackProgramChanged?: (trackIndex: number, program: number) => void;
  /**
   * The song loaded, but the default SoundFont couldn't be, so tracks that use
   * it are silent.
   */
  onSoundsMissing?: () => void;
  load(buffer: ArrayBuffer, fileName: string): Promise<SongInfo>;
  play(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  seek(time: number): Promise<void>;
  setMasterVolume(value: number): void;
  setTrackMuted(index: number, muted: boolean): void;
  /** A track's fader, as a linear gain (1 = as written). */
  setTrackGain(index: number, gain: number): void;
  setTrackProgram(trackIndex: number, program: number): Promise<void>;
  position(): number;
  dispose(): void;
}

function programAtTime(
  changes: ProgramChange[],
  time: number
): number {
  let p = changes[0]?.program ?? 0;
  for (const c of changes) {
    if (c.time <= time + 0.0001) p = c.program;
    else break;
  }
  return p;
}

/**
 * Extends a note's `effectiveDuration` whenever the sustain pedal (CC64) is
 * held past the note's natural noteOff.
 */
function applySustainPedal(notes: NoteEvent[], pedal: CCPoint[]) {
  if (pedal.length === 0) return;
  const transitions: { time: number; on: boolean }[] = [];
  let prevOn = false;
  for (const p of pedal) {
    const on = p.value >= 0.5;
    if (on !== prevOn) {
      transitions.push({ time: p.time, on });
      prevOn = on;
    }
  }
  for (const note of notes) {
    const naturalEnd = note.time + note.duration;
    let pedalDown = false;
    let nextRelease = -1;
    for (const tr of transitions) {
      if (tr.time <= naturalEnd + 0.001) {
        pedalDown = tr.on;
      } else {
        if (pedalDown && !tr.on) {
          nextRelease = tr.time;
          break;
        } else if (!pedalDown) {
          break;
        }
      }
    }
    if (pedalDown && nextRelease > naturalEnd) {
      note.effectiveDuration = nextRelease - note.time;
    }
  }
}


export function keySignatureLabel(k: KeySignatureEvent): string {
  const name = k.key || "C";
  return `${name} ${k.scale === "major" ? "Major" : "Minor"}`;
}

export { KEY_NAMES };
