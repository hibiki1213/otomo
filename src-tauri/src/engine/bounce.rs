//! Audio out of the app: the open song rendered to a WAV or MP3 file.
//!
//! The render thread plays the song from the start as fast as it can into
//! memory instead of to the speakers, through the same instruments, mixer
//! levels and venue as playback — so the file sounds the way the song sounds
//! in the app. Live playback pauses for those seconds and resumes where it
//! was. Encoding happens afterwards, off the audio thread.
//!
//! Stems (one file per instrument) are separate renders with one track each.
//! So they line up in a DAW or game engine, each is given a fixed length —
//! that of the mix of the same tracks — instead of being trimmed to its own
//! last sound.

use std::sync::atomic::Ordering;
use std::sync::mpsc::{channel, Sender};

use serde::Deserialize;
use tauri::State;

use super::{Command, EngineHandle, Renderer, BLOCK};
use crate::i18n::tr;

/// What the render thread is asked to make.
pub struct Job {
    /// Per track: play it (true) or leave it out. `None` = every track.
    include: Option<Vec<bool>>,
    /// Exactly this many frames, silence-padded or cut; `None` = until the
    /// tail dies away, trailing silence trimmed.
    length: Option<usize>,
    done: Sender<Result<Vec<f32>, String>>,
}

/// After the last note, keep going while reverb and release tails ring …
const TAIL_MAX_SECONDS: f32 = 12.0;
/// … until the output has stayed below -80 dBFS this long.
const QUIET_SECONDS: f32 = 0.3;
const QUIET_LEVEL: f32 = 1e-4;

impl Job {
    pub fn new(include: Option<Vec<bool>>, length: Option<usize>, done: Sender<Result<Vec<f32>, String>>) -> Self {
        Self { include, length, done }
    }
}

impl Renderer {
    /// Render the loaded song from its start into interleaved stereo, then put
    /// playback back as it was.
    pub(super) fn bounce(&mut self, job: Job) {
        let result = self.render_offline(job.include.as_deref(), job.length);
        let _ = job.done.send(result);
    }

    fn render_offline(&mut self, include: Option<&[bool]>, length: Option<usize>) -> Result<Vec<f32>, String> {
        let shared = self.shared.clone();
        let resume_at = shared.audible_position();
        let was_playing = self.player.playing;
        let muted: Vec<bool> = self.player.tracks.iter().map(|t| t.muted).collect();
        let master = self.master_volume;

        // The device keeps pulling while the ring buffer runs dry; that is
        // silence, not dropouts.
        shared.playing.store(false, Ordering::Relaxed);
        let p = &mut self.player;
        p.release_all();
        if let Some(include) = include {
            for t in 0..muted.len() {
                p.set_muted(t, !include.get(t).copied().unwrap_or(false));
            }
        }
        // A file is made at full level; the volume slider is for listening.
        self.master_volume = 1.0;
        self.limiter_gain = 1.0;
        p.seek(0);
        p.playing = true;
        self.spatial.reset();
        self.flush();

        let sample_rate = (BLOCK as f32 / self.block_seconds).round();
        let duration = self.player.song.duration.max(1);
        let quiet_blocks = (QUIET_SECONDS * sample_rate / BLOCK as f32).ceil() as usize;
        let tail_max = (TAIL_MAX_SECONDS * sample_rate) as usize;
        let mut out: Vec<f32> = Vec::with_capacity(length.unwrap_or(duration as usize + tail_max / 4) * 2);
        let mut first = true;
        let (mut tail, mut quiet) = (0usize, 0usize);
        let result = loop {
            if shared.bounce_cancel.load(Ordering::Relaxed) {
                break Err("cancelled".to_string());
            }
            self.next_block();
            // The limiter looks one block ahead, so the first block out is
            // the empty one it started with.
            if first {
                first = false;
                continue;
            }
            let [l, r] = &self.out;
            out.extend(l.iter().zip(r.iter()).flat_map(|(a, b)| [*a, *b]));
            let done = match length {
                Some(len) => out.len() as f32 / 2.0 / len.max(1) as f32,
                None => self.player.position as f32 / duration as f32,
            };
            shared.bounce_progress.store((done.min(1.0) * 10_000.0) as u32, Ordering::Relaxed);

            if let Some(len) = length {
                if out.len() >= len * 2 {
                    break Ok(());
                }
            } else if self.player.ended {
                tail += BLOCK;
                let peak = l.iter().chain(r.iter()).fold(0f32, |m, v| m.max(v.abs()));
                quiet = if peak < QUIET_LEVEL { quiet + 1 } else { 0 };
                if quiet >= quiet_blocks || tail >= tail_max {
                    break Ok(());
                }
            }
        };

        // Playback as it was: the same tracks, level and place.
        let p = &mut self.player;
        p.release_all();
        for (t, m) in muted.iter().enumerate() {
            p.set_muted(t, *m);
        }
        self.master_volume = master;
        self.limiter_gain = 1.0;
        p.seek(resume_at);
        p.playing = was_playing;
        self.spatial.reset();
        self.flush();
        self.publish();
        shared.bounce_progress.store(10_000, Ordering::Relaxed);

        result?;
        if let Some(len) = length {
            out.resize(len * 2, 0.0);
            return Ok(out);
        }
        // The silence the tail ended on.
        let end = out
            .chunks_exact(2)
            .rposition(|f| f[0].abs() >= QUIET_LEVEL || f[1].abs() >= QUIET_LEVEL)
            .map_or(0, |i| i + 1);
        out.truncate(end * 2);
        if out.is_empty() {
            return Err(tr!("この曲には鳴る音がありません", "This song makes no sound"));
        }
        Ok(out)
    }
}

/* ---------- encoders ---------- */

/// 24-bit PCM: what DAWs, video editors and game engines all take.
pub(super) fn wav(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 3) as u32;
    let mut b = Vec::with_capacity(44 + data_len as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data_len).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes()); // PCM
    b.extend_from_slice(&2u16.to_le_bytes()); // stereo
    b.extend_from_slice(&sample_rate.to_le_bytes());
    b.extend_from_slice(&(sample_rate * 2 * 3).to_le_bytes());
    b.extend_from_slice(&(2u16 * 3).to_le_bytes());
    b.extend_from_slice(&24u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data_len.to_le_bytes());
    for v in samples {
        let s = (v.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32;
        b.extend_from_slice(&s.to_le_bytes()[..3]);
    }
    b
}

const MP3_KBPS: u32 = 256;

pub(super) fn mp3(samples: &[f32], sample_rate: u32) -> Result<Vec<u8>, String> {
    // MP3 has a fixed set of rates; an interface running at 88.2 or 96 kHz is
    // brought down to the nearest.
    let (samples, rate) = match sample_rate {
        32_000 | 44_100 | 48_000 => (std::borrow::Cow::Borrowed(samples), sample_rate),
        r => {
            let to = if r % 44_100 == 0 { 44_100 } else { 48_000 };
            (std::borrow::Cow::Owned(resample(samples, r, to)), to)
        }
    };
    let failed = |e: rusty_mp3::Error| tr!("MP3 に変換できませんでした: {e:?}", "Couldn't encode the MP3: {e:?}");
    let mut enc = rusty_mp3::Mp3Encoder::new(rusty_mp3::Mp3EncoderConfig { bitrate_kbps: MP3_KBPS, vbr_quality: None });
    enc.push_pcm_f32(&samples, 2, rate).map_err(failed)?;
    enc.finish();
    let mut out = Vec::with_capacity(samples.len() / 2 * MP3_KBPS as usize / 8 / rate as usize * 1000 + 4096);
    loop {
        match enc.next_packet() {
            Ok(packet) => out.extend_from_slice(&packet),
            Err(rusty_mp3::Error::Eof) => break,
            Err(e) => return Err(failed(e)),
        }
    }
    Ok(out)
}

/// Windowed-sinc rate conversion of interleaved stereo; only used for MP3 at
/// rates it cannot carry, where a few seconds of work once is fine.
fn resample(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
    const TAPS: isize = 24;
    let frames = samples.len() / 2;
    let ratio = f64::from(from) / f64::from(to);
    let cutoff = (1.0 / ratio).min(1.0) * 0.95;
    let out_frames = (frames as f64 / ratio) as usize;
    let mut out = Vec::with_capacity(out_frames * 2);
    for n in 0..out_frames {
        let t = n as f64 * ratio;
        let centre = t.floor() as isize;
        let (mut l, mut r, mut norm) = (0.0f64, 0.0f64, 0.0f64);
        for k in -TAPS..=TAPS {
            let i = centre + k;
            if i < 0 || i as usize >= frames {
                continue;
            }
            let x = (i as f64 - t) * cutoff;
            let sinc = if x.abs() < 1e-9 { 1.0 } else { (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x) };
            let w = 0.5 + 0.5 * (std::f64::consts::PI * (i as f64 - t) / (TAPS as f64 + 1.0)).cos();
            let g = sinc * w;
            l += f64::from(samples[i as usize * 2]) * g;
            r += f64::from(samples[i as usize * 2 + 1]) * g;
            norm += g;
        }
        let norm = if norm.abs() < 1e-9 { 1.0 } else { norm };
        out.push((l / norm) as f32);
        out.push((r / norm) as f32);
    }
    out
}

/* ---------- commands ---------- */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BounceRequest {
    /// Where to save; `None` renders only to learn the length.
    #[serde(default)]
    path: Option<String>,
    /// "wav" or "mp3".
    format: String,
    /// Tracks to include, as the player numbers them; `None` = all.
    #[serde(default)]
    tracks: Option<Vec<usize>>,
    /// A fixed length in frames (see [`Job`]): stems get the mix's.
    #[serde(default)]
    length_frames: Option<usize>,
}

/// Render the open song and save it. Resolves with the length in frames once
/// the file is written; "cancelled" if [`engine_bounce_cancel`] stopped it.
#[tauri::command]
pub async fn engine_bounce(handle: State<'_, EngineHandle>, request: BounceRequest) -> Result<usize, String> {
    let BounceRequest { path, format, tracks, length_frames } = request;
    if format != "wav" && format != "mp3" {
        return Err(format!("unknown audio format {format}"));
    }
    let include = tracks.map(|list| {
        let mut v = vec![false; super::MAX_TRACKS];
        for t in list {
            if let Some(slot) = v.get_mut(t) {
                *slot = true;
            }
        }
        v
    });
    handle.shared.bounce_cancel.store(false, Ordering::Relaxed);
    handle.shared.bounce_progress.store(0, Ordering::Relaxed);
    let (tx, rx) = channel();
    handle.send(Command::Bounce(Box::new(Job::new(include, length_frames, tx))))?;
    let sample_rate = handle.sample_rate;
    tauri::async_runtime::spawn_blocking(move || {
        let audio = rx.recv().map_err(|_| "audio thread stopped".to_string())??;
        let frames = audio.len() / 2;
        let Some(path) = path else { return Ok(frames) };
        let bytes = if format == "wav" { wav(&audio, sample_rate) } else { mp3(&audio, sample_rate)? };
        std::fs::write(&path, bytes).map_err(|e| tr!("{path} に保存できませんでした: {e}", "Couldn't save {path}: {e}"))?;
        Ok(frames)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How far the render has got, 0–1 (1 while the file is being encoded).
#[tauri::command]
pub fn engine_bounce_progress(handle: State<'_, EngineHandle>) -> f32 {
    handle.shared.bounce_progress.load(Ordering::Relaxed) as f32 / 10_000.0
}

#[tauri::command]
pub fn engine_bounce_cancel(handle: State<'_, EngineHandle>) {
    handle.shared.bounce_cancel.store(true, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_and_length() {
        let b = wav(&[0.0, 0.5, -1.0, 1.0], 48_000);
        assert_eq!(&b[..4], b"RIFF");
        assert_eq!(b.len(), 44 + 4 * 3);
        assert_eq!(u32::from_le_bytes(b[24..28].try_into().unwrap()), 48_000);
        // -1.0 → -8388607 in 24-bit little-endian.
        assert_eq!(&b[44 + 6..44 + 9], &(-8_388_607i32).to_le_bytes()[..3]);
    }

    #[test]
    fn mp3_frames_start_with_sync() {
        let tone: Vec<f32> = (0..48_000)
            .flat_map(|i| {
                let v = (i as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin() * 0.5;
                [v, v]
            })
            .collect();
        let b = mp3(&tone, 48_000).unwrap();
        assert!(b.len() > 10_000, "{} bytes", b.len());
        assert_eq!(b[0], 0xFF);
        assert_eq!(b[1] & 0xE0, 0xE0);
    }

    #[test]
    fn resample_halves_length() {
        let x = vec![0.25f32; 2 * 9_600];
        let y = resample(&x, 96_000, 48_000);
        assert_eq!(y.len(), 2 * 4_800);
        assert!((y[2_000] - 0.25).abs() < 1e-3);
    }
}
