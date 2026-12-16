import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Mic,
  Sparkles,
  Square,
  Volume2,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type {
  CompanionSttProvider,
  CompanionTtsProvider,
  CompanionVoiceConfig,
  CompanionVoiceStyle,
  PetEmotion,
  PetSpecies,
  VoiceCapabilities,
} from "../types";
import {
  resolveVoiceConfig,
  speakCompanionText,
  startVoiceRecording,
  stopCompanionSpeech,
  subscribeVoiceSpeaking,
  type VoiceRecorderHandle,
} from "../utils/voicePlayer";

interface CompanionVoicePanelProps {
  voice: CompanionVoiceConfig;
  species: PetSpecies;
  emotion: PetEmotion;
  petName: string;
  onChange: (next: CompanionVoiceConfig) => void;
  onNotice?: (msg: string, isError?: boolean) => void;
}

interface TtsProviderOption {
  id: CompanionTtsProvider;
  label: string;
  tier: "free" | "paid";
  badge: string;
  hint: string;
  defaultVoice: string;
  defaultBaseUrl: string;
  defaultModel: string;
}

const VOICE_STYLES: {
  id: CompanionVoiceStyle;
  label: string;
  desc: string;
  sample: (name: string) => string;
}[] = [
  {
    id: "auto",
    label: "跟随性格自动",
    desc: "随实时情绪与性格自动切换语调",
    sample: (n) =>
      `嗨，我是${n}。今天工作顺不顺利呀？有事随时叫我就好，我一直在呢。`,
  },
  {
    id: "sweet_gf",
    label: "甜美粘人",
    desc: "温柔亲昵、软糯尾音",
    sample: (n) =>
      `呀，你终于来找${n}啦！别光顾着盯屏幕了，先喝口水休息两分钟嘛，好不好？`,
  },
  {
    id: "tsundere",
    label: "傲娇拌嘴",
    desc: "利落俏皮、口硬心软",
    sample: () =>
      `哼，才不是特意调整声音给你听的呢！不过……你要是真喜欢的话，以后就这么跟你说话好啦。`,
  },
  {
    id: "energetic",
    label: "元气活泼",
    desc: "清亮轻快、活力满满",
    sample: (n) =>
      `冲呀冲呀！我是元气满满的${n}，今天有什么大计划，我们一起轻松搞定它！`,
  },
  {
    id: "gentle_heal",
    label: "温柔治愈",
    desc: "舒缓慢调、安抚放松",
    sample: () =>
      `辛苦啦，先深呼吸一下吧。没关系的，慢慢来，剩下的事情我陪你一点点理顺就好。`,
  },
  {
    id: "cool_senior",
    label: "清冷磁性",
    desc: "沉稳克制、低沉护短",
    sample: (n) =>
      `别慌，有${n}在。把问题交给我分析，你先歇会儿，剩下的我来收尾。`,
  },
  {
    id: "playful",
    label: "俏皮吐槽",
    desc: "古灵精怪、轻松调侃",
    sample: () =>
      `嘿嘿，被我抓到偷偷摸鱼了吧？说吧，今天是想正经干活，还是想听我给你出点怪主意？`,
  },
  {
    id: "whisper",
    label: "耳畔低语",
    desc: "极柔慢速、夜间哄睡",
    sample: () =>
      `嘘……夜深了，今天就先到这里吧。早点休息，明天醒来我还会在这里等你哦。`,
  },
];

const TTS_PROVIDERS: TtsProviderOption[] = [
  {
    id: "edge_free",
    label: "Edge 神经语音",
    tier: "free",
    badge: "¥0 推荐",
    hint: "微软在线神经语音，自然度极高、多声线免 Key，断网自动回退 macOS 本地语音",
    defaultVoice: "zh-CN-XiaoyiNeural",
    defaultBaseUrl: "",
    defaultModel: "",
  },
  {
    id: "macos_native",
    label: "macOS 本地离线",
    tier: "free",
    badge: "¥0 纯离线",
    hint: "调用本机系统语音（婷婷 / 美佳 / 善怡），100% 离线零联网，同样支持 3D 口型同步",
    defaultVoice: "Tingting",
    defaultBaseUrl: "",
    defaultModel: "",
  },
  {
    id: "local_server",
    label: "本地开源大模型",
    tier: "free",
    badge: "¥0 本地算力",
    hint: "连接本机 Kokoro-FastAPI / CosyVoice / GPT-SoVITS / Speaches（OpenAI 兼容接口）",
    defaultVoice: "zf_xiaoxiao",
    defaultBaseUrl: "http://127.0.0.1:8880/v1",
    defaultModel: "kokoro",
  },
  {
    id: "openai_compat",
    label: "OpenAI / 硅基流动",
    tier: "paid",
    badge: "付费云端",
    hint: "支持 OpenAI TTS (`tts-1` / `gpt-4o-mini-tts`)、硅基流动 CosyVoice2 及任意 One-API 兼容服务",
    defaultVoice: "nova",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "tts-1",
  },
  {
    id: "minimax",
    label: "MiniMax 海螺",
    tier: "paid",
    badge: "付费拟真",
    hint: "MiniMax T2A v2（`speech-02-hd`），中文情绪张力顶级，自动联动伴侣实时情绪",
    defaultVoice: "female-shaonv",
    defaultBaseUrl: "https://api.minimaxi.com/v1/t2a_v2",
    defaultModel: "speech-02-hd",
  },
  {
    id: "fish_audio",
    label: "Fish Audio",
    tier: "paid",
    badge: "付费二次元",
    hint: "支持海量二次元/克隆声线，填写音色 Reference ID 即可还原专属声音",
    defaultVoice: "",
    defaultBaseUrl: "https://api.fish.audio/v1/tts",
    defaultModel: "",
  },
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    tier: "paid",
    badge: "付费多语种",
    hint: "ElevenLabs Multilingual v2 / Flash v2.5，中英日多语言表现力出众",
    defaultVoice: "21m00Tcm4TlvDq8ikWAM",
    defaultBaseUrl: "https://api.elevenlabs.io/v1",
    defaultModel: "eleven_multilingual_v2",
  },
];

interface SttProviderOption {
  id: CompanionSttProvider;
  label: string;
  tier: "free" | "paid";
  badge: string;
  hint: string;
}

const STT_PROVIDERS: SttProviderOption[] = [
  {
    id: "macos_native",
    label: "macOS 原生语音识别",
    tier: "free",
    badge: "¥0 原生",
    hint: "直接调用 Apple Speech.framework，无需 API Key，中英识别准确稳定",
  },
  {
    id: "web_speech",
    label: "实时流式听写",
    tier: "free",
    badge: "¥0 实时",
    hint: "边说边出字的浏览器语音听写（不支持时自动回退至 macOS 原生识别）",
  },
  {
    id: "local_whisper",
    label: "本地 Whisper / SenseVoice",
    tier: "free",
    badge: "¥0 纯离线",
    hint: "调用本机 whisper-cli / whisper 命令，或连接本地 SenseVoice / faster-whisper HTTP 服务",
  },
  {
    id: "openai_whisper",
    label: "OpenAI / Groq / 硅基流动",
    tier: "paid",
    badge: "付费云端",
    hint: "标准 Whisper / SenseVoiceSmall 接口（Groq 与硅基流动提供免费/极低价额度）",
  },
];

export function CompanionVoicePanel({
  voice,
  species,
  emotion,
  petName,
  onChange,
  onNotice,
}: CompanionVoicePanelProps) {
  const cfg = useMemo(() => resolveVoiceConfig(voice), [voice]);
  const [open, setOpen] = useState(true);
  const [caps, setCaps] = useState<VoiceCapabilities | null>(null);
  const [showTtsKey, setShowTtsKey] = useState(false);
  const [showSttKey, setShowSttKey] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [testingTts, setTestingTts] = useState(false);
  const [testingStt, setTestingStt] = useState(false);
  const [sttRecorder, setSttRecorder] = useState<VoiceRecorderHandle | null>(
    null
  );
  const [sttPreviewText, setSttPreviewText] = useState("");

  useEffect(() => {
    return subscribeVoiceSpeaking((id) => setSpeakingId(id));
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    api
      .getVoiceCapabilities()
      .then((res) => {
        if (alive) setCaps(res);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const activeTtsMeta =
    TTS_PROVIDERS.find((p) => p.id === cfg.tts_provider) ?? TTS_PROVIDERS[0];
  const activeSttMeta =
    STT_PROVIDERS.find((p) => p.id === cfg.stt_provider) ?? STT_PROVIDERS[0];

  const isMaleSpecies = species === "anime_prince";

  const providerVoicePresets = useMemo(() => {
    if (!caps?.presets) return [];
    const matched = caps.presets.filter((p) => p.provider === cfg.tts_provider);
    return [...matched].sort((a, b) => {
      const aMatch = (isMaleSpecies ? a.gender === "male" : a.gender === "female")
        ? 0
        : 1;
      const bMatch = (isMaleSpecies ? b.gender === "male" : b.gender === "female")
        ? 0
        : 1;
      return aMatch - bMatch;
    });
  }, [caps, cfg.tts_provider, isMaleSpecies]);

  const patch = (partial: Partial<CompanionVoiceConfig>) => {
    onChange({ ...cfg, ...partial });
  };

  const handleSelectTtsProvider = (nextProvider: CompanionTtsProvider) => {
    const meta = TTS_PROVIDERS.find((p) => p.id === nextProvider);
    if (!meta) return;
    const defaultVoiceForGender =
      nextProvider === "edge_free" && isMaleSpecies
        ? "zh-CN-YunxiNeural"
        : nextProvider === "minimax" && isMaleSpecies
        ? "male-qn-qingse"
        : nextProvider === "openai_compat" && isMaleSpecies
        ? "onyx"
        : meta.defaultVoice;
    patch({
      enabled: true,
      tts_provider: nextProvider,
      tts_voice: defaultVoiceForGender,
      tts_base_url: meta.defaultBaseUrl,
      tts_model: meta.defaultModel,
    });
  };

  const handleTestVoice = async () => {
    if (speakingId === "voice-preview" || testingTts) {
      stopCompanionSpeech();
      setTestingTts(false);
      return;
    }
    setTestingTts(true);
    try {
      const styleMeta =
        VOICE_STYLES.find((s) => s.id === (cfg.tts_style ?? "auto")) ??
        VOICE_STYLES[0];
      const sampleLine = styleMeta.sample(petName);
      const res = await speakCompanionText({
        text: sampleLine,
        speakingId: "voice-preview",
        emotion,
        voiceConfig: cfg,
      });
      if (res?.fallback_note) {
        onNotice?.(res.fallback_note);
      } else {
        onNotice?.(`试听完成（${activeTtsMeta.label}）`);
      }
    } catch (err) {
      onNotice?.(`语音试听失败：${String(err)}`, true);
    } finally {
      setTestingTts(false);
    }
  };

  const handleToggleTestMic = async () => {
    if (sttRecorder) {
      setTestingStt(true);
      try {
        const text = await sttRecorder.stop();
        setSttRecorder(null);
        setSttPreviewText(text || "（未识别到语音内容，请靠近麦克风重试）");
        if (text) {
          onNotice?.(`识别成功：「${text}」`);
        }
      } catch (err) {
        setSttRecorder(null);
        onNotice?.(`语音识别失败：${String(err)}`, true);
      } finally {
        setTestingStt(false);
      }
      return;
    }
    try {
      setSttPreviewText("正在聆听…说完后再次点击停止");
      const handle = await startVoiceRecording(cfg, (partial) => {
        setSttPreviewText(partial);
      });
      setSttRecorder(handle);
    } catch (err) {
      setSttPreviewText(`⚠️ ${String(err)}`);
      onNotice?.(`无法开启麦克风：${String(err)}`, true);
    }
  };

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-2.5 space-y-2.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-1.5 text-left cursor-pointer group"
      >
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)] min-w-0">
          <Volume2 className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
          <span className="truncate">语音互动（0 元免费 + 付费云端）</span>
          <span
            className={`px-1.5 py-0.2 rounded-full text-[9px] font-medium border shrink-0 ${
              activeTtsMeta.tier === "free"
                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
                : "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25"
            }`}
          >
            {activeTtsMeta.badge}
          </span>
        </span>
        <span className="text-[var(--text-muted)] group-hover:text-[var(--text-primary)] shrink-0">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
        </span>
      </button>

      {open && (
        <div className="space-y-3 pt-0.5">
          {/* Quick Behavior Toggles */}
          <div className="grid grid-cols-1 gap-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-2">
            {[
              {
                key: "auto_speak_replies" as const,
                label: "自动语音回复（开启后自动说话）",
                desc: "伴侣说话时直接开口发声，免手动点朗读",
              },
              {
                key: "realtime_stream_speech" as const,
                label: "实时边生成边说话（流式低延迟）",
                desc: "不用等整段写完，第一句一出立刻开口，告别死板整段朗读",
              },
              {
                key: "auto_speak_proactive" as const,
                label: "主动提醒语音播报",
                desc: "喝水、日程、早晚安等主动关怀消息同步朗读",
              },
              {
                key: "lip_sync_enabled" as const,
                label: "3D 模型实时口型同步",
                desc: "说话时实时驱动 3D VRM 嘴型开合与萌宠动作",
              },
            ].map((item) => {
              const checked = Boolean(cfg[item.key]);
              return (
                <label
                  key={item.key}
                  className="flex items-start justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-[10.5px] font-medium text-[var(--text-primary)] leading-tight">
                      {item.label}
                    </div>
                    <div className="text-[9.5px] text-[var(--text-muted)] leading-snug">
                      {item.desc}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      patch({
                        [item.key]: e.target.checked,
                        enabled: e.target.checked ? true : cfg.enabled,
                      })
                    }
                    className="mt-0.5 accent-[#D97757] cursor-pointer shrink-0"
                  />
                </label>
              );
            })}
          </div>

          {/* SECTION A: TTS Engine Picker (Free vs Paid clearly separated) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                朗读引擎（TTS · 伴侣开口说话）
              </span>
              <button
                type="button"
                onClick={() => void handleTestVoice()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#D97757] hover:bg-[#C66647] text-white text-[10px] font-medium cursor-pointer shrink-0"
              >
                {testingTts ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                ) : speakingId === "voice-preview" ? (
                  <Square className="w-2.5 h-2.5 fill-current" />
                ) : (
                  <Volume2 className="w-2.5 h-2.5" />
                )}
                <span>
                  {speakingId === "voice-preview" ? "停止试听" : "试听当前声线"}
                </span>
              </button>
            </div>

            {/* Free TTS Row */}
            <div className="space-y-1">
              <div className="text-[9.5px] font-medium text-emerald-700 dark:text-emerald-400">
                0 元免费方案（开箱即用 · 无需 Key）
              </div>
              <div className="grid grid-cols-3 gap-1">
                {TTS_PROVIDERS.filter((p) => p.tier === "free").map((p) => {
                  const active = cfg.tts_provider === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelectTtsProvider(p.id)}
                      className={`px-1.5 py-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="text-[10px] font-semibold text-[var(--text-primary)] truncate">
                        {p.label}
                      </div>
                      <div className="text-[8.5px] text-emerald-700 dark:text-emerald-400 font-medium">
                        {p.badge}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Paid TTS Row */}
            <div className="space-y-1">
              <div className="text-[9.5px] font-medium text-amber-700 dark:text-amber-400">
                付费顶配方案（自带 API Key · 电影级情感 / 音色克隆）
              </div>
              <div className="grid grid-cols-2 gap-1">
                {TTS_PROVIDERS.filter((p) => p.tier === "paid").map((p) => {
                  const active = cfg.tts_provider === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelectTtsProvider(p.id)}
                      className={`px-2 py-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-semibold text-[var(--text-primary)] truncate">
                          {p.label}
                        </span>
                        <span className="text-[8.5px] text-amber-700 dark:text-amber-400 shrink-0">
                          {p.badge}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <p className="text-[9.5px] leading-relaxed text-[var(--text-muted)]">
              {activeTtsMeta.hint}
            </p>

            {/* Speaking Style Grid (8 natural conversational styles) */}
            <div className="space-y-1">
              <div className="text-[9.5px] font-medium text-[var(--text-secondary)]">
                说话风格（不同语气与节奏 · 告别播音腔）
              </div>
              <div className="grid grid-cols-2 gap-1">
                {VOICE_STYLES.map((st) => {
                  const active = (cfg.tts_style ?? "auto") === st.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => patch({ tts_style: st.id })}
                      className={`px-2 py-1 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-semibold text-[var(--text-primary)] truncate">
                          {st.label}
                        </span>
                        {active && (
                          <Check className="w-2.5 h-2.5 text-[var(--accent)] shrink-0" />
                        )}
                      </div>
                      <div className="text-[8.5px] text-[var(--text-muted)] truncate">
                        {st.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Curated Voice Presets Pills for active TTS engine */}
            {providerVoicePresets.length > 0 && (
              <div className="space-y-1">
                <div className="text-[9.5px] font-medium text-[var(--text-secondary)]">
                  精选声线（一键切换）
                </div>
                <div className="flex flex-wrap gap-1">
                  {providerVoicePresets.map((preset) => {
                    const active = cfg.tts_voice === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => patch({ tts_voice: preset.id })}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] border transition-colors cursor-pointer ${
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                            : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {active && <Check className="w-2.5 h-2.5 shrink-0" />}
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Detected macOS local voices dropdown when macos_native is selected */}
            {cfg.tts_provider === "macos_native" &&
              caps?.macos_voices &&
              caps.macos_voices.length > 0 && (
                <div className="space-y-1">
                  <label className="block text-[9.5px] text-[var(--text-muted)]">
                    本机已安装系统语音（{caps.macos_voices.length} 款）
                  </label>
                  <select
                    value={cfg.tts_voice}
                    onChange={(e) => patch({ tts_voice: e.target.value })}
                    className="w-full px-2 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[10.5px] text-[var(--text-primary)] outline-none"
                  >
                    {caps.macos_voices.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
              )}

            {/* Quick SiliconFlow / OpenAI presets when openai_compat is selected */}
            {cfg.tts_provider === "openai_compat" && (
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() =>
                    patch({
                      tts_base_url: "https://api.openai.com/v1",
                      tts_model: "gpt-4o-mini-tts",
                      tts_voice: isMaleSpecies ? "onyx" : "coral",
                    })
                  }
                  className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[9.5px] text-[var(--text-secondary)] cursor-pointer"
                >
                  填入 OpenAI 官方
                </button>
                <button
                  type="button"
                  onClick={() =>
                    patch({
                      tts_base_url: "https://api.siliconflow.cn/v1",
                      tts_model: "FunAudioLLM/CosyVoice2-0.5B",
                      tts_voice: isMaleSpecies
                        ? "FunAudioLLM/CosyVoice2-0.5B:alex"
                        : "FunAudioLLM/CosyVoice2-0.5B:anna",
                    })
                  }
                  className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[9.5px] text-[var(--text-secondary)] cursor-pointer"
                >
                  填入硅基流动 CosyVoice2
                </button>
              </div>
            )}

            {/* Connection fields for local_server & paid TTS engines */}
            {cfg.tts_provider !== "edge_free" &&
              cfg.tts_provider !== "macos_native" && (
                <div className="space-y-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-2">
                  <div className="grid grid-cols-1 gap-1.5">
                    <div>
                      <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                        接口地址（Base URL）
                      </label>
                      <input
                        type="text"
                        value={cfg.tts_base_url}
                        onChange={(e) =>
                          patch({ tts_base_url: e.target.value })
                        }
                        placeholder={activeTtsMeta.defaultBaseUrl}
                        className="w-full px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    {activeTtsMeta.tier === "paid" && (
                      <div>
                        <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                          API Key（可在设置页一键封存至 macOS 钥匙串）
                        </label>
                        <div className="relative">
                          <input
                            type={showTtsKey ? "text" : "password"}
                            value={cfg.tts_api_key}
                            onChange={(e) =>
                              patch({ tts_api_key: e.target.value })
                            }
                            placeholder="sk-..."
                            className="w-full pl-2 pr-7 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowTtsKey((v) => !v)}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {showTtsKey ? (
                              <EyeOff className="w-3 h-3" />
                            ) : (
                              <Eye className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                          模型名（Model）
                        </label>
                        <input
                          type="text"
                          value={cfg.tts_model}
                          onChange={(e) => patch({ tts_model: e.target.value })}
                          placeholder={activeTtsMeta.defaultModel || "默认"}
                          className="w-full px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div>
                        <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                          {cfg.tts_provider === "fish_audio"
                            ? "音色 Reference ID"
                            : cfg.tts_provider === "elevenlabs"
                            ? "Voice ID"
                            : "声线名（Voice）"}
                        </label>
                        <input
                          type="text"
                          value={
                            cfg.tts_provider === "fish_audio" ||
                            cfg.tts_provider === "elevenlabs"
                              ? cfg.tts_extra_id || cfg.tts_voice
                              : cfg.tts_voice
                          }
                          onChange={(e) =>
                            cfg.tts_provider === "fish_audio" ||
                            cfg.tts_provider === "elevenlabs"
                              ? patch({
                                  tts_extra_id: e.target.value,
                                  tts_voice: e.target.value,
                                })
                              : patch({ tts_voice: e.target.value })
                          }
                          placeholder={activeTtsMeta.defaultVoice || "voice_id"}
                          className="w-full px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </div>
                    {cfg.tts_provider === "minimax" && (
                      <div>
                        <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                          MiniMax Group ID（可选，新版 API Key 可留空）
                        </label>
                        <input
                          type="text"
                          value={cfg.tts_extra_id}
                          onChange={(e) =>
                            patch({ tts_extra_id: e.target.value })
                          }
                          placeholder="留空或填写 GroupId"
                          className="w-full px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

            {/* Speed & Pitch sliders */}
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <div>
                <div className="flex items-center justify-between text-[9.5px] text-[var(--text-muted)]">
                  <span>语速</span>
                  <span className="font-code tabular-nums">
                    {cfg.tts_rate.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.65}
                  max={1.55}
                  step={0.05}
                  value={cfg.tts_rate}
                  onChange={(e) =>
                    patch({ tts_rate: parseFloat(e.target.value) })
                  }
                  className="w-full accent-[#D97757] cursor-pointer"
                />
              </div>
              <div>
                <div className="flex items-center justify-between text-[9.5px] text-[var(--text-muted)]">
                  <span>音调微调</span>
                  <span className="font-code tabular-nums">
                    {cfg.tts_pitch >= 0 ? `+${cfg.tts_pitch}` : cfg.tts_pitch}
                  </span>
                </div>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={1}
                  value={cfg.tts_pitch}
                  onChange={(e) =>
                    patch({ tts_pitch: parseFloat(e.target.value) })
                  }
                  className="w-full accent-[#D97757] cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* SECTION B: STT Voice Input Picker (Free vs Paid) */}
          <div className="pt-2 border-t border-[var(--border-subtle)]/70 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                语音输入（STT · 对着麦克风说话）
              </span>
              <button
                type="button"
                disabled={testingStt}
                onClick={() => void handleToggleTestMic()}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-medium cursor-pointer shrink-0 transition-colors ${
                  sttRecorder
                    ? "bg-rose-500 text-white animate-pulse"
                    : "border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                }`}
              >
                {testingStt ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                ) : sttRecorder ? (
                  <Square className="w-2.5 h-2.5 fill-current" />
                ) : (
                  <Mic className="w-2.5 h-2.5 text-[#D97757]" />
                )}
                <span>
                  {testingStt
                    ? "识别中…"
                    : sttRecorder
                    ? "停止并识别"
                    : "测试麦克风"}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1">
              {STT_PROVIDERS.map((p) => {
                const active = cfg.stt_provider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      const nextBase =
                        p.id === "openai_whisper" && !cfg.stt_base_url
                          ? "https://api.openai.com/v1"
                          : p.id === "local_whisper"
                          ? cfg.stt_base_url
                          : "";
                      patch({
                        stt_provider: p.id,
                        stt_base_url: nextBase,
                      });
                    }}
                    className={`px-2 py-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                        : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-semibold text-[var(--text-primary)] truncate">
                        {p.label}
                      </span>
                      <span
                        className={`text-[8.5px] shrink-0 ${
                          p.tier === "free"
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-amber-700 dark:text-amber-400"
                        }`}
                      >
                        {p.badge}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <p className="text-[9.5px] leading-relaxed text-[var(--text-muted)]">
              {activeSttMeta.hint}
              {cfg.stt_provider === "local_whisper" && caps?.local_whisper_bin
                ? `（已检测到本机命令：${caps.local_whisper_bin}）`
                : ""}
            </p>

            {(cfg.stt_provider === "local_whisper" ||
              cfg.stt_provider === "openai_whisper") && (
              <div className="space-y-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-2">
                {cfg.stt_provider === "openai_whisper" && (
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        patch({
                          stt_base_url: "https://api.openai.com/v1",
                          stt_model: "whisper-1",
                        })
                      }
                      className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[9.5px] text-[var(--text-secondary)] cursor-pointer"
                    >
                      OpenAI Whisper
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patch({
                          stt_base_url: "https://api.groq.com/openai/v1",
                          stt_model: "whisper-large-v3-turbo",
                        })
                      }
                      className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[9.5px] text-[var(--text-secondary)] cursor-pointer"
                    >
                      Groq 极速 Whisper
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patch({
                          stt_base_url: "https://api.siliconflow.cn/v1",
                          stt_model: "FunAudioLLM/SenseVoiceSmall",
                        })
                      }
                      className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[9.5px] text-[var(--text-secondary)] cursor-pointer"
                    >
                      硅基流动 SenseVoice
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                      {cfg.stt_provider === "local_whisper"
                        ? "本地服务地址（留空则用本机命令）"
                        : "接口地址（Base URL）"}
                    </label>
                    <input
                      type="text"
                      value={cfg.stt_base_url}
                      onChange={(e) => patch({ stt_base_url: e.target.value })}
                      placeholder={
                        cfg.stt_provider === "local_whisper"
                          ? "http://127.0.0.1:8000/v1"
                          : "https://api.openai.com/v1"
                      }
                      className="w-full px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                      识别模型
                    </label>
                    <input
                      type="text"
                      value={cfg.stt_model}
                      onChange={(e) => patch({ stt_model: e.target.value })}
                      placeholder="whisper-1"
                      className="w-full px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>

                {cfg.stt_provider === "openai_whisper" && (
                  <div>
                    <label className="block text-[9.5px] text-[var(--text-muted)] mb-0.5">
                      STT API Key
                    </label>
                    <div className="relative">
                      <input
                        type={showSttKey ? "text" : "password"}
                        value={cfg.stt_api_key}
                        onChange={(e) => patch({ stt_api_key: e.target.value })}
                        placeholder="sk-..."
                        className="w-full pl-2 pr-7 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] font-code text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSttKey((v) => !v)}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showSttKey ? (
                          <EyeOff className="w-3 h-3" />
                        ) : (
                          <Eye className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <label className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)] cursor-pointer pt-0.5">
              <span>语音识别结束后自动发送消息</span>
              <input
                type="checkbox"
                checked={cfg.stt_auto_send}
                onChange={(e) => patch({ stt_auto_send: e.target.checked })}
                className="accent-[#D97757] cursor-pointer"
              />
            </label>

            {sttPreviewText && (
              <div className="rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2 py-1.5 text-[10px] text-[var(--text-primary)] flex items-start gap-1.5">
                <Sparkles className="w-3 h-3 text-[#D97757] shrink-0 mt-0.5" />
                <span className="break-words">{sttPreviewText}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
