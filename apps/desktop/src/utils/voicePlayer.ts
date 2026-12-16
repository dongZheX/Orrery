import { api, isTauriRuntime } from "../api";
import type { CompanionVoiceConfig, TtsSynthesizeResult } from "../types";

export const DEFAULT_COMPANION_VOICE: CompanionVoiceConfig = {
  enabled: false,
  auto_speak_replies: false,
  realtime_stream_speech: true,
  auto_speak_proactive: false,
  lip_sync_enabled: true,
  tts_provider: "edge_free",
  tts_voice: "zh-CN-XiaoyiNeural",
  tts_style: "auto",
  tts_rate: 1.0,
  tts_pitch: 0,
  tts_base_url: "",
  tts_api_key: "",
  tts_model: "",
  tts_extra_id: "",
  stt_provider: "macos_native",
  stt_language: "zh-CN",
  stt_base_url: "",
  stt_api_key: "",
  stt_model: "whisper-1",
  stt_auto_send: false,
};

export function resolveVoiceConfig(
  raw?: Partial<CompanionVoiceConfig> | null
): CompanionVoiceConfig {
  return {
    ...DEFAULT_COMPANION_VOICE,
    ...(raw ?? {}),
  };
}

// =========================================================================
// Live Lip-Sync Level Bus (zero React re-renders for 60fps Three.js VRM)
// =========================================================================

let currentVoiceLevel = 0;
let currentSpeakingId: string | null = null;
const levelListeners = new Set<(level: number) => void>();
const speakingListeners = new Set<(speakingId: string | null) => void>();

function emitVoiceLevel(level: number): void {
  currentVoiceLevel = level;
  for (const fn of levelListeners) {
    fn(level);
  }
}

function emitSpeakingId(id: string | null): void {
  if (currentSpeakingId === id) return;
  currentSpeakingId = id;
  for (const fn of speakingListeners) {
    fn(id);
  }
}

export function getVoiceLevel(): number {
  return currentVoiceLevel;
}

export function getSpeakingMessageId(): string | null {
  return currentSpeakingId;
}

export function subscribeVoiceLevel(fn: (level: number) => void): () => void {
  levelListeners.add(fn);
  fn(currentVoiceLevel);
  return () => {
    levelListeners.delete(fn);
  };
}

export function subscribeVoiceSpeaking(
  fn: (speakingId: string | null) => void
): () => void {
  speakingListeners.add(fn);
  fn(currentSpeakingId);
  return () => {
    speakingListeners.delete(fn);
  };
}

// =========================================================================
// WebAudio TTS Playback + Real-Time Amplitude Analysis
// =========================================================================

let sharedAudioCtx: AudioContext | null = null;
let activeSource: AudioBufferSourceNode | null = null;
let activeHtmlAudio: HTMLAudioElement | null = null;
let activeRafId: number | null = null;
let playbackSeq = 0;

function getAudioContext(): AudioContext {
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    sharedAudioCtx = new AudioCtxCtor();
  }
  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
}

export function stopCompanionSpeech(): void {
  playbackSeq += 1;
  if (streamTurnId) {
    mutedTurnId = streamTurnId;
  }
  resetInternalStreamQueue();
  if (activeRafId !== null) {
    cancelAnimationFrame(activeRafId);
    activeRafId = null;
  }
  if (activeSource) {
    try {
      activeSource.onended = null;
      activeSource.stop();
      activeSource.disconnect();
    } catch {
      // already stopped
    }
    activeSource = null;
  }
  if (activeHtmlAudio) {
    try {
      activeHtmlAudio.pause();
      activeHtmlAudio.src = "";
    } catch {
      // ignore
    }
    activeHtmlAudio = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
  emitVoiceLevel(0);
  emitSpeakingId(null);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function playAudioBase64WithLipSync(
  audioBase64: string,
  mimeType: string,
  speakingId: string,
  lipSyncEnabled: boolean,
  seq: number
): Promise<void> {
  if (seq !== playbackSeq) return;

  try {
    const ctx = getAudioContext();
    const rawBuf = base64ToArrayBuffer(audioBase64);
    const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
    if (seq !== playbackSeq) return;

    const source = ctx.createBufferSource();
    source.buffer = decoded;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.55;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    activeSource = source;
    emitSpeakingId(speakingId);

    const data = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (seq !== playbackSeq || activeSource !== source) {
        emitVoiceLevel(0);
        return;
      }
      if (lipSyncEnabled) {
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const norm = (data[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / data.length);
        const mouthOpen = Math.min(1, Math.max(0, (rms - 0.015) * 4.6));
        emitVoiceLevel(mouthOpen);
      } else {
        emitVoiceLevel(0);
      }
      activeRafId = requestAnimationFrame(tick);
    };

    await new Promise<void>((resolve) => {
      source.onended = () => {
        if (seq === playbackSeq) {
          if (activeRafId !== null) {
            cancelAnimationFrame(activeRafId);
            activeRafId = null;
          }
          activeSource = null;
          emitVoiceLevel(0);
          emitSpeakingId(null);
        }
        resolve();
      };
      source.start(0);
      if (lipSyncEnabled) {
        activeRafId = requestAnimationFrame(tick);
      }
    });
    return;
  } catch {
    if (seq !== playbackSeq) return;
    // Fallback to HTMLAudioElement if WebAudio decode fails for a container codec
    const dataUrl = `data:${mimeType || "audio/mpeg"};base64,${audioBase64}`;
    const audio = new Audio(dataUrl);
    activeHtmlAudio = audio;
    emitSpeakingId(speakingId);
    const startTs = performance.now();
    const fakeTick = () => {
      if (seq !== playbackSeq || activeHtmlAudio !== audio || audio.paused) {
        emitVoiceLevel(0);
        return;
      }
      if (lipSyncEnabled) {
        const t = (performance.now() - startTs) * 0.015;
        const level = Math.max(
          0,
          Math.sin(t) * 0.35 + Math.sin(t * 2.3) * 0.25 + 0.35
        );
        emitVoiceLevel(level);
      }
      activeRafId = requestAnimationFrame(fakeTick);
    };

    await new Promise<void>((resolve) => {
      const cleanup = () => {
        if (seq === playbackSeq) {
          if (activeRafId !== null) {
            cancelAnimationFrame(activeRafId);
            activeRafId = null;
          }
          activeHtmlAudio = null;
          emitVoiceLevel(0);
          emitSpeakingId(null);
        }
        resolve();
      };
      audio.onended = cleanup;
      audio.onerror = cleanup;
      void audio.play().catch(cleanup);
      if (lipSyncEnabled) {
        activeRafId = requestAnimationFrame(fakeTick);
      }
    });
  }
}

export async function speakCompanionText(params: {
  text: string;
  speakingId?: string;
  emotion?: string | null;
  voiceConfig?: Partial<CompanionVoiceConfig> | null;
}): Promise<TtsSynthesizeResult | null> {
  const trimmed = params.text.trim();
  if (!trimmed) return null;

  stopCompanionSpeech();
  mutedTurnId = null;
  const seq = playbackSeq;
  const speakingId = params.speakingId || `tts-${seq}`;
  const cfg = resolveVoiceConfig(params.voiceConfig);

  if (!isTauriRuntime()) {
    // Browser preview fallback
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const utter = new SpeechSynthesisUtterance(trimmed.slice(0, 600));
      utter.lang = "zh-CN";
      utter.rate = cfg.tts_rate;
      emitSpeakingId(speakingId);
      utter.onend = () => {
        if (seq === playbackSeq) {
          emitVoiceLevel(0);
          emitSpeakingId(null);
        }
      };
      window.speechSynthesis.speak(utter);
    }
    return null;
  }

  emitSpeakingId(speakingId);
  try {
    const res = await api.synthesizeVoice({
      text: trimmed,
      emotion: params.emotion ?? null,
      overrideConfig: params.voiceConfig ? cfg : null,
    });
    if (seq !== playbackSeq) return null;
    await playAudioBase64WithLipSync(
      res.audio_base64,
      res.mime_type,
      speakingId,
      cfg.lip_sync_enabled,
      seq
    );
    return res;
  } catch (err) {
    if (seq === playbackSeq) {
      emitVoiceLevel(0);
      emitSpeakingId(null);
    }
    throw err;
  }
}

// =========================================================================
// Real-Time Sentence-by-Sentence Streaming Speech Queue (Low-Latency Live Talk)
// =========================================================================

interface QueuedSpeechItem {
  seq: number;
  speakingId: string;
  lipSyncEnabled: boolean;
  fetchPromise: Promise<TtsSynthesizeResult | null>;
}

let streamTurnId: string | null = null;
let mutedTurnId: string | null = null;
let streamSeq = 0;
let streamBuffer = "";
let streamInCodeFence = false;
let streamSentencesQueued = 0;
let streamQueue: QueuedSpeechItem[] = [];
let streamDraining = false;

function resetInternalStreamQueue(): void {
  streamTurnId = null;
  streamBuffer = "";
  streamInCodeFence = false;
  streamSentencesQueued = 0;
  streamQueue = [];
  streamDraining = false;
}

export function isStreamingSpeechActiveFor(turnId: string): boolean {
  return streamTurnId === turnId && streamSentencesQueued > 0;
}

function popReadyStreamSentences(forceFlush: boolean): string[] {
  const out: string[] = [];
  // Strip fenced code blocks incrementally
  while (true) {
    const fenceIdx = streamBuffer.indexOf("```");
    if (fenceIdx === -1) break;
    if (!streamInCodeFence) {
      const before = streamBuffer.slice(0, fenceIdx).trim();
      if (before) out.push(before);
      streamBuffer = streamBuffer.slice(fenceIdx + 3);
      streamInCodeFence = true;
    } else {
      streamBuffer = streamBuffer.slice(fenceIdx + 3);
      streamInCodeFence = false;
    }
  }
  if (streamInCodeFence) {
    return out;
  }

  // Extract natural sentence chunks for fast first-audio playback
  const strongBreaks = new Set(["。", "！", "？", "!", "?", "\n", "；", ";"]);
  const softBreaks = new Set(["，", ",", "、", "～", "~"]);
  while (streamBuffer.length > 0) {
    let splitIdx = -1;
    const minStrong = streamSentencesQueued === 0 ? 6 : 10;
    const minSoft = streamSentencesQueued === 0 ? 18 : 34;

    for (let i = 0; i < streamBuffer.length; i++) {
      const ch = streamBuffer[i];
      if (strongBreaks.has(ch) && i + 1 >= minStrong) {
        splitIdx = i + 1;
        break;
      }
      if (softBreaks.has(ch) && i + 1 >= minSoft) {
        splitIdx = i + 1;
        break;
      }
      if (i >= 72) {
        splitIdx = i;
        break;
      }
    }

    if (splitIdx === -1) {
      if (forceFlush && streamBuffer.trim().length > 0) {
        out.push(streamBuffer.trim());
        streamBuffer = "";
      }
      break;
    }
    const piece = streamBuffer.slice(0, splitIdx).trim();
    streamBuffer = streamBuffer.slice(splitIdx);
    if (piece.length > 0) {
      out.push(piece);
    }
  }
  return out;
}

async function drainStreamingSpeechQueue(): Promise<void> {
  if (streamDraining) return;
  streamDraining = true;
  try {
    while (streamQueue.length > 0) {
      const item = streamQueue.shift()!;
      if (item.seq !== playbackSeq) {
        break;
      }
      const res = await item.fetchPromise;
      if (!res || item.seq !== playbackSeq) {
        continue;
      }
      await playAudioBase64WithLipSync(
        res.audio_base64,
        res.mime_type,
        item.speakingId,
        item.lipSyncEnabled,
        item.seq
      );
    }
  } finally {
    streamDraining = false;
  }
}

function enqueueStreamSentence(
  sentence: string,
  opts: {
    turnId: string;
    emotion?: string | null;
    voiceConfig?: Partial<CompanionVoiceConfig> | null;
  }
): void {
  const cleaned = sentence.replace(/[*_`#>]/g, "").trim();
  if (!cleaned || !isTauriRuntime()) return;
  if (streamSentencesQueued >= 24) return; // Cap per-turn runaway length

  const cfg = resolveVoiceConfig(opts.voiceConfig);
  const mySeq = streamSeq;
  streamSentencesQueued += 1;

  // Kick off TTS synthesis immediately in parallel while earlier sentence plays!
  const fetchPromise = api
    .synthesizeVoice({
      text: cleaned,
      emotion: opts.emotion ?? null,
      overrideConfig: opts.voiceConfig ? cfg : null,
    })
    .catch(() => null);

  streamQueue.push({
    seq: mySeq,
    speakingId: opts.turnId,
    lipSyncEnabled: cfg.lip_sync_enabled,
    fetchPromise,
  });
  void drainStreamingSpeechQueue();
}

export function pushStreamingSpeechDelta(
  delta: string,
  opts: {
    turnId: string;
    emotion?: string | null;
    voiceConfig?: Partial<CompanionVoiceConfig> | null;
  }
): void {
  if (!delta) return;
  if (mutedTurnId === opts.turnId) return;
  if (streamTurnId !== opts.turnId) {
    stopCompanionSpeech();
    mutedTurnId = null;
    streamTurnId = opts.turnId;
    streamSeq = playbackSeq;
  }
  streamBuffer += delta;
  const sentences = popReadyStreamSentences(false);
  for (const s of sentences) {
    enqueueStreamSentence(s, opts);
  }
}

export function flushStreamingSpeech(opts: {
  turnId: string;
  emotion?: string | null;
  voiceConfig?: Partial<CompanionVoiceConfig> | null;
}): void {
  if (mutedTurnId === opts.turnId) return;
  if (streamTurnId !== opts.turnId) return;
  const sentences = popReadyStreamSentences(true);
  for (const s of sentences) {
    enqueueStreamSentence(s, opts);
  }
}

// =========================================================================
// Microphone Voice Capture -> 16kHz Mono PCM WAV (Works on 100% of STT Engines)
// =========================================================================

export interface VoiceRecorderHandle {
  mode: "native_macos" | "web_speech" | "audio_wav";
  stop: () => Promise<string>;
  cancel: () => void;
}

function downsampleTo16k(
  samples: Float32Array,
  inputRate: number
): Int16Array {
  const targetRate = 16000;
  if (inputRate <= targetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.floor(samples.length / ratio);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += samples[j];
      count++;
    }
    const avg = count > 0 ? sum / count : 0;
    const clamped = Math.max(-1, Math.min(1, avg));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

function encodePcm16WavBase64(pcm: Int16Array, sampleRate = 16000): string {
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(off + i, s.charCodeAt(i));
    }
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(offset, pcm[i], true);
    offset += 2;
  }
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string }; isFinal?: boolean }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export async function startVoiceRecording(
  voiceConfig?: Partial<CompanionVoiceConfig> | null,
  onPartial?: (text: string) => void
): Promise<VoiceRecorderHandle> {
  const cfg = resolveVoiceConfig(voiceConfig);

  // Mode 0 (Preferred on macOS Tauri desktop): Native AVAudioRecorder + in-process Speech.framework / Whisper
  // Completely bypasses WKWebView custom-scheme getUserMedia blocks!
  if (isTauriRuntime()) {
    await api.companionMicStart(voiceConfig ? cfg : null);
    let stopped = false;
    return {
      mode: "native_macos",
      stop: async () => {
        if (stopped) return "";
        stopped = true;
        const res = await api.companionMicStopAndTranscribe(
          voiceConfig ? cfg : null
        );
        return (res.text || "").trim();
      },
      cancel: () => {
        if (stopped) return;
        stopped = true;
        void api.companionMicCancel().catch(() => {});
      },
    };
  }

  // Mode A: Browser real-time SpeechRecognition when explicitly chosen & supported
  if (cfg.stt_provider === "web_speech") {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const RecCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (RecCtor) {
      const rec = new RecCtor();
      rec.lang = cfg.stt_language || "zh-CN";
      rec.continuous = true;
      rec.interimResults = true;
      let latestText = "";
      let endedResolve: ((text: string) => void) | null = null;
      let recEnded = false;

      rec.onresult = (ev) => {
        const parts: string[] = [];
        for (let i = 0; i < ev.results.length; i++) {
          const t = ev.results[i]?.[0]?.transcript;
          if (t) parts.push(t);
        }
        latestText = parts.join("").trim();
        if (latestText) onPartial?.(latestText);
      };
      rec.onerror = () => {
        recEnded = true;
        endedResolve?.(latestText);
      };
      rec.onend = () => {
        recEnded = true;
        endedResolve?.(latestText);
      };
      rec.start();

      return {
        mode: "web_speech",
        stop: () =>
          new Promise<string>((resolve) => {
            if (recEnded) {
              resolve(latestText);
              return;
            }
            endedResolve = resolve;
            try {
              rec.stop();
            } catch {
              resolve(latestText);
            }
            window.setTimeout(() => resolve(latestText), 1200);
          }),
        cancel: () => {
          try {
            rec.abort();
          } catch {
            // ignore
          }
        },
      };
    }
  }

  // Mode B: Universal 16kHz PCM WAV capture -> Backend STT (macOS Speech / Local Whisper / OpenAI/Groq/SiliconFlow)
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("当前环境不支持麦克风录音，请检查 macOS 麦克风权限");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new AudioCtxCtor();
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let totalSamples = 0;

  processor.onaudioprocess = (ev) => {
    const ch0 = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(ch0.length);
    copy.set(ch0);
    chunks.push(copy);
    totalSamples += copy.length;
  };

  source.connect(processor);
  processor.connect(ctx.destination);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      processor.disconnect();
      source.disconnect();
    } catch {
      // ignore
    }
    for (const track of stream.getTracks()) {
      track.stop();
    }
    void ctx.close().catch(() => {});
  };

  return {
    mode: "audio_wav",
    stop: async () => {
      const sampleRate = ctx.sampleRate || 48000;
      cleanup();
      if (totalSamples < 400) {
        return "";
      }
      const merged = new Float32Array(totalSamples);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      const pcm16 = downsampleTo16k(merged, sampleRate);
      const wavB64 = encodePcm16WavBase64(pcm16, 16000);
      if (!isTauriRuntime()) {
        return "";
      }
      const res = await api.transcribeVoice({
        audioBase64: wavB64,
        mimeType: "audio/wav",
        overrideConfig: voiceConfig ? cfg : null,
      });
      return res.text.trim();
    },
    cancel: () => {
      cleanup();
    },
  };
}
