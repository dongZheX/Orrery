//! Multi-engine companion voice synthesis (TTS) & speech recognition (STT).
//!
//! Free (¥0) TTS engines:
//! - `edge_free`: Pure-Rust WebSocket client for Microsoft Edge Neural TTS (auto-falls back to macOS `say` if offline)
//! - `macos_native`: 100% offline macOS `/usr/bin/say` + `afconvert` -> M4A bytes (supports WebAudio 3D lip-sync)
//! - `local_server`: Local self-hosted OpenAI-compatible TTS (Kokoro-FastAPI / CosyVoice / GPT-SoVITS / Speaches)
//!
//! Paid TTS engines:
//! - `openai_compat`: OpenAI TTS / SiliconFlow (`FunAudioLLM/CosyVoice2-0.5B`) / One-API
//! - `minimax`: MiniMax T2A v2 (`speech-02-hd` / `speech-02-turbo`) with live emotion mapping
//! - `fish_audio`: Fish Audio neural TTS (`reference_id`)
//! - `elevenlabs`: ElevenLabs multilingual neural TTS
//!
//! Free (¥0) & Paid STT engines:
//! - `web_speech`: Handled directly in WebView SpeechRecognition (with backend fallback)
//! - `macos_native`: Apple `Speech.framework` (`SFSpeechRecognizer`) via `/usr/bin/swift`
//! - `local_whisper`: Local Whisper/SenseVoice HTTP server or `whisper-cli` / `whisper` binary
//! - `openai_whisper`: OpenAI Whisper / Groq Whisper / SiliconFlow SenseVoice multipart endpoint

use base64::Engine as _;
use cr_core::CompanionVoiceConfig;
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::process::Command;
use tokio_tungstenite::tungstenite::{Message as WsMessage, client::IntoClientRequest};

const EDGE_TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_SEC_MS_GEC_VERSION: &str = "2-143.0.3650.75";
const EDGE_ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";

const MAX_SPOKEN_CHARS: usize = 1200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TtsSynthesizeResult {
    pub audio_base64: String,
    pub mime_type: String,
    pub provider_used: String,
    pub voice_used: String,
    pub fallback_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttTranscribeResult {
    pub text: String,
    pub provider_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoicePresetOption {
    pub id: String,
    pub label: String,
    pub gender: String,
    pub tag: String,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceCapabilities {
    pub macos_voices: Vec<String>,
    pub has_swift_speech: bool,
    pub local_whisper_bin: Option<String>,
    pub presets: Vec<VoicePresetOption>,
}

/// Curated voice presets across free and paid providers.
pub fn curated_voice_presets() -> Vec<VoicePresetOption> {
    vec![
        // Free Edge Neural TTS
        VoicePresetOption {
            id: "zh-CN-XiaoyiNeural".into(),
            label: "晓伊 · 灵动甜美少女".into(),
            gender: "female".into(),
            tag: "元气甜妹".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-TW-HsiaoChenNeural".into(),
            label: "晓臻 · 软糯台妹声线".into(),
            gender: "female".into(),
            tag: "软萌贴心".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-CN-XiaoxiaoNeural".into(),
            label: "晓晓 · 温柔知性伴侣".into(),
            gender: "female".into(),
            tag: "温柔治愈".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-TW-HsiaoYuNeural".into(),
            label: "晓雨 · 轻柔治愈女生".into(),
            gender: "female".into(),
            tag: "哄睡治愈".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-CN-liaoning-XiaobeiNeural".into(),
            label: "晓北 · 俏皮东北甜妹".into(),
            gender: "female".into(),
            tag: "俏皮机灵".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-CN-shaanxi-XiaoniNeural".into(),
            label: "晓妮 · 爽朗活泼少女".into(),
            gender: "female".into(),
            tag: "活泼直率".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-CN-YunxiNeural".into(),
            label: "云希 · 清爽阳光少年".into(),
            gender: "male".into(),
            tag: "温柔少年".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-CN-YunjianNeural".into(),
            label: "云健 · 低沉磁性男神".into(),
            gender: "male".into(),
            tag: "沉稳护短".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "zh-CN-YunyangNeural".into(),
            label: "云扬 · 理性沉稳男声".into(),
            gender: "male".into(),
            tag: "理性学者".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "ja-JP-NanamiNeural".into(),
            label: "Nanami · 日语二次元女声".into(),
            gender: "female".into(),
            tag: "日系萌音".into(),
            provider: "edge_free".into(),
        },
        VoicePresetOption {
            id: "en-US-AriaNeural".into(),
            label: "Aria · 英文自然女声".into(),
            gender: "female".into(),
            tag: "English".into(),
            provider: "edge_free".into(),
        },
        // Free macOS native offline voices
        VoicePresetOption {
            id: "Tingting".into(),
            label: "婷婷 · macOS 离线中文女声".into(),
            gender: "female".into(),
            tag: "纯离线".into(),
            provider: "macos_native".into(),
        },
        VoicePresetOption {
            id: "Meijia".into(),
            label: "美佳 · macOS 离线台湾女声".into(),
            gender: "female".into(),
            tag: "纯离线".into(),
            provider: "macos_native".into(),
        },
        VoicePresetOption {
            id: "Sinji".into(),
            label: "善怡 · macOS 离线粤语女声".into(),
            gender: "female".into(),
            tag: "纯离线".into(),
            provider: "macos_native".into(),
        },
        VoicePresetOption {
            id: "Eddy (中文（中国大陆）)".into(),
            label: "Eddy · macOS 离线中文男声".into(),
            gender: "male".into(),
            tag: "纯离线".into(),
            provider: "macos_native".into(),
        },
        // Paid OpenAI / SiliconFlow
        VoicePresetOption {
            id: "nova".into(),
            label: "Nova · 温暖自然女声".into(),
            gender: "female".into(),
            tag: "OpenAI".into(),
            provider: "openai_compat".into(),
        },
        VoicePresetOption {
            id: "shimmer".into(),
            label: "Shimmer · 清澈柔和女声".into(),
            gender: "female".into(),
            tag: "OpenAI".into(),
            provider: "openai_compat".into(),
        },
        VoicePresetOption {
            id: "coral".into(),
            label: "Coral · 亲切表现力女声".into(),
            gender: "female".into(),
            tag: "OpenAI".into(),
            provider: "openai_compat".into(),
        },
        VoicePresetOption {
            id: "onyx".into(),
            label: "Onyx · 低沉磁性男声".into(),
            gender: "male".into(),
            tag: "OpenAI".into(),
            provider: "openai_compat".into(),
        },
        VoicePresetOption {
            id: "FunAudioLLM/CosyVoice2-0.5B:anna".into(),
            label: "CosyVoice2 Anna · 硅基流动女声".into(),
            gender: "female".into(),
            tag: "硅基流动".into(),
            provider: "openai_compat".into(),
        },
        VoicePresetOption {
            id: "FunAudioLLM/CosyVoice2-0.5B:alex".into(),
            label: "CosyVoice2 Alex · 硅基流动男声".into(),
            gender: "male".into(),
            tag: "硅基流动".into(),
            provider: "openai_compat".into(),
        },
        // Paid MiniMax T2A v2
        VoicePresetOption {
            id: "female-shaonv".into(),
            label: "灵动少女 · MiniMax".into(),
            gender: "female".into(),
            tag: "情感拟真".into(),
            provider: "minimax".into(),
        },
        VoicePresetOption {
            id: "female-yujie".into(),
            label: "优雅御姐 · MiniMax".into(),
            gender: "female".into(),
            tag: "高冷御姐".into(),
            provider: "minimax".into(),
        },
        VoicePresetOption {
            id: "female-tianmei".into(),
            label: "甜美系女友 · MiniMax".into(),
            gender: "female".into(),
            tag: "甜美粘人".into(),
            provider: "minimax".into(),
        },
        VoicePresetOption {
            id: "male-qn-qingse".into(),
            label: "青涩少年 · MiniMax".into(),
            gender: "male".into(),
            tag: "温柔学弟".into(),
            provider: "minimax".into(),
        },
        VoicePresetOption {
            id: "male-qn-jingying".into(),
            label: "低沉精英 · MiniMax".into(),
            gender: "male".into(),
            tag: "护短男神".into(),
            provider: "minimax".into(),
        },
    ]
}

/// Strip fenced code blocks, raw URLs, and Markdown punctuation so speech sounds natural.
pub fn clean_text_for_speech(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_SPOKEN_CHARS + 64));
    let mut in_code_fence = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }
        // Skip markdown table divider rows like |---|---|
        if trimmed.starts_with('|')
            && trimmed
                .chars()
                .all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'))
        {
            continue;
        }
        let cleaned_line = strip_inline_markdown(trimmed);
        if !cleaned_line.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(&cleaned_line);
        }
        if out.chars().count() >= MAX_SPOKEN_CHARS {
            break;
        }
    }

    let trimmed = out.trim();
    if trimmed.chars().count() > MAX_SPOKEN_CHARS {
        let mut s: String = trimmed.chars().take(MAX_SPOKEN_CHARS).collect();
        s.push('…');
        s
    } else {
        trimmed.to_string()
    }
}

fn strip_inline_markdown(line: &str) -> String {
    // Strip leading heading hashes, blockquote markers, and list bullets
    let mut s = line.trim_start_matches(['#', '>', ' ']).to_string();
    for prefix in ["- ", "* ", "+ "] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.to_string();
            break;
        }
    }
    // Replace markdown links `[label](url)` with `label` and strip images `![alt](url)`
    let mut res = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '!' && i + 1 < chars.len() && chars[i + 1] == '[' {
            if let Some(end) = find_markdown_link_end(&chars, i + 1) {
                i = end + 1;
                continue;
            }
        }
        if chars[i] == '[' {
            if let Some((label, end)) = extract_markdown_link(&chars, i) {
                res.push_str(&label);
                i = end + 1;
                continue;
            }
        }
        let c = chars[i];
        if !matches!(c, '*' | '_' | '`' | '~') {
            res.push(c);
        }
        i += 1;
    }

    // Drop bare http(s):// URLs and stage-direction parenthetical actions like `（轻轻歪头）`
    let stripped_actions = strip_stage_parentheses(&res);
    let tokens: Vec<&str> = stripped_actions
        .split_whitespace()
        .filter(|tok| !tok.starts_with("http://") && !tok.starts_with("https://"))
        .collect();
    tokens.join(" ")
}

/// Remove roleplay stage directions such as `（轻轻歪头）` or `（眼角弯弯）` so TTS speaks naturally.
fn strip_stage_parentheses(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let open = chars[i];
        if open == '（' || open == '(' {
            let close = if open == '（' { '）' } else { ')' };
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == close) {
                let inner: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                let inner_trimmed = inner.trim();
                // Strip stage actions (<= 32 chars containing typical non-numeric descriptive text)
                let looks_like_stage_action = !inner_trimmed.is_empty()
                    && inner_trimmed.chars().count() <= 32
                    && !inner_trimmed.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | ':' | '-' | '/'))
                    && (open == '（'
                        || inner_trimmed
                            .chars()
                            .any(|c| matches!(c, '\u{4E00}'..='\u{9FFF}')));
                if looks_like_stage_action {
                    i = i + 2 + rel_end;
                    continue;
                }
            }
        }
        out.push(open);
        i += 1;
    }
    out
}

fn find_markdown_link_end(chars: &[char], bracket_start: usize) -> Option<usize> {
    let (_, end) = extract_markdown_link(chars, bracket_start)?;
    Some(end)
}

fn extract_markdown_link(chars: &[char], start: usize) -> Option<(String, usize)> {
    let mut i = start + 1;
    let mut label = String::new();
    while i < chars.len() && chars[i] != ']' {
        label.push(chars[i]);
        i += 1;
    }
    if i >= chars.len() || i + 1 >= chars.len() || chars[i + 1] != '(' {
        return None;
    }
    let mut j = i + 2;
    let mut depth = 1usize;
    while j < chars.len() {
        if chars[j] == '(' {
            depth += 1;
        } else if chars[j] == ')' {
            depth -= 1;
            if depth == 0 {
                return Some((label, j));
            }
        }
        j += 1;
    }
    None
}

const EDGE_SHA256_INITIAL: [u32; 8] = [
    0x6A09_E667, 0xBB67_AE85, 0x3C6E_F372, 0xA54F_F53A,
    0x510E_527F, 0x9B05_688C, 0x1F83_D9AB, 0x5BE0_CD19,
];
const EDGE_SHA256_STATE: [u32; 8] = [
    0xFD9F_BEA2, 0x9124_3CE7, 0xBE49_9094, 0xCD2E_1E0A,
    0x6C00_6F49, 0x04BD_35AB, 0xFEB0_A7E4, 0x03EF_FBD2,
];
const EDGE_SHA256_SCHEDULE: [u32; 14] = [
    0xEB24_BF9E, 0x1558_691F, 0xA0C0_9EE2, 0x0CFA_32BA,
    0xA622_EE8C, 0xD1DD_9491, 0xC0DD_25A0, 0xF9E7_0AB6,
    0xF0C3_1573, 0x7058_CE4E, 0x7188_E606, 0x00E5_AB33,
    0xD258_B060, 0x7276_6564,
];
const EDGE_SHA256_K: [u32; 64] = [
    0x428A_2F98, 0x7137_4491, 0xB5C0_FBCF, 0xE9B5_DBA5,
    0x3956_C25B, 0x59F1_11F1, 0x923F_82A4, 0xAB1C_5ED5,
    0xD807_AA98, 0x1283_5B01, 0x2431_85BE, 0x550C_7DC3,
    0x72BE_5D74, 0x80DE_B1FE, 0x9BDC_06A7, 0xC19B_F174,
    0xE49B_69C1, 0xEFBE_4786, 0x0FC1_9DC6, 0x240C_A1CC,
    0x2DE9_2C6F, 0x4A74_84AA, 0x5CB0_A9DC, 0x76F9_88DA,
    0x983E_5152, 0xA831_C66D, 0xB003_27C8, 0xBF59_7FC7,
    0xC6E0_0BF3, 0xD5A7_9147, 0x06CA_6351, 0x1429_2967,
    0x27B7_0A85, 0x2E1B_2138, 0x4D2C_6DFC, 0x5338_0D13,
    0x650A_7354, 0x766A_0ABB, 0x81C2_C92E, 0x9272_2C85,
    0xA2BF_E8A1, 0xA81A_664B, 0xC24B_8B70, 0xC76C_51A3,
    0xD192_E819, 0xD699_0624, 0xF40E_3585, 0x106A_A070,
    0x19A4_C116, 0x1E37_6C08, 0x2748_774C, 0x34B0_BCB5,
    0x391C_0CB3, 0x4ED8_AA4A, 0x5B9C_CA4F, 0x682E_6FF3,
    0x748F_82EE, 0x78A5_636F, 0x84C8_7814, 0x8CC7_0208,
    0x90BE_FFFA, 0xA450_6CEB, 0xBEF9_A3F7, 0xC671_78F2,
];
const EDGE_SHA256_ADJ: u32 = 0xC9DC_06A7;
const EDGE_SHA256_SIGMA0_ADJ: u32 = 0x059C_0B80;
const EDGE_SHA256_SIGMA1_ADJ: u32 = 0x000B_92C0;

const EDGE_CS64_COEFFS: [(u32, u32); 14] = [
    (0xE82E_91B1, 0xB327_00D0),
    (0x44DE_24C6, 0x88DF_F51D),
    (0x3BEB_65BC, 0x2951_4038),
    (0xC89C_5933, 0xB328_CBDF),
    (0x8D1E_C211, 0xD405_B4D5),
    (0x314E_F5D5, 0x26E5_5F3C),
    (0xE924_91B1, 0x6078_01C6),
    (0xF0A5_B9D5, 0x82B2_C1FB),
    (0x0606_4CF3, 0xFA51_A3DA),
    (0xDA79_FA60, 0x207C_C464),
    (0xBED2_0560, 0x3C3C_74F3),
    (0x89F9_C9F8, 0xD2D1_4B61),
    (0x35FA_38C6, 0xBB04_A2C1),
    (0xCB49_E3C6, 0xC562_6167),
];
const EDGE_CS64_FACTOR: u32 = 0x8289_3933;
const EDGE_CS64_ADJ0: u32 = 0xF2F9_0B1A;
const EDGE_CS64_ADJ1: u32 = 0x0B1A_0000;

fn edge_sigma0(v: u32) -> u32 {
    v.rotate_right(7) ^ v.rotate_right(18) ^ (v >> 3)
}

fn edge_sigma1(v: u32) -> u32 {
    v.rotate_right(17) ^ v.rotate_right(19) ^ (v >> 10)
}

fn edge_sha256_expand(words: &mut [u32; 64], first_word: usize) {
    for i in first_word..64 {
        words[i] = edge_sigma1(words[i - 2])
            .wrapping_add(words[i - 7])
            .wrapping_add(edge_sigma0(words[i - 15]))
            .wrapping_add(words[i - 16]);
    }
}

fn edge_sha256_rounds(state: [u32; 8], words: &[u32; 64], first_round: usize) -> [u32; 8] {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
    for i in first_round..64 {
        let k = if first_round == 14 && i == 14 {
            EDGE_SHA256_ADJ
        } else {
            EDGE_SHA256_K[i]
        };
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = g ^ (e & (f ^ g));
        let t1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(k)
            .wrapping_add(words[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) | (c & (a | b));
        let t2 = s0.wrapping_add(maj);
        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1);
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2);
    }
    [a, b, c, d, e, f, g, h]
}

fn edge_v2_sha256(data: &[u8]) -> [u8; 32] {
    let mut words = [0u32; 64];
    words[14] = u32::from_be_bytes([0, data[0], data[1], data[2]]);
    words[15] = u32::from_be_bytes([data[3], data[4], data[5], data[6]]);
    for i in 16..30 {
        let mut val = EDGE_SHA256_SCHEDULE[i - 16];
        if i - 2 >= 14 {
            let s1 = edge_sigma1(words[i - 2]);
            val = val.wrapping_add(if i == 16 { s1 ^ EDGE_SHA256_SIGMA1_ADJ } else { s1 });
        }
        if i - 7 >= 14 {
            val = val.wrapping_add(words[i - 7]);
        }
        if i - 15 >= 14 {
            let s0 = edge_sigma0(words[i - 15]);
            val = val.wrapping_add(if i == 29 { s0 ^ EDGE_SHA256_SIGMA0_ADJ } else { s0 });
        }
        words[i] = val;
    }
    words[30] = edge_sigma1(words[28])
        .wrapping_add(words[23])
        .wrapping_add(edge_sigma0(words[15]))
        .wrapping_add(words[14])
        .wrapping_add(EDGE_SHA256_ADJ)
        .wrapping_sub(EDGE_SHA256_K[14]);
    edge_sha256_expand(&mut words, 31);
    let working = edge_sha256_rounds(EDGE_SHA256_STATE, &words, 14);
    let mut state = [0u32; 8];
    for i in 0..8 {
        state[i] = EDGE_SHA256_INITIAL[i].wrapping_add(working[i]);
    }

    let total_len = 57usize + data.len();
    let pad_zeros = (55isize - (total_len as isize)).rem_euclid(64) as usize;
    let mut padded = Vec::with_capacity(data.len() - 7 + 1 + pad_zeros + 8);
    padded.extend_from_slice(&data[7..]);
    padded.push(0x80);
    padded.resize(padded.len() + pad_zeros, 0);
    padded.extend_from_slice(&((total_len as u64) * 8).to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut blk = [0u32; 64];
        for i in 0..16 {
            blk[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        edge_sha256_expand(&mut blk, 16);
        let w = edge_sha256_rounds(state, &blk, 0);
        for i in 0..8 {
            state[i] = state[i].wrapping_add(w[i]);
        }
    }

    let mut out = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn edge_v2_cs64(data: &[u8], digest: &[u8; 32]) -> (u32, u32) {
    let key_a = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let key_b = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;
    let factor_a = key_a.wrapping_mul(EDGE_CS64_FACTOR);
    let factor_b = key_b.wrapping_mul(EDGE_CS64_FACTOR);

    let mut terms = Vec::with_capacity(32);
    let mut offsets = Vec::with_capacity(32);
    for (idx, (coeff, off)) in EDGE_CS64_COEFFS.iter().enumerate() {
        let f = if idx % 2 == 0 { factor_a } else { factor_b };
        terms.push(coeff.wrapping_mul(f));
        offsets.push(*off);
    }

    let mut prefixed = Vec::with_capacity(data.len() + 8);
    prefixed.push(0u8);
    prefixed.extend_from_slice(data);
    while !prefixed.len().is_multiple_of(4) {
        prefixed.push(0);
    }
    let mut le_words: Vec<u32> = prefixed
        .chunks_exact(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    if !le_words.len().is_multiple_of(2) {
        le_words.push(0);
    }

    for (idx, word) in le_words.into_iter().enumerate() {
        let mut term = word.wrapping_mul(if idx % 2 == 0 { key_a } else { key_b });
        let mut offset = word
            .rotate_left(16)
            .wrapping_mul(if idx % 2 == 0 { 0xEF05_69FB } else { 0xC317_13DB });
        if idx == 0 {
            term = term.wrapping_add(EDGE_CS64_ADJ0.wrapping_mul(factor_a));
            offset = offset.wrapping_add(EDGE_CS64_ADJ1);
        }
        terms.push(term);
        offsets.push(offset);
    }

    let mut swap_acc = 0u32;
    let mut swap_last = 0u32;
    let mut state = 0u32;
    let mut acc = 0u32;

    for i in (0..terms.len()).step_by(2) {
        let x = terms[i];
        let y = terms[i + 1];

        let t0 = offsets[i].wrapping_add(x).rotate_left(16);
        let q0 = t0.wrapping_mul(0x76F5_0F34);
        swap_acc = swap_acc.wrapping_add(q0.rotate_left(16).wrapping_mul(0xC3EF_EA97).wrapping_add(q0));

        let t1 = offsets[i + 1].wrapping_add(y).rotate_left(16);
        let q1 = t1.wrapping_mul(0x1881_CE3C);
        swap_last = q1.rotate_left(16).wrapping_mul(0x35BD_1EC9).wrapping_add(q1);
        swap_acc = swap_acc.wrapping_add(swap_last);

        state = state.wrapping_mul(key_a).wrapping_add(x);
        state = state.rotate_left(16).wrapping_mul(0xCF98_B111);
        state = state.rotate_left(16).wrapping_mul(0x8708_5B9F);
        state = state.rotate_left(16).wrapping_mul(0x12CE_B96D);
        state = state.rotate_left(16).wrapping_mul(0x257E_1D83);
        acc = acc.wrapping_add(state);

        let mut tb = state.wrapping_mul(key_b).wrapping_add(y);
        tb = tb.rotate_left(16).wrapping_mul(0xA274_16F5);
        tb = tb.rotate_left(16).wrapping_mul(0xD383_96FF);
        state = tb
            .rotate_left(16)
            .wrapping_mul(0x7C93_2B89)
            .rotate_left(16)
            .wrapping_mul(0xBFA4_9F69);
        acc = acc.wrapping_add(state);
    }

    (swap_last ^ state, swap_acc ^ acc)
}

/// Compute Microsoft Edge Read-Aloud v2 `Sec-MS-GEC` token (`<16-hex CS64>-<64-hex SHA256>`).
pub fn compute_edge_sec_ms_gec(unix_secs: u64) -> String {
    const WIN_EPOCH_OFFSET: u64 = 11_644_473_600;
    let mut ticks = unix_secs.saturating_add(WIN_EPOCH_OFFSET);
    ticks -= ticks % 300;
    let ticks_100ns = (ticks as u128) * 10_000_000u128;
    let payload = format!("{ticks_100ns}{EDGE_TRUSTED_CLIENT_TOKEN}");
    let digest = edge_v2_sha256(payload.as_bytes());
    let (w0, w1) = edge_v2_cs64(payload.as_bytes(), &digest);
    let mut cs64_bytes = [0u8; 8];
    cs64_bytes[..4].copy_from_slice(&w0.to_le_bytes());
    cs64_bytes[4..].copy_from_slice(&w1.to_le_bytes());
    format!("{}-{}", hex::encode_upper(cs64_bytes), hex::encode_upper(digest))
}

#[derive(Debug, Clone, Copy)]
struct VoiceStyleProfile {
    rate_mult: f32,
    pitch_delta_hz: f32,
    minimax_emotion: &'static str,
    openai_instructions: &'static str,
}

fn resolve_style_profile(style: &str, emotion: Option<&str>) -> VoiceStyleProfile {
    let key = style.trim().to_ascii_lowercase();
    let effective = if key.is_empty() || key == "auto" {
        match emotion.unwrap_or("happy") {
            "affectionate" | "shy" => "sweet_gf",
            "ecstatic" | "happy" => "energetic",
            "pouty" => "tsundere",
            "sleepy" | "concerned" => "gentle_heal",
            "focused" => "cool_senior",
            _ => "sweet_gf",
        }
    } else {
        key.as_str()
    };

    match effective {
        "sweet_gf" => VoiceStyleProfile {
            rate_mult: 0.96,
            pitch_delta_hz: 6.0,
            minimax_emotion: "happy",
            openai_instructions: "Speak in a warm, affectionate, natural conversational tone like a close companion chatting softly at home, with gentle warmth and natural pauses—never like a stiff announcer.",
        },
        "tsundere" => VoiceStyleProfile {
            rate_mult: 1.08,
            pitch_delta_hz: 9.0,
            minimax_emotion: "angry",
            openai_instructions: "Speak in a playful, spirited tsundere tone—lightly teasing and crisp at first, yet unmistakably caring underneath, natural anime-inspired conversational cadence.",
        },
        "energetic" => VoiceStyleProfile {
            rate_mult: 1.09,
            pitch_delta_hz: 11.0,
            minimax_emotion: "happy",
            openai_instructions: "Speak in a bright, lively, upbeat and cheerful conversational tone full of warmth and enthusiasm.",
        },
        "gentle_heal" => VoiceStyleProfile {
            rate_mult: 0.89,
            pitch_delta_hz: -3.0,
            minimax_emotion: "neutral",
            openai_instructions: "Speak slowly, gently, and soothingly with soft breathy warmth, comforting and unhurried.",
        },
        "cool_senior" => VoiceStyleProfile {
            rate_mult: 0.94,
            pitch_delta_hz: -9.0,
            minimax_emotion: "neutral",
            openai_instructions: "Speak in a calm, poised, slightly cool yet deeply reassuring voice with steady pacing and quiet charm.",
        },
        "playful" => VoiceStyleProfile {
            rate_mult: 1.06,
            pitch_delta_hz: 7.0,
            minimax_emotion: "surprised",
            openai_instructions: "Speak in a witty, mischievous, lighthearted conversational tone with playful emphasis.",
        },
        "whisper" => VoiceStyleProfile {
            rate_mult: 0.85,
            pitch_delta_hz: -5.0,
            minimax_emotion: "neutral",
            openai_instructions: "Speak in a very soft, intimate, close-up whispery voice with gentle slow phrasing.",
        },
        _ => VoiceStyleProfile {
            rate_mult: 1.0,
            pitch_delta_hz: 0.0,
            minimax_emotion: map_emotion_to_minimax(emotion),
            openai_instructions: "Speak naturally like a friendly human companion in casual conversation, not like reading a textbook.",
        },
    }
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

/// Build Edge Neural TTS SSML payload with rate/pitch prosody.
pub fn build_edge_ssml(text: &str, voice: &str, rate: f32, pitch: f32) -> String {
    let clamped_rate = rate.clamp(0.5, 2.0);
    let rate_pct = ((clamped_rate - 1.0) * 100.0).round() as i32;
    let rate_str = if rate_pct >= 0 {
        format!("+{rate_pct}%")
    } else {
        format!("{rate_pct}%")
    };

    let clamped_pitch = pitch.clamp(-24.0, 24.0).round() as i32;
    let pitch_str = if clamped_pitch >= 0 {
        format!("+{clamped_pitch}Hz")
    } else {
        format!("{clamped_pitch}Hz")
    };

    let safe_voice = if voice.trim().is_empty() {
        "zh-CN-XiaoxiaoNeural"
    } else {
        voice.trim()
    };
    let escaped = xml_escape(text);
    format!(
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='{safe_voice}'><prosody pitch='{pitch_str}' rate='{rate_str}' volume='+0%'>{escaped}</prosody></voice></speak>"
    )
}

pub fn map_emotion_to_minimax(emotion: Option<&str>) -> &'static str {
    match emotion.unwrap_or("happy") {
        "ecstatic" | "happy" | "affectionate" => "happy",
        "pouty" => "angry",
        "concerned" => "sad",
        "shy" | "sleepy" | "focused" => "neutral",
        "hungry" => "surprised",
        _ => "happy",
    }
}

pub fn parse_macos_say_voices(stdout: &str) -> Vec<String> {
    let mut preferred = Vec::new();
    let mut others = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Format: "Tingting            zh_CN    # 你好！我叫婷婷。"
        let before_comment = trimmed.split('#').next().unwrap_or(trimmed).trim_end();
        let Some((name_part, locale_part)) = before_comment.rsplit_once(char::is_whitespace) else {
            continue;
        };
        let voice_name = name_part.trim();
        let locale = locale_part.trim();
        if voice_name.is_empty() {
            continue;
        }
        if locale.starts_with("zh_") {
            preferred.push(voice_name.to_string());
        } else if locale == "en_US" || locale == "ja_JP" {
            others.push(voice_name.to_string());
        }
    }
    preferred.sort_by(|a, b| {
        let rank = |name: &str| -> u8 {
            if name == "Tingting" {
                0
            } else if name == "Meijia" {
                1
            } else if name == "Sinji" {
                2
            } else {
                3
            }
        };
        rank(a).cmp(&rank(b)).then_with(|| a.cmp(b))
    });
    preferred.extend(others.into_iter().take(8));
    preferred
}

pub async fn detect_voice_capabilities() -> VoiceCapabilities {
    let macos_voices = if cfg!(target_os = "macos") {
        match Command::new("/usr/bin/say").arg("-v").arg("?").output().await {
            Ok(out) if out.status.success() => {
                parse_macos_say_voices(&String::from_utf8_lossy(&out.stdout))
            }
            _ => vec!["Tingting".into(), "Meijia".into()],
        }
    } else {
        Vec::new()
    };

    let has_swift_speech = cfg!(target_os = "macos") && Path::new("/usr/bin/swift").is_file();

    let local_whisper_bin = find_local_whisper_bin();

    VoiceCapabilities {
        macos_voices,
        has_swift_speech,
        local_whisper_bin,
        presets: curated_voice_presets(),
    }
}

fn find_local_whisper_bin() -> Option<String> {
    let candidates = [
        "/opt/homebrew/bin/whisper-cli",
        "/usr/local/bin/whisper-cli",
        "/opt/homebrew/bin/whisper",
        "/usr/local/bin/whisper",
    ];
    for c in candidates {
        if Path::new(c).is_file() {
            return Some(c.to_string());
        }
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for dir in path_env.split(':') {
            for bin in ["whisper-cli", "whisper"] {
                let p = PathBuf::from(dir).join(bin);
                if p.is_file() {
                    return Some(p.to_string_lossy().into_owned());
                }
            }
        }
    }
    None
}

/// Synthesize speech audio using the configured provider, with graceful free fallback.
pub async fn synthesize_speech(
    http: &reqwest::Client,
    text: &str,
    emotion: Option<&str>,
    cfg: &CompanionVoiceConfig,
) -> Result<TtsSynthesizeResult, String> {
    let spoken = clean_text_for_speech(text);
    if spoken.is_empty() {
        return Err("没有可朗读的文本内容".into());
    }

    let style_profile = resolve_style_profile(&cfg.tts_style, emotion);
    let effective_rate = (cfg.tts_rate * style_profile.rate_mult).clamp(0.55, 1.85);
    let effective_pitch = (cfg.tts_pitch + style_profile.pitch_delta_hz).clamp(-24.0, 24.0);

    let provider = cfg.tts_provider.trim().to_ascii_lowercase();
    match provider.as_str() {
        "" | "edge_free" => {
            let voice = if cfg.tts_voice.trim().is_empty()
                || !cfg.tts_voice.contains("Neural")
            {
                "zh-CN-XiaoyiNeural"
            } else if cfg.tts_voice.trim() == "zh-CN-XiaobeiNeural" {
                "zh-CN-liaoning-XiaobeiNeural"
            } else {
                cfg.tts_voice.trim()
            };
            match tokio::time::timeout(
                Duration::from_secs(10),
                synthesize_edge_free(&spoken, voice, effective_rate, effective_pitch),
            )
            .await
            {
                Ok(Ok(mp3_bytes)) if !mp3_bytes.is_empty() => Ok(TtsSynthesizeResult {
                    audio_base64: base64::engine::general_purpose::STANDARD.encode(mp3_bytes),
                    mime_type: "audio/mpeg".into(),
                    provider_used: "edge_free".into(),
                    voice_used: voice.to_string(),
                    fallback_note: None,
                }),
                edge_err => {
                    let reason = match edge_err {
                        Ok(Err(e)) => e,
                        Ok(Ok(_)) => "Edge 返回空音频".into(),
                        Err(_) => "Edge 语音连接超时".into(),
                    };
                    tracing::warn!("edge_free TTS failed ({reason}), falling back to macOS native say");
                    let (bytes, mime, used_voice) =
                        synthesize_macos_native(&spoken, "Tingting", cfg.tts_rate).await?;
                    Ok(TtsSynthesizeResult {
                        audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                        mime_type: mime,
                        provider_used: "macos_native".into(),
                        voice_used: used_voice,
                        fallback_note: Some(format!(
                            "Edge 在线语音暂时不可用（{reason}），已自动切换至 macOS 本地离线语音"
                        )),
                    })
                }
            }
        }
        "macos_native" => {
            let voice = if cfg.tts_voice.trim().is_empty() || cfg.tts_voice.contains("Neural") {
                "Tingting"
            } else {
                cfg.tts_voice.trim()
            };
            let (bytes, mime, used_voice) =
                synthesize_macos_native(&spoken, voice, cfg.tts_rate).await?;
            Ok(TtsSynthesizeResult {
                audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                mime_type: mime,
                provider_used: "macos_native".into(),
                voice_used: used_voice,
                fallback_note: None,
            })
        }
        "local_server" => {
            let base = if cfg.tts_base_url.trim().is_empty() {
                "http://127.0.0.1:8880/v1"
            } else {
                cfg.tts_base_url.trim()
            };
            let model = if cfg.tts_model.trim().is_empty() {
                "kokoro"
            } else {
                cfg.tts_model.trim()
            };
            let voice = if cfg.tts_voice.trim().is_empty() {
                "zf_xiaoxiao"
            } else {
                cfg.tts_voice.trim()
            };
            let (bytes, mime) = synthesize_openai_speech(
                http,
                base,
                cfg.tts_api_key.trim(),
                model,
                voice,
                &spoken,
                effective_rate,
                None,
            )
            .await?;
            Ok(TtsSynthesizeResult {
                audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                mime_type: mime,
                provider_used: "local_server".into(),
                voice_used: voice.to_string(),
                fallback_note: None,
            })
        }
        "openai_compat" => {
            let api_key = cfg.tts_api_key.trim();
            if api_key.is_empty() {
                return Err("请先在语音设置中填写 OpenAI / 兼容语音服务的 API Key".into());
            }
            let base = if cfg.tts_base_url.trim().is_empty() {
                "https://api.openai.com/v1"
            } else {
                cfg.tts_base_url.trim()
            };
            let model = if cfg.tts_model.trim().is_empty() {
                "tts-1"
            } else {
                cfg.tts_model.trim()
            };
            let voice = if cfg.tts_voice.trim().is_empty() {
                "nova"
            } else {
                cfg.tts_voice.trim()
            };
            let (bytes, mime) = synthesize_openai_speech(
                http,
                base,
                api_key,
                model,
                voice,
                &spoken,
                effective_rate,
                Some(style_profile.openai_instructions),
            )
            .await?;
            Ok(TtsSynthesizeResult {
                audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                mime_type: mime,
                provider_used: "openai_compat".into(),
                voice_used: voice.to_string(),
                fallback_note: None,
            })
        }
        "minimax" => {
            let api_key = cfg.tts_api_key.trim();
            if api_key.is_empty() {
                return Err("请先填写 MiniMax API Key".into());
            }
            let voice = if cfg.tts_voice.trim().is_empty() {
                "female-shaonv"
            } else {
                cfg.tts_voice.trim()
            };
            let model = if cfg.tts_model.trim().is_empty() {
                "speech-02-hd"
            } else {
                cfg.tts_model.trim()
            };
            let bytes = synthesize_minimax(
                http,
                cfg.tts_base_url.trim(),
                api_key,
                cfg.tts_extra_id.trim(),
                model,
                voice,
                &spoken,
                effective_rate,
                cfg.tts_pitch,
                Some(style_profile.minimax_emotion),
            )
            .await?;
            Ok(TtsSynthesizeResult {
                audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                mime_type: "audio/mpeg".into(),
                provider_used: "minimax".into(),
                voice_used: voice.to_string(),
                fallback_note: None,
            })
        }
        "fish_audio" => {
            let api_key = cfg.tts_api_key.trim();
            if api_key.is_empty() {
                return Err("请先填写 Fish Audio API Key".into());
            }
            let ref_id = if !cfg.tts_extra_id.trim().is_empty() {
                cfg.tts_extra_id.trim()
            } else {
                cfg.tts_voice.trim()
            };
            let bytes =
                synthesize_fish_audio(http, cfg.tts_base_url.trim(), api_key, ref_id, &spoken)
                    .await?;
            Ok(TtsSynthesizeResult {
                audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                mime_type: "audio/mpeg".into(),
                provider_used: "fish_audio".into(),
                voice_used: if ref_id.is_empty() {
                    "fish-default".into()
                } else {
                    ref_id.to_string()
                },
                fallback_note: None,
            })
        }
        "elevenlabs" => {
            let api_key = cfg.tts_api_key.trim();
            if api_key.is_empty() {
                return Err("请先填写 ElevenLabs API Key".into());
            }
            let voice_id = if !cfg.tts_extra_id.trim().is_empty() {
                cfg.tts_extra_id.trim()
            } else if !cfg.tts_voice.trim().is_empty() {
                cfg.tts_voice.trim()
            } else {
                "21m00Tcm4TlvDq8ikWAM" // Rachel default
            };
            let model = if cfg.tts_model.trim().is_empty() {
                "eleven_multilingual_v2"
            } else {
                cfg.tts_model.trim()
            };
            let bytes = synthesize_elevenlabs(
                http,
                cfg.tts_base_url.trim(),
                api_key,
                voice_id,
                model,
                &spoken,
            )
            .await?;
            Ok(TtsSynthesizeResult {
                audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                mime_type: "audio/mpeg".into(),
                provider_used: "elevenlabs".into(),
                voice_used: voice_id.to_string(),
                fallback_note: None,
            })
        }
        other => Err(format!("未知的语音合成引擎: {other}")),
    }
}

async fn synthesize_edge_free(
    text: &str,
    voice: &str,
    rate: f32,
    pitch: f32,
) -> Result<Vec<u8>, String> {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs();
    let gec = compute_edge_sec_ms_gec(now_secs);
    let conn_id = uuid::Uuid::new_v4().simple().to_string();
    let req_id = uuid::Uuid::new_v4().simple().to_string();
    let ws_url = format!(
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={EDGE_TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC={gec}&Sec-MS-GEC-Version={EDGE_SEC_MS_GEC_VERSION}&ConnectionId={conn_id}"
    );

    let muid = uuid::Uuid::new_v4().simple().to_string().to_uppercase();
    let mut request = ws_url
        .into_client_request()
        .map_err(|e| format!("构造 Edge TTS 请求失败: {e}"))?;
    {
        let headers = request.headers_mut();
        headers.insert(
            "Origin",
            EDGE_ORIGIN
                .parse()
                .map_err(|e| format!("header error: {e}"))?,
        );
        headers.insert(
            "User-Agent",
            EDGE_USER_AGENT
                .parse()
                .map_err(|e| format!("header error: {e}"))?,
        );
        headers.insert(
            "Pragma",
            "no-cache".parse().map_err(|e| format!("header error: {e}"))?,
        );
        headers.insert(
            "Cache-Control",
            "no-cache".parse().map_err(|e| format!("header error: {e}"))?,
        );
        headers.insert(
            "Accept-Encoding",
            "gzip, deflate, br, zstd"
                .parse()
                .map_err(|e| format!("header error: {e}"))?,
        );
        headers.insert(
            "Accept-Language",
            "en-US,en;q=0.9"
                .parse()
                .map_err(|e| format!("header error: {e}"))?,
        );
        headers.insert(
            "Cookie",
            format!("muid={muid};")
                .parse()
                .map_err(|e| format!("header error: {e}"))?,
        );
    }

    let (mut ws_stream, _) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|e| format!("Edge TTS WebSocket 连接失败: {e}"))?;

    let timestamp = chrono::Utc::now().to_rfc3339();
    let config_msg = format!(
        "X-Timestamp:{timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}}}}}\r\n"
    );
    ws_stream
        .send(WsMessage::Text(config_msg.into()))
        .await
        .map_err(|e| format!("发送 Edge speech.config 失败: {e}"))?;

    let ssml = build_edge_ssml(text, voice, rate, pitch);
    let ssml_msg = format!(
        "X-RequestId:{req_id}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{timestamp}\r\nPath:ssml\r\n\r\n{ssml}"
    );
    ws_stream
        .send(WsMessage::Text(ssml_msg.into()))
        .await
        .map_err(|e| format!("发送 Edge SSML 失败: {e}"))?;

    let mut mp3_bytes = Vec::with_capacity(32 * 1024);
    while let Some(frame) = ws_stream.next().await {
        match frame {
            Ok(WsMessage::Binary(bin)) => {
                if bin.len() < 2 {
                    continue;
                }
                let header_len = u16::from_be_bytes([bin[0], bin[1]]) as usize;
                let payload_start = 2 + header_len;
                if payload_start <= bin.len() {
                    let header_text = String::from_utf8_lossy(&bin[2..payload_start]);
                    if header_text.contains("Path:audio") {
                        mp3_bytes.extend_from_slice(&bin[payload_start..]);
                    }
                }
            }
            Ok(WsMessage::Text(txt)) => {
                if txt.contains("Path:turn.end") {
                    break;
                }
            }
            Ok(WsMessage::Close(_)) => break,
            Ok(_) => {}
            Err(e) => {
                if !mp3_bytes.is_empty() {
                    break;
                }
                return Err(format!("Edge TTS 接收音频流中断: {e}"));
            }
        }
    }
    let _ = ws_stream.close(None).await;

    if mp3_bytes.is_empty() {
        return Err("Edge TTS 未返回有效音频数据".into());
    }
    Ok(mp3_bytes)
}

async fn synthesize_macos_native(
    text: &str,
    voice: &str,
    rate: f32,
) -> Result<(Vec<u8>, String, String), String> {
    if !cfg!(target_os = "macos") {
        return Err("当前系统不支持 macOS 原生离线语音".into());
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let tmp_dir = std::env::temp_dir();
    let aiff_path = tmp_dir.join(format!("orrery-tts-{id}.aiff"));
    let m4a_path = tmp_dir.join(format!("orrery-tts-{id}.m4a"));

    let wpm = (185.0 * rate.clamp(0.5, 2.0)).round() as u32;
    let try_voice = voice.trim();
    let mut used_voice = if try_voice.is_empty() {
        "Tingting".to_string()
    } else {
        try_voice.to_string()
    };

    let status = Command::new("/usr/bin/say")
        .arg("-v")
        .arg(&used_voice)
        .arg("-r")
        .arg(wpm.to_string())
        .arg("-o")
        .arg(&aiff_path)
        .arg("--")
        .arg(text)
        .output()
        .await
        .map_err(|e| format!("调用 macOS say 失败: {e}"))?;

    if !status.status.success() {
        // Fallback to default system voice if selected voice name isn't installed
        used_voice = "System Default".into();
        let retry = Command::new("/usr/bin/say")
            .arg("-r")
            .arg(wpm.to_string())
            .arg("-o")
            .arg(&aiff_path)
            .arg("--")
            .arg(text)
            .output()
            .await
            .map_err(|e| format!("调用 macOS 默认语音失败: {e}"))?;
        if !retry.status.success() {
            let _ = std::fs::remove_file(&aiff_path);
            return Err(format!(
                "macOS say 合成失败: {}",
                String::from_utf8_lossy(&retry.stderr).trim()
            ));
        }
    }

    // Convert AIFF -> compact AAC M4A for fast WebAudio decode & real-time 3D lip-sync
    let conv = Command::new("/usr/bin/afconvert")
        .arg("-f")
        .arg("m4af")
        .arg("-d")
        .arg("aac")
        .arg(&aiff_path)
        .arg(&m4a_path)
        .output()
        .await;

    let _ = std::fs::remove_file(&aiff_path);
    match conv {
        Ok(out) if out.status.success() && m4a_path.is_file() => {
            let bytes = std::fs::read(&m4a_path)
                .map_err(|e| format!("读取本地语音音频失败: {e}"))?;
            let _ = std::fs::remove_file(&m4a_path);
            Ok((bytes, "audio/mp4".into(), used_voice))
        }
        Ok(out) => {
            let _ = std::fs::remove_file(&m4a_path);
            Err(format!(
                "音频转码失败: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ))
        }
        Err(e) => {
            let _ = std::fs::remove_file(&m4a_path);
            Err(format!("调用 afconvert 失败: {e}"))
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn synthesize_openai_speech(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    text: &str,
    rate: f32,
    instructions: Option<&str>,
) -> Result<(Vec<u8>, String), String> {
    let trimmed = base_url.trim_end_matches('/');
    let endpoint = if trimmed.ends_with("/audio/speech") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/audio/speech")
    };

    let mut body = serde_json::json!({
        "model": model,
        "input": text,
        "voice": voice,
        "response_format": "mp3",
        "speed": rate.clamp(0.25, 4.0),
    });
    if let Some(instr) = instructions
        && !instr.trim().is_empty()
        && model.to_ascii_lowercase().contains("gpt-4o")
        && let Some(obj) = body.as_object_mut()
    {
        obj.insert(
            "instructions".into(),
            serde_json::Value::String(instr.trim().to_string()),
        );
    }

    let mut req = http
        .post(&endpoint)
        .timeout(Duration::from_secs(45))
        .header("Content-Type", "application/json");
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }

    let resp = req
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求 TTS 接口失败（{endpoint}）: {e}"))?;

    let status = resp.status();
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mpeg")
        .to_string();

    if !status.is_success() {
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "TTS 服务返回错误 HTTP {}: {}",
            status.as_u16(),
            err_body.chars().take(280).collect::<String>()
        ));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取 TTS 音频响应失败: {e}"))?
        .to_vec();
    if bytes.is_empty() {
        return Err("TTS 接口返回了空音频".into());
    }
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("audio/mpeg")
        .trim()
        .to_string();
    Ok((bytes, mime))
}

#[allow(clippy::too_many_arguments)]
async fn synthesize_minimax(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    group_id: &str,
    model: &str,
    voice: &str,
    text: &str,
    rate: f32,
    pitch: f32,
    emotion: Option<&str>,
) -> Result<Vec<u8>, String> {
    let base = if base_url.trim().is_empty() {
        "https://api.minimaxi.com/v1/t2a_v2".to_string()
    } else {
        base_url.trim_end_matches('/').to_string()
    };
    let endpoint = if !group_id.trim().is_empty() && !base.contains("GroupId=") {
        format!("{base}?GroupId={}", url::form_urlencoded::byte_serialize(group_id.trim().as_bytes()).collect::<String>())
    } else {
        base
    };

    let pitch_int = pitch.clamp(-12.0, 12.0).round() as i32;
    let body = serde_json::json!({
        "model": model,
        "text": text,
        "stream": false,
        "voice_setting": {
            "voice_id": voice,
            "speed": rate.clamp(0.5, 2.0),
            "vol": 1.0,
            "pitch": pitch_int,
            "emotion": map_emotion_to_minimax(emotion),
        },
        "audio_setting": {
            "sample_rate": 32000,
            "bitrate": 128000,
            "format": "mp3",
            "channel": 1
        }
    });

    let resp = http
        .post(&endpoint)
        .timeout(Duration::from_secs(45))
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求 MiniMax 语音失败: {e}"))?;

    let status = resp.status();
    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 MiniMax 响应失败: {e}"))?;

    if !status.is_success() {
        return Err(format!("MiniMax HTTP {}: {}", status.as_u16(), payload));
    }
    if let Some(code) = payload.pointer("/base_resp/status_code").and_then(|v| v.as_i64())
        && code != 0
    {
        let msg = payload
            .pointer("/base_resp/status_msg")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown error");
        return Err(format!("MiniMax 语音合成失败（{code}）: {msg}"));
    }

    let hex_audio = payload
        .pointer("/data/audio")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "MiniMax 响应中缺少 data.audio 字段".to_string())?;
    hex::decode(hex_audio).map_err(|e| format!("解码 MiniMax 音频数据失败: {e}"))
}

async fn synthesize_fish_audio(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    reference_id: &str,
    text: &str,
) -> Result<Vec<u8>, String> {
    let endpoint = if base_url.trim().is_empty() {
        "https://api.fish.audio/v1/tts".to_string()
    } else {
        base_url.trim().to_string()
    };

    let mut payload = serde_json::json!({
        "text": text,
        "format": "mp3",
        "latency": "balanced",
    });
    if !reference_id.trim().is_empty()
        && let Some(obj) = payload.as_object_mut()
    {
        obj.insert(
            "reference_id".into(),
            serde_json::Value::String(reference_id.trim().to_string()),
        );
    }

    let resp = http
        .post(&endpoint)
        .timeout(Duration::from_secs(45))
        .bearer_auth(api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("请求 Fish Audio 失败: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Fish Audio HTTP {}: {}",
            status.as_u16(),
            err.chars().take(240).collect::<String>()
        ));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取 Fish Audio 音频失败: {e}"))?
        .to_vec();
    if bytes.is_empty() {
        return Err("Fish Audio 返回了空音频".into());
    }
    Ok(bytes)
}

async fn synthesize_elevenlabs(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    voice_id: &str,
    model_id: &str,
    text: &str,
) -> Result<Vec<u8>, String> {
    let base = if base_url.trim().is_empty() {
        "https://api.elevenlabs.io/v1"
    } else {
        base_url.trim_end_matches('/')
    };
    let endpoint = format!("{base}/text-to-speech/{voice_id}");
    let body = serde_json::json!({
        "text": text,
        "model_id": model_id,
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.78
        }
    });

    let resp = http
        .post(&endpoint)
        .timeout(Duration::from_secs(45))
        .header("xi-api-key", api_key)
        .header("Accept", "audio/mpeg")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求 ElevenLabs 失败: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!(
            "ElevenLabs HTTP {}: {}",
            status.as_u16(),
            err.chars().take(240).collect::<String>()
        ));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取 ElevenLabs 音频失败: {e}"))?
        .to_vec();
    if bytes.is_empty() {
        return Err("ElevenLabs 返回了空音频".into());
    }
    Ok(bytes)
}

/// Transcribe base64-encoded recorded audio (16kHz mono WAV or MP4/WebM) using configured STT engine.
pub async fn transcribe_audio(
    http: &reqwest::Client,
    audio_base64: &str,
    mime_type: &str,
    cfg: &CompanionVoiceConfig,
) -> Result<SttTranscribeResult, String> {
    let raw_bytes = base64::engine::general_purpose::STANDARD
        .decode(audio_base64.trim())
        .map_err(|e| format!("音频数据解码失败: {e}"))?;
    if raw_bytes.is_empty() {
        return Err("录音音频为空".into());
    }

    let provider = cfg.stt_provider.trim().to_ascii_lowercase();
    let lang = if cfg.stt_language.trim().is_empty() {
        "zh-CN"
    } else {
        cfg.stt_language.trim()
    };

    match provider.as_str() {
        "" | "macos_native" | "web_speech" => {
            let text = transcribe_macos_speech(&raw_bytes, mime_type, lang).await?;
            Ok(SttTranscribeResult {
                text,
                provider_used: "macos_native".into(),
            })
        }
        "local_whisper" => {
            if !cfg.stt_base_url.trim().is_empty() {
                let model = if cfg.stt_model.trim().is_empty() {
                    "whisper-1"
                } else {
                    cfg.stt_model.trim()
                };
                let text = transcribe_openai_multipart(
                    http,
                    cfg.stt_base_url.trim(),
                    cfg.stt_api_key.trim(),
                    model,
                    lang,
                    raw_bytes,
                    mime_type,
                )
                .await?;
                Ok(SttTranscribeResult {
                    text,
                    provider_used: "local_whisper".into(),
                })
            } else {
                let text = transcribe_local_whisper_cli(&raw_bytes, mime_type, lang).await?;
                Ok(SttTranscribeResult {
                    text,
                    provider_used: "local_whisper".into(),
                })
            }
        }
        "openai_whisper" => {
            let api_key = cfg.stt_api_key.trim();
            if api_key.is_empty() {
                return Err("请先在语音设置中填写语音识别（Whisper）API Key".into());
            }
            let base = if cfg.stt_base_url.trim().is_empty() {
                "https://api.openai.com/v1"
            } else {
                cfg.stt_base_url.trim()
            };
            let model = if cfg.stt_model.trim().is_empty() {
                "whisper-1"
            } else {
                cfg.stt_model.trim()
            };
            let text = transcribe_openai_multipart(
                http,
                base,
                api_key,
                model,
                lang,
                raw_bytes,
                mime_type,
            )
            .await?;
            Ok(SttTranscribeResult {
                text,
                provider_used: "openai_whisper".into(),
            })
        }
        other => Err(format!("未知的语音识别引擎: {other}")),
    }
}

fn ext_for_mime(mime_type: &str) -> &'static str {
    let lower = mime_type.to_ascii_lowercase();
    if lower.contains("wav") {
        "wav"
    } else if lower.contains("mp4") || lower.contains("m4a") {
        "m4a"
    } else if lower.contains("webm") {
        "webm"
    } else if lower.contains("mpeg") || lower.contains("mp3") {
        "mp3"
    } else {
        "wav"
    }
}

#[cfg(target_os = "macos")]
mod native_macos_voice {
    use std::ffi::{c_char, CStr, CString};
    use std::path::PathBuf;
    use std::sync::Mutex;

    unsafe extern "C" {
        fn orrery_mic_auth_status() -> i32;
        fn orrery_speech_auth_status() -> i32;
        fn orrery_mic_start(wav_path: *const c_char, err_buf: *mut c_char, err_len: usize) -> i32;
        fn orrery_mic_level() -> f32;
        fn orrery_mic_stop() -> i32;
        fn orrery_mic_cancel();
        fn orrery_speech_transcribe(
            wav_path: *const c_char,
            locale_id: *const c_char,
            out_buf: *mut c_char,
            out_len: usize,
            err_buf: *mut c_char,
            err_len: usize,
        ) -> i32;
    }

    static ACTIVE_WAV_PATH: Mutex<Option<PathBuf>> = Mutex::new(None);

    pub fn mic_auth_status() -> i32 {
        unsafe { orrery_mic_auth_status() }
    }

    pub fn speech_auth_status() -> i32 {
        unsafe { orrery_speech_auth_status() }
    }

    pub fn start_recording() -> Result<PathBuf, String> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let wav_path = std::env::temp_dir().join(format!("orrery-mic-{id}.wav"));
        let c_path = CString::new(wav_path.to_string_lossy().as_ref())
            .map_err(|_| "录音路径包含非法字符".to_string())?;
        let mut err_buf = vec![0u8; 512];
        let rc = unsafe {
            orrery_mic_start(
                c_path.as_ptr(),
                err_buf.as_mut_ptr().cast::<c_char>(),
                err_buf.len(),
            )
        };
        if rc != 0 {
            let msg = unsafe { CStr::from_ptr(err_buf.as_ptr().cast::<c_char>()) }
                .to_string_lossy()
                .trim()
                .to_string();
            return Err(if msg.is_empty() {
                format!("启动原生麦克风录音失败 (code={rc})")
            } else {
                msg
            });
        }
        if let Ok(mut slot) = ACTIVE_WAV_PATH.lock() {
            if let Some(old) = slot.replace(wav_path.clone()) {
                let _ = std::fs::remove_file(old);
            }
        }
        Ok(wav_path)
    }

    pub fn live_level() -> f32 {
        unsafe { orrery_mic_level() }
    }

    pub fn stop_recording_bytes() -> Result<Vec<u8>, String> {
        let _ = unsafe { orrery_mic_stop() };
        let path = ACTIVE_WAV_PATH
            .lock()
            .ok()
            .and_then(|mut g| g.take())
            .ok_or_else(|| "当前没有正在进行的原生录音".to_string())?;
        // Small grace period for AVAudioRecorder file header flush
        std::thread::sleep(std::time::Duration::from_millis(60));
        let bytes = std::fs::read(&path).map_err(|e| format!("读取录音文件失败: {e}"))?;
        let _ = std::fs::remove_file(&path);
        if bytes.len() <= 44 {
            return Err("录音时间过短或未采集到声音，请再说一次".into());
        }
        Ok(bytes)
    }

    pub fn cancel_recording() {
        unsafe { orrery_mic_cancel() };
        if let Ok(mut slot) = ACTIVE_WAV_PATH.lock()
            && let Some(p) = slot.take()
        {
            let _ = std::fs::remove_file(p);
        }
    }

    pub fn transcribe_file(wav_path: &std::path::Path, locale: &str) -> Result<String, String> {
        let c_path = CString::new(wav_path.to_string_lossy().as_ref())
            .map_err(|_| "音频路径包含非法字符".to_string())?;
        let c_locale = CString::new(locale).unwrap_or_else(|_| CString::new("zh-CN").unwrap());
        let mut out_buf = vec![0u8; 16384];
        let mut err_buf = vec![0u8; 512];
        let rc = unsafe {
            orrery_speech_transcribe(
                c_path.as_ptr(),
                c_locale.as_ptr(),
                out_buf.as_mut_ptr().cast::<c_char>(),
                out_buf.len(),
                err_buf.as_mut_ptr().cast::<c_char>(),
                err_buf.len(),
            )
        };
        if rc != 0 {
            let msg = unsafe { CStr::from_ptr(err_buf.as_ptr().cast::<c_char>()) }
                .to_string_lossy()
                .trim()
                .to_string();
            return Err(if msg.is_empty() {
                format!("macOS 语音识别失败 (code={rc})")
            } else {
                msg
            });
        }
        let txt = unsafe { CStr::from_ptr(out_buf.as_ptr().cast::<c_char>()) }
            .to_string_lossy()
            .trim()
            .to_string();
        Ok(txt)
    }
}

pub fn native_mic_auth_status() -> i32 {
    #[cfg(target_os = "macos")]
    {
        native_macos_voice::mic_auth_status()
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

pub fn native_speech_auth_status() -> i32 {
    #[cfg(target_os = "macos")]
    {
        native_macos_voice::speech_auth_status()
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

/// Returns true only when a local Whisper model file is already downloaded on disk
/// so auto-fallback never stalls silently trying to download 140MB+ weights.
pub fn has_local_whisper_model() -> bool {
    if let Ok(home) = std::env::var("HOME") {
        let whisper_cache = PathBuf::from(&home).join(".cache").join("whisper");
        if let Ok(entries) = std::fs::read_dir(&whisper_cache) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                if name.ends_with(".pt") || name.ends_with(".bin") {
                    return true;
                }
            }
        }
        let ggml_dir = PathBuf::from(&home).join(".local").join("share").join("whisper-cpp");
        if let Ok(entries) = std::fs::read_dir(&ggml_dir) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                if name.ends_with(".bin") {
                    return true;
                }
            }
        }
    }
    false
}

/// Fast pre-flight check before starting recording so users immediately get a clear
/// "不支持/未配置" notice instead of recording into a dead end.
pub fn check_stt_readiness(cfg: &CompanionVoiceConfig) -> Result<(), String> {
    let provider = cfg.stt_provider.trim().to_ascii_lowercase();
    match provider.as_str() {
        "openai_whisper" => {
            if cfg.stt_api_key.trim().is_empty() {
                return Err(
                    "当前不支持语音输入：未配置云端 Whisper API Key，请先在「伴侣语音设置」填写 Key 或切换为 macOS 原生语音识别"
                        .into(),
                );
            }
            Ok(())
        }
        "local_whisper" => {
            if cfg.stt_base_url.trim().is_empty()
                && (find_local_whisper_bin().is_none() || !has_local_whisper_model())
            {
                return Err(
                    "当前不支持本地 Whisper：未检测到已下载的本地语音模型，也未填写本地 Whisper 服务地址。请切换到 macOS 原生语音识别，或在「伴侣语音设置」配置服务地址"
                        .into(),
                );
            }
            Ok(())
        }
        "" | "macos_native" | "web_speech" => {
            #[cfg(target_os = "macos")]
            {
                let speech_st = native_speech_auth_status();
                // 1 = Denied, 2 = Restricted
                if (speech_st == 1 || speech_st == 2) && !has_local_whisper_model() {
                    return Err(
                        "语音输入未开启：请在「系统设置 → 隐私与安全性 → 语音识别」勾选 Orrery，或在「伴侣语音设置」配置 Whisper 接口"
                            .into(),
                    );
                }
                Ok(())
            }
            #[cfg(not(target_os = "macos"))]
            {
                Err("当前系统暂不支持原生语音识别，请在「伴侣语音设置」配置 Whisper 接口".into())
            }
        }
        other => Err(format!("暂不支持该语音识别引擎: {other}")),
    }
}

pub fn start_native_mic_recording() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        native_macos_voice::start_recording().map(|_| ())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("原生麦克风录音仅支持 macOS".into())
    }
}

pub fn native_mic_level() -> f32 {
    #[cfg(target_os = "macos")]
    {
        native_macos_voice::live_level()
    }
    #[cfg(not(target_os = "macos"))]
    {
        -1.0
    }
}

pub fn stop_native_mic_wav_bytes() -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    {
        native_macos_voice::stop_recording_bytes()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("原生麦克风录音仅支持 macOS".into())
    }
}

pub fn cancel_native_mic_recording() {
    #[cfg(target_os = "macos")]
    {
        native_macos_voice::cancel_recording();
    }
}

async fn transcribe_macos_speech(
    audio_bytes: &[u8],
    mime_type: &str,
    locale: &str,
) -> Result<String, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (audio_bytes, mime_type, locale);
        return Err("macOS 原生语音识别仅支持 macOS".into());
    }
    #[cfg(target_os = "macos")]
    {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let tmp_dir = std::env::temp_dir();
        let ext = ext_for_mime(mime_type);
        let audio_path = tmp_dir.join(format!("orrery-stt-{id}.{ext}"));
        std::fs::write(&audio_path, audio_bytes)
            .map_err(|e| format!("写入临时录音文件失败: {e}"))?;

        let path_clone = audio_path.clone();
        let loc_owned = locale.to_string();
        let native_res = tokio::task::spawn_blocking(move || {
            native_macos_voice::transcribe_file(&path_clone, &loc_owned)
        })
        .await
        .map_err(|e| format!("macOS 语音识别线程异常: {e}"))?;

        let _ = std::fs::remove_file(&audio_path);

        match native_res {
            Ok(text) => Ok(text),
            Err(native_err) => {
                // Only auto-fallback to local whisper CLI when a model is already cached on disk
                // so we never hang silently trying to download 140MB+ weights.
                if find_local_whisper_bin().is_some() && has_local_whisper_model() {
                    if let Ok(whisper_text) =
                        transcribe_local_whisper_cli(audio_bytes, mime_type, locale).await
                        && !whisper_text.trim().is_empty()
                    {
                        return Ok(whisper_text);
                    }
                }
                Err(format!(
                    "暂不支持语音转文字（{native_err}）。可在系统设置开启「语音识别/听写」，或在「伴侣语音设置」配置 Whisper 接口"
                ))
            }
        }
    }
}

async fn transcribe_local_whisper_cli(
    audio_bytes: &[u8],
    mime_type: &str,
    locale: &str,
) -> Result<String, String> {
    let Some(bin) = find_local_whisper_bin() else {
        return Err(
            "未检测到本地 whisper-cli / whisper 命令；可运行 `brew install whisper-cpp` 或在下方填写本地 Whisper/SenseVoice 服务地址（如 http://127.0.0.1:8000/v1）"
                .into(),
        );
    };

    let id = uuid::Uuid::new_v4().simple().to_string();
    let tmp_dir = std::env::temp_dir().join(format!("orrery-whisper-{id}"));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;
    let ext = ext_for_mime(mime_type);
    let audio_path = tmp_dir.join(format!("input.{ext}"));
    std::fs::write(&audio_path, audio_bytes).map_err(|e| format!("写入临时录音失败: {e}"))?;

    let short_lang = locale.split(['-', '_']).next().unwrap_or("zh");
    let is_whisper_cpp = bin.ends_with("whisper-cli");
    // Ensure Homebrew /usr/local/bin + /opt/homebrew/bin are in PATH so `whisper` finds `ffmpeg`
    // even when Orrery.app is launched from Finder/Spotlight.
    let base_path = std::env::var("PATH").unwrap_or_default();
    let enriched_path = format!("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:{base_path}");

    let output = if is_whisper_cpp {
        Command::new(&bin)
            .env("PATH", &enriched_path)
            .arg("-f")
            .arg(&audio_path)
            .arg("-l")
            .arg(short_lang)
            .arg("--no-timestamps")
            .output()
            .await
    } else {
        Command::new(&bin)
            .env("PATH", &enriched_path)
            .arg(&audio_path)
            .arg("--language")
            .arg(short_lang)
            .arg("--model")
            .arg("base")
            .arg("--output_format")
            .arg("txt")
            .arg("--output_dir")
            .arg(&tmp_dir)
            .output()
            .await
    };

    let result = match output {
        Ok(out) if out.status.success() => {
            let txt_file = tmp_dir.join("input.txt");
            if txt_file.is_file() {
                std::fs::read_to_string(&txt_file)
                    .map(|s| s.trim().to_string())
                    .map_err(|e| format!("读取 Whisper 识别结果失败: {e}"))
            } else {
                Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
            }
        }
        Ok(out) => Err(format!(
            "本地 Whisper 识别失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )),
        Err(e) => Err(format!("启动本地 Whisper 失败: {e}")),
    };

    let _ = std::fs::remove_dir_all(&tmp_dir);
    result
}

async fn transcribe_openai_multipart(
    http: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    model: &str,
    locale: &str,
    audio_bytes: Vec<u8>,
    mime_type: &str,
) -> Result<String, String> {
    let trimmed = base_url.trim_end_matches('/');
    let endpoint = if trimmed.ends_with("/audio/transcriptions") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/audio/transcriptions")
    };

    let ext = ext_for_mime(mime_type);
    let short_lang = locale.split(['-', '_']).next().unwrap_or("zh");

    let file_part = reqwest::multipart::Part::bytes(audio_bytes)
        .file_name(format!("recording.{ext}"))
        .mime_str(if mime_type.trim().is_empty() {
            "audio/wav"
        } else {
            mime_type.trim()
        })
        .map_err(|e| format!("构造音频表单失败: {e}"))?;

    let form = reqwest::multipart::Form::new()
        .part("file", file_part)
        .text("model", model.to_string())
        .text("language", short_lang.to_string());

    let mut req = http
        .post(&endpoint)
        .timeout(Duration::from_secs(45))
        .multipart(form);
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("请求语音识别接口失败（{endpoint}）: {e}"))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "语音识别服务 HTTP {}: {}",
            status.as_u16(),
            body_text.chars().take(280).collect::<String>()
        ));
    }

    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&body_text)
        && let Some(text) = json.get("text").and_then(|v| v.as_str())
    {
        return Ok(text.trim().to_string());
    }
    Ok(body_text.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_text_for_speech_strips_code_blocks_links_stage_actions_and_markdown() {
        let raw = "## 早安呀！\n（轻轻歪头眨眨眼）今天记得喝水，详情看 [日程说明](https://example.com/a) 和 https://foo.bar/baz\n```rust\nfn main() {}\n```\n**加油** `cargo test`！";
        let cleaned = clean_text_for_speech(raw);
        assert!(cleaned.contains("早安呀！"));
        assert!(cleaned.contains("日程说明"));
        assert!(cleaned.contains("加油 cargo test！"));
        assert!(!cleaned.contains("轻轻歪头"));
        assert!(!cleaned.contains("fn main"));
        assert!(!cleaned.contains("https://"));
        assert!(!cleaned.contains("**"));
    }

    #[test]
    fn compute_edge_sec_ms_gec_v2_matches_reference_vector() {
        let a = compute_edge_sec_ms_gec(1_700_000_110);
        let b = compute_edge_sec_ms_gec(1_700_000_350); // Same 5-minute bucket
        let c = compute_edge_sec_ms_gec(1_700_000_450); // Next 5-minute bucket
        assert_eq!(
            a,
            "0919602B5750900A-EC9DD394F23CB5635CF62A0E8E24136DCD32B26D10C543B10082E482D7516397"
        );
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn build_edge_ssml_escapes_xml_and_formats_prosody() {
        let ssml = build_edge_ssml("1 < 2 & 'hi'", "zh-CN-XiaoxiaoNeural", 1.15, -4.0);
        assert!(ssml.contains("1 &lt; 2 &amp; &apos;hi&apos;"));
        assert!(ssml.contains("rate='+15%'"));
        assert!(ssml.contains("pitch='-4Hz'"));
        assert!(ssml.contains("voice name='zh-CN-XiaoxiaoNeural'"));
    }

    #[test]
    fn parse_macos_say_voices_prioritizes_chinese_voices() {
        let sample = "Albert              en_US    # Hello\nEddy (中文（中国大陆）) zh_CN # 你好\nMeijia              zh_TW    # 你好\nTingting            zh_CN    # 你好\n";
        let voices = parse_macos_say_voices(sample);
        assert_eq!(voices[0], "Tingting");
        assert_eq!(voices[1], "Meijia");
        assert!(voices.iter().any(|v| v.starts_with("Eddy")));
    }

    #[test]
    fn map_emotion_to_minimax_maps_known_companion_emotions() {
        assert_eq!(map_emotion_to_minimax(Some("affectionate")), "happy");
        assert_eq!(map_emotion_to_minimax(Some("pouty")), "angry");
        assert_eq!(map_emotion_to_minimax(Some("concerned")), "sad");
        assert_eq!(map_emotion_to_minimax(Some("sleepy")), "neutral");
    }

    #[tokio::test]
    #[ignore]
    async fn live_smoke_edge_free_and_macos_native_synthesize_real_audio() {
        let http = reqwest::Client::new();
        let mut edge_cfg = CompanionVoiceConfig::default();
        edge_cfg.tts_provider = "edge_free".into();
        edge_cfg.tts_voice = "zh-CN-XiaoxiaoNeural".into();
        let edge_res = synthesize_speech(&http, "你好呀，我是你的伴侣。", Some("happy"), &edge_cfg)
            .await
            .expect("edge_free synthesis");
        println!(
            "edge_free -> provider={} voice={} mime={} bytes_b64={} fallback={:?}",
            edge_res.provider_used,
            edge_res.voice_used,
            edge_res.mime_type,
            edge_res.audio_base64.len(),
            edge_res.fallback_note
        );
        assert!(edge_res.audio_base64.len() > 2000);

        let mut mac_cfg = CompanionVoiceConfig::default();
        mac_cfg.tts_provider = "macos_native".into();
        mac_cfg.tts_voice = "Tingting".into();
        let mac_res = synthesize_speech(&http, "本地离线语音测试通过。", None, &mac_cfg)
            .await
            .expect("macos_native synthesis");
        println!(
            "macos_native -> provider={} voice={} mime={} bytes_b64={}",
            mac_res.provider_used,
            mac_res.voice_used,
            mac_res.mime_type,
            mac_res.audio_base64.len()
        );
        assert!(mac_res.audio_base64.len() > 2000);
    }
}
