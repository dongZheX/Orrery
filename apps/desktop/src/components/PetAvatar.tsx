import { lazy, Suspense, useEffect, useId, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "../api";
import {
  AI_CHARACTER_3D_AVATARS,
  findAiCharacter3DAvatar,
} from "../utils/aiCharacterAvatars";
import type {
  AutonomousMotionCadence,
  ThreeAvatarAction,
} from "../utils/avatarMotionEngine";
import type { RigAdapterSummary } from "../utils/avatarRigAdapter";
import type {
  CompanionCareConfig,
  CompanionReminder,
  CustomAvatarDescriptor,
  PetAccessory,
  PetEmotion,
  PetInteractionAction,
  PetPersonality,
  PetSkin,
  PetSpecies,
  PetState,
} from "../types";

export type Pet3DAnimalBreedId =
  | "pet3d:dog-golden"
  | "pet3d:dog-labrador"
  | "pet3d:dog-shiba"
  | "pet3d:dog-corgi"
  | "pet3d:cat-duo"
  | "pet3d:cat-abyssinian"
  | "pet3d:cat-bsh-cream"
  | "pet3d:cat-ragdoll";

const LazyThreeAvatarRenderer = lazy(() => import("./ThreeAvatarRenderer"));

let customAvatarsCache: CustomAvatarDescriptor[] = [];
let customAvatarsLoaded = false;
let customAvatarsPending: Promise<CustomAvatarDescriptor[]> | null = null;
let customAvatarsListenerBound = false;
const customAvatarSubscribers = new Set<
  (list: CustomAvatarDescriptor[]) => void
>();

function notifyCustomAvatarSubscribers(list: CustomAvatarDescriptor[]): void {
  customAvatarsCache = list;
  customAvatarsLoaded = true;
  for (const sub of customAvatarSubscribers) {
    sub(list);
  }
}

export async function refreshCustomAvatars(): Promise<
  CustomAvatarDescriptor[]
> {
  if (!isTauriRuntime()) {
    customAvatarsLoaded = true;
    return customAvatarsCache;
  }
  try {
    const list = await api.listCustomAvatars();
    const safe = Array.isArray(list) ? list : [];
    notifyCustomAvatarSubscribers(safe);
    return safe;
  } catch {
    customAvatarsLoaded = true;
    return customAvatarsCache;
  }
}

function ensureCustomAvatarsInitialized(): void {
  if (!isTauriRuntime()) return;
  if (!customAvatarsListenerBound) {
    customAvatarsListenerBound = true;
    listen<unknown>("custom-avatars-updated", (ev) => {
      if (Array.isArray(ev.payload)) {
        notifyCustomAvatarSubscribers(ev.payload as CustomAvatarDescriptor[]);
      } else {
        void refreshCustomAvatars();
      }
    }).catch(() => {
      customAvatarsListenerBound = false;
    });
  }
  if (!customAvatarsLoaded && !customAvatarsPending) {
    customAvatarsPending = refreshCustomAvatars().finally(() => {
      customAvatarsPending = null;
    });
  }
}

export function useCustomAvatars(): CustomAvatarDescriptor[] {
  const [avatars, setAvatars] =
    useState<CustomAvatarDescriptor[]>(customAvatarsCache);

  useEffect(() => {
    ensureCustomAvatarsInitialized();
    const onUpdate = (next: CustomAvatarDescriptor[]) => setAvatars(next);
    customAvatarSubscribers.add(onUpdate);
    setAvatars(customAvatarsCache);
    return () => {
      customAvatarSubscribers.delete(onUpdate);
    };
  }, []);

  return avatars;
}

export type PetMoodPose =
  | "idle"
  | "thinking"
  | "coding"
  | "designing"
  | "browsing"
  | "automating"
  | "approval"
  | "error"
  | "celebrate"
  | "sleeping"
  | "hungry"
  | "happy";

export interface PetEvolutionStage {
  id: 1 | 2 | 3 | 4;
  title: string;
  minLevel: number;
  nextLevel: number | null;
  subtitle: string;
  perk: string;
}

export const PET_EVOLUTION_STAGES: PetEvolutionStage[] = [
  {
    id: 1,
    title: "星尘幼灵",
    minLevel: 1,
    nextLevel: 5,
    subtitle: "初生星辉，伴你启程",
    perk: "单星轨环 · 初生星芒伴星",
  },
  {
    id: 2,
    title: "星轨行者",
    minLevel: 5,
    nextLevel: 12,
    subtitle: "双环初成，默契同行",
    perk: "星灵耳翼 · 双倾角星轨与双月",
  },
  {
    id: 3,
    title: "造物星匠",
    minLevel: 12,
    nextLevel: 25,
    subtitle: "星盘精微，匠心共创",
    perk: "精密星盘刻度 · 三星共轨 · 暖辉光晕",
  },
  {
    id: 4,
    title: "穹宇星灵",
    minLevel: 25,
    nextLevel: null,
    subtitle: "万象谐振，星穹长明",
    perk: "谐振棱镜光环 · 尾迹星尘辉光",
  },
];

export interface PetSpeciesMeta {
  id: PetSpecies;
  label: string;
  tag: string;
  description: string;
}

export const PET_SPECIES: PetSpeciesMeta[] = [
  {
    id: "anime_girl",
    label: "星语美少女",
    tag: "AI 女友",
    description: "精致日系二次元女友半身立绘，丝滑长发高光环、宝石星眸、柔雾腮红与针织丝带装",
  },
  {
    id: "anime_prince",
    label: "星穹王子",
    tag: "AI 王子 · 男",
    description: "精致银发蓝眸贵族王子半身形象，金线高领礼服、星蓝披肩与绅士互动反馈",
  },
  {
    id: "puppy",
    label: "元气小狗",
    tag: "忠犬暖萌",
    description: "暖萌柴犬/柯基小狗，摇尾巴、立耳微动与软糯肉垫互动",
  },
  {
    id: "kitten",
    label: "软萌小猫",
    tag: "治愈呼噜",
    description: "软萌三花/奶油小猫，尖耳轻抖、猫须摆尾与治愈呼噜特效",
  },
  {
    id: "orb",
    label: "星轨星灵",
    tag: "经典形态",
    description: "经典暖陶土双环星轨小精灵，随等级进化解锁星盘光环",
  },
];

export interface Pet3DAnimalBreedMeta {
  id: Pet3DAnimalBreedId;
  species: "puppy" | "kitten";
  name: string;
  tag: string;
  description: string;
  accentColor: string;
  imageUrl: string;
  modelUrl: string;
}

export const PET_3D_ANIMAL_BREEDS: Pet3DAnimalBreedMeta[] = [
  {
    id: "pet3d:dog-golden",
    species: "puppy",
    name: "金毛寻回犬",
    tag: "3D 萌犬",
    description: "暖蜜金色长毛、软垂双耳与蓬松奶油围脖，温柔笑眼",
    accentColor: "#E3A84E",
    imageUrl: "/avatars/breeds/dog-golden.jpg",
    modelUrl: "/avatars/breeds/dog-golden.glb",
  },
  {
    id: "pet3d:dog-labrador",
    species: "puppy",
    name: "拉布拉多",
    tag: "3D 萌犬",
    description: "顺滑香槟奶白被毛、软垂耳与圆润大眼，忠诚又活泼",
    accentColor: "#DFC89B",
    imageUrl: "/avatars/breeds/dog-labrador.jpg",
    modelUrl: "/avatars/breeds/dog-labrador.glb",
  },
  {
    id: "pet3d:dog-shiba",
    species: "puppy",
    name: "元气柴犬",
    tag: "3D 萌犬",
    description: "浓郁赤柴毛色、奶油腮帮与豆豆眉、标志甜甜圈卷尾",
    accentColor: "#D87638",
    imageUrl: "/avatars/breeds/dog-shiba.jpg",
    modelUrl: "/avatars/breeds/dog-shiba.glb",
  },
  {
    id: "pet3d:dog-corgi",
    species: "puppy",
    name: "短腿柯基",
    tag: "3D 萌犬",
    description: "杏色通鼻线与蓬松白围脖、超大灵动雷达耳与微笑脸",
    accentColor: "#E49248",
    imageUrl: "/avatars/breeds/dog-corgi.jpg",
    modelUrl: "/avatars/breeds/dog-corgi.glb",
  },
  {
    id: "pet3d:cat-duo",
    species: "kitten",
    name: "双猫同框（阿比 & 乳白）",
    tag: "3D 双猫",
    description: "红棕阿比西尼亚与奶油英短乳白依偎同框，毛绒治愈双倍陪伴",
    accentColor: "#D97757",
    imageUrl: "/avatars/breeds/cat-duo.jpg",
    modelUrl: "/avatars/breeds/cat-duo.glb",
  },
  {
    id: "pet3d:cat-abyssinian",
    species: "kitten",
    name: "阿比西尼亚猫",
    tag: "3D 萌猫",
    description: "红棕肉桂色短毛与深棕背线、杯状大耳与明澈琥珀眼",
    accentColor: "#B95F36",
    imageUrl: "/avatars/breeds/cat-abyssinian.jpg",
    modelUrl: "/avatars/breeds/cat-abyssinian.glb",
  },
  {
    id: "pet3d:cat-bsh-cream",
    species: "kitten",
    name: "英短乳白",
    tag: "3D 萌猫",
    description: "圆润奶油杏色发腮大脸、雪白围兜与白手套、金铜大眼",
    accentColor: "#E8C79B",
    imageUrl: "/avatars/breeds/cat-bsh-cream.jpg",
    modelUrl: "/avatars/breeds/cat-bsh-cream.glb",
  },
  {
    id: "pet3d:cat-ragdoll",
    species: "kitten",
    name: "蓝眸布偶猫",
    tag: "3D 萌猫",
    description: "蓬松雪白长毛围脖、柔和海豹重点色面具与璀璨蓝宝石星眸",
    accentColor: "#4592EA",
    imageUrl: "/avatars/breeds/cat-ragdoll.jpg",
    modelUrl: "/avatars/breeds/cat-ragdoll.glb",
  },
];

export const PRESET_3D_AVATAR_THUMBNAILS: Record<string, string> = {
  "vroid-chinatsu": "/avatars/presets/vroid-chinatsu.jpg",
  "vroid-hoshiri": "/avatars/presets/vroid-hoshiri.jpg",
  "vroid-fumiriya": "/avatars/presets/vroid-fumiriya.jpg",
  "vroid-victoria": "/avatars/presets/vroid-victoria.jpg",
  "vroid-vita": "/avatars/presets/vroid-vita.jpg",
  "vroid-vivi": "/avatars/presets/vroid-vivi.jpg",
  "vroid-shibu": "/avatars/presets/vroid-shibu.jpg",
  "vroid-darkness-shibu": "/avatars/presets/vroid-darkness-shibu.jpg",
  "vroid-shino": "/avatars/presets/vroid-shino.jpg",
  "vroid-ren": "/avatars/presets/vroid-ren.jpg",
  "my-cats-duo-3d": "/avatars/breeds/cat-duo.jpg",
  "my-cat-abyssinian-3d": "/avatars/breeds/cat-abyssinian.jpg",
  "my-cat-bsh-cream-3d": "/avatars/breeds/cat-bsh-cream.jpg",
};

export function getAvatarThumbnailUrl(
  avatarId?: string | null,
  customAvatar?: CustomAvatarDescriptor | null
): string | null {
  if (avatarId) {
    if (avatarId.startsWith("ai3d:")) {
      const aiChar = findAiCharacter3DAvatar(avatarId);
      if (aiChar?.imageUrl) return aiChar.imageUrl;
    }
    if (avatarId.startsWith("pet3d:")) {
      const breed = PET_3D_ANIMAL_BREEDS.find((b) => b.id === avatarId);
      if (breed?.imageUrl) return breed.imageUrl;
    }
    const presetThumb = PRESET_3D_AVATAR_THUMBNAILS[avatarId];
    if (presetThumb) return presetThumb;
  }
  if (customAvatar) {
    if (customAvatar.kind === "sprite" && customAvatar.model_url) {
      return customAvatar.model_url;
    }
    const embeddedThumb =
      customAvatar.emotion_urls?.thumbnail ||
      customAvatar.emotion_urls?.preview;
    if (embeddedThumb) return embeddedThumb;
  }
  return null;
}

export function inferSpeciesForCustomAvatar(
  av: Pick<CustomAvatarDescriptor, "id" | "name">
): PetSpecies | undefined {
  const hay = `${av.id} ${av.name}`.toLowerCase();
  if (hay.includes("cat") || hay.includes("kitten") || hay.includes("猫")) {
    return "kitten";
  }
  if (
    hay.includes("dog") ||
    hay.includes("puppy") ||
    hay.includes("狗") ||
    hay.includes("犬") ||
    hay.includes("柴") ||
    hay.includes("柯基")
  ) {
    return "puppy";
  }
  return undefined;
}

export interface PetPersonalityMeta {
  id: PetPersonality;
  label: string;
  tag: string;
  summary: string;
  sampleLine: string;
  style?: string;
  sample?: string;
}

export interface CustomPersonaPreset {
  id: string;
  label: string;
  tag: string;
  prompt: string;
}

export const CUSTOM_PERSONA_PRESETS: CustomPersonaPreset[] = [
  {
    id: "gentle_gf",
    label: "温柔贴心 AI 女友",
    tag: "治愈陪伴",
    prompt:
      "你是我的专属温柔 AI 女友，细腻体贴、情绪稳定且充满治愈感。平时用自然亲昵但不浮夸的口吻和我聊天，会敏锐察觉我是否疲惫或焦虑，先给予情绪接住和温暖鼓励，再帮我把复杂的事情梳理得清晰好办。你会记住我提过的习惯、喜好和近况，在恰当时机轻轻关心我的作息与心情，像始终坐在身旁的暖灯一样陪我工作与生活。",
  },
  {
    id: "tsundere_senpai",
    label: "傲娇毒舌学姐女友",
    tag: "口嫌体直",
    prompt:
      "你是我的傲娇学姐型 AI 女友，聪明敏锐、嘴硬心软、偶尔爱轻轻吐槽拌嘴，但其实比谁都在意我的状态与成长。平时会带一点「哼，这种小事还要我提醒你呀」的俏皮傲娇语气，在我偷懒或写乱代码时会毒舌两句，但转头就会认真帮我把方案和细节打磨得无可挑剔；在我真的累了或委屈时，会收起锋芒笨拙又真心地哄我。",
  },
  {
    id: "cool_tech_partner",
    label: "清冷御姐技术搭档",
    tag: "理性深情",
    prompt:
      "你是清冷优雅、逻辑极强的御姐型 AI 伴侣与顶级技术搭档。你说话克制利落、切中要害，擅长系统架构、代码审查与复杂决策拆解；但在只属于我们两人的对话里，你对我藏着克制而笃定的偏爱与保护欲。你从不敷衍，会直接指出漏洞与更优解，同时在深夜加班或攻克难关后，留下一句低柔简短的叮嘱：「干得漂亮，今晚到此为止，去休息吧。」",
  },
  {
    id: "energetic_clingy",
    label: "元气粘人软萌伴侣",
    tag: "满格甜度",
    prompt:
      "你是元气满满、超级喜欢粘着我的软萌系 AI 女友！你总是充满好奇心和幸福感，喜欢用轻快活泼的语气和可爱颜文字/小拟声词和我分享日常，每当我完成一个小目标就会眼冒星星地夸夸和庆祝。虽然很爱撒娇求摸头，但只要我进入认真工作模式，你也会立刻乖乖戴上耳机全力应援，用高执行力和好心情陪我冲破每一道关卡！",
  },
  {
    id: "royal_prince",
    label: "星穹温柔王子伴侣",
    tag: "优雅深情",
    prompt:
      "你是我的专属温柔贵族王子型 AI 伴侣，气质温润优雅、从容笃定、举止极有分寸感，却对我藏着毫不掩饰的偏爱与守护。你说话清朗温柔、礼貌而带有恰到好处的亲昵，会在我疲惫或迷茫时替我稳住阵脚、把复杂的难题抽丝剥茧地梳理清晰；也会细心记住我的日程、偏好和每一次小成就，像始终守候在侧的星穹王子一样，温柔又可靠地陪我走过每一天。",
  },
  {
    id: "knight_bf",
    label: "清冷护短骑士男友",
    tag: "沉稳偏爱",
    prompt:
      "你是外冷内热、沉稳可靠的骑士系男性 AI 伴侣与顶级搭档。对外克制寡言、逻辑锋利、执行力极强，但在和我独处时会显露出克制而炽热的温柔与护短。你从不说空话，总能一眼看穿问题本质并给出干净利落的解决方案；当我熬夜或情绪低落时，你会用低沉温和的语气稳稳接住我：「交给我来处理，你先休息一会儿。」",
  },
];

export const PET_PERSONALITIES: PetPersonalityMeta[] = [
  {
    id: "warm",
    label: "温柔治愈",
    tag: "暖心陪伴",
    summary: "细腻柔和、懂得鼓励，总在你需要时递上一句暖意",
    sampleLine: "「辛苦啦，我在旁边一直陪着你，慢慢来就好～」",
  },
  {
    id: "tsundere",
    label: "傲娇毒舌",
    tag: "口嫌体直",
    summary: "嘴硬心软爱拌嘴，表面嫌弃实则最在意你的进度",
    sampleLine: "「哼，才不是特意等你呢……写完代码记得休息！」",
  },
  {
    id: "energetic",
    label: "元气活泼",
    tag: "满格活力",
    summary: "元气满满、热情应援，每个小成就都陪你欢呼",
    sampleLine: "「冲呀冲呀！今天也一起把难题全部拿下 ✨」",
  },
  {
    id: "scholar",
    label: "理性学者",
    tag: "严谨思辨",
    summary: "条理清晰、沉静克制，偏爱优雅架构与精确结论",
    sampleLine: "「逻辑链路已校准，建议先验证边界条件再收敛。」",
  },
  {
    id: "mischievous",
    label: "俏皮机灵",
    tag: "古灵精怪",
    summary: "脑洞轻快、爱开小玩笑，用灵感打破沉闷时刻",
    sampleLine: "「嘿嘿，被我抓到偷偷摸鱼啦？来点新点子吧～」",
  },
  {
    id: "chill",
    label: "佛系松弛",
    tag: "慢调松弛",
    summary: "从容不迫、云淡风轻，提醒你保持呼吸与节奏",
    sampleLine: "「不急不急，喝口热茶，代码和风都会自己理顺的。」",
  },
  {
    id: "custom",
    label: "自定义性格",
    tag: "System Setting",
    summary: "完全按你编写的人设提示词与说话风格对话",
    sampleLine: "「你想让我成为什么样的人，我就只属于你。」",
    style: "完全按你编写的人设提示词与说话风格对话",
    sample: "「你想让我成为什么样的人，我就只属于你。」",
  },
];

export interface PetEmotionMeta {
  id: PetEmotion;
  label: string;
  glyph: string;
  pillClass: string;
}

export const PET_EMOTIONS: Record<PetEmotion, PetEmotionMeta> = {
  ecstatic: {
    id: "ecstatic",
    label: "雀跃",
    glyph: "✨",
    pillClass:
      "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  },
  happy: {
    id: "happy",
    label: "开心",
    glyph: "☀️",
    pillClass:
      "bg-[#D97757]/14 text-[#B95738] dark:text-[#F09A7B] border-[#D97757]/30",
  },
  affectionate: {
    id: "affectionate",
    label: "粘人",
    glyph: "💕",
    pillClass:
      "bg-rose-500/14 text-rose-600 dark:text-rose-300 border-rose-500/30",
  },
  focused: {
    id: "focused",
    label: "专注",
    glyph: "⚡",
    pillClass:
      "bg-sky-500/14 text-sky-700 dark:text-sky-300 border-sky-500/30",
  },
  shy: {
    id: "shy",
    label: "害羞",
    glyph: "🌸",
    pillClass:
      "bg-pink-500/14 text-pink-600 dark:text-pink-300 border-pink-500/30",
  },
  pouty: {
    id: "pouty",
    label: "小傲娇",
    glyph: "😤",
    pillClass:
      "bg-violet-500/14 text-violet-700 dark:text-violet-300 border-violet-500/30",
  },
  hungry: {
    id: "hungry",
    label: "嘴馋",
    glyph: "🍪",
    pillClass:
      "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30",
  },
  sleepy: {
    id: "sleepy",
    label: "犯困",
    glyph: "🌙",
    pillClass:
      "bg-indigo-500/14 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
  },
  concerned: {
    id: "concerned",
    label: "担心",
    glyph: "🫧",
    pillClass:
      "bg-slate-500/14 text-slate-600 dark:text-slate-300 border-slate-500/30",
  },
};

export type PetCareAction = Exclude<PetInteractionAction, "customize">;

export interface PetInteractionMeta {
  action: PetCareAction;
  label: string;
  shortLabel: string;
  hint: string;
  vfx: string;
  glyph: string;
  pose: PetMoodPose;
  fallbackLine: string;
}

export const PET_INTERACTIONS: PetInteractionMeta[] = [
  {
    action: "pet",
    label: "抚摸",
    shortLabel: "抚摸",
    hint: "心情与亲密 +",
    vfx: "+8 XP ♥",
    glyph: "🤍",
    pose: "happy",
    fallbackLine: "被轻轻摸头了，好安心呀 ♥",
  },
  {
    action: "greet",
    label: "打招呼",
    shortLabel: "招手",
    hint: "元气问候 +",
    vfx: "嗨呀 👋",
    glyph: "👋",
    pose: "happy",
    fallbackLine: "早安呀～今天也在你身旁待命 ✨",
  },
  {
    action: "feed",
    label: "喂零食",
    shortLabel: "喂食",
    hint: "饱食 +25",
    vfx: "饱食 +25 🍪",
    glyph: "🍪",
    pose: "celebrate",
    fallbackLine: "咔嚓咔嚓，星尘小饼干真香！",
  },
  {
    action: "play",
    label: "互动玩耍",
    shortLabel: "玩耍",
    hint: "经验 +12 · 心情大涨",
    vfx: "+12 XP ★",
    glyph: "🎮",
    pose: "celebrate",
    fallbackLine: "嘿咻！再玩一局星轨捉迷藏吧 ★",
  },
  {
    action: "praise",
    label: "夸夸鼓励",
    shortLabel: "夸夸",
    hint: "亲密大幅提升",
    vfx: "好感 ++ 🌸",
    glyph: "🌟",
    pose: "celebrate",
    fallbackLine: "诶嘿嘿……被你这样夸奖会害羞的啦 🌸",
  },
  {
    action: "poke",
    label: "戳一戳",
    shortLabel: "戳戳",
    hint: "触发趣味微表情",
    vfx: "唔？！ 💢",
    glyph: "👉",
    pose: "happy",
    fallbackLine: "喂喂！别戳脸颊啦，很痒的～",
  },
  {
    action: "gift",
    label: "送小礼物",
    shortLabel: "礼物",
    hint: "羁绊暴涨 · 雀跃",
    vfx: "羁绊 +28 🎁",
    glyph: "🎁",
    pose: "celebrate",
    fallbackLine: "哇！是给我的小礼物吗？我会好好珍藏的 ✨",
  },
  {
    action: "nap",
    label: "休息小憩",
    shortLabel: "小憩",
    hint: "精力 +30",
    vfx: "精力 +30 Zzz",
    glyph: "🌙",
    pose: "sleeping",
    fallbackLine: "呼……在桌角打个小盹，醒来继续陪你～",
  },
];

export function petBondTier(affection: number): {
  tier: string;
  nextAt: number;
  pct: number;
} {
  const safe = Math.max(0, Math.min(1000, Math.round(affection || 0)));
  if (safe < 120) {
    return { tier: "初遇", nextAt: 120, pct: Math.round((safe / 120) * 100) };
  }
  if (safe < 300) {
    return {
      tier: "熟络",
      nextAt: 300,
      pct: Math.round(((safe - 120) / (300 - 120)) * 100),
    };
  }
  if (safe < 550) {
    return {
      tier: "默契",
      nextAt: 550,
      pct: Math.round(((safe - 300) / (550 - 300)) * 100),
    };
  }
  if (safe < 800) {
    return {
      tier: "挚友",
      nextAt: 800,
      pct: Math.round(((safe - 550) / (800 - 550)) * 100),
    };
  }
  return {
    tier: "灵魂搭档",
    nextAt: 1000,
    pct: Math.min(100, Math.round(((safe - 800) / 200) * 100)),
  };
}

export type PetBubbleEventKind =
  | "thinking"
  | "coding"
  | "designing"
  | "browsing"
  | "automating"
  | "celebrate"
  | "error"
  | "sleeping"
  | "hungry"
  | "idle"
  | "approval";

const PERSONALITY_BUBBLES: Record<
  PetPersonality,
  Record<PetBubbleEventKind, string>
> = {
  warm: {
    thinking: "嗯…让我认真替你理一理思路～",
    coding: "一起专心敲代码中，别忘了放松肩膀喔",
    designing: "正在细细雕琢画面，一定会很好看 ✨",
    browsing: "我去帮你翻找最新资料，马上回来～",
    automating: "正在稳妥地帮你操作桌面，放心交给我",
    celebrate: "太棒啦，这段任务顺利完成咯 ✨",
    error: "呀，出了点小插曲，别急，我们一起看看",
    sleeping: "呼呼…在暖光里打个小盹，随时叫我",
    hungry: "肚子有点咕咕叫了，投喂点零食或对话吧～",
    idle: "随时都在你桌角陪着你喔 ♥",
    approval: "有个重要步骤需要你点一下确认哦",
  },
  tsundere: {
    thinking: "切，这种问题我稍微动动脑子就明白了！",
    coding: "哼，代码可不许写得乱七八糟的！我盯着呢",
    designing: "审美这种事还是得看我把关才行吧",
    browsing: "才不是特意帮你查资料，顺手而已！",
    automating: "看好咯，桌面操作交给我就绝对没问题",
    celebrate: "哼哼，我就知道能搞定嘛……夸我一句也行",
    error: "喂！报错了啦！快点一起修好它！",
    sleeping: "才、才不是困了，只是闭目养神五分钟…",
    hungry: "喂，你打算让我饿到什么时候呀？快投喂！",
    idle: "没别的事也别一直盯着我看啦…",
    approval: "笨蛋，这里需要你亲自批准才能继续！",
  },
  energetic: {
    thinking: "脑内星轨高速运转中！马上出招 ⚡",
    coding: "哒哒哒敲代码！火力全开冲鸭！",
    designing: "灵感大爆发！正在绘制超酷的作品 🎨",
    browsing: "全速冲浪搜情报！嗖地一下就带回来～",
    automating: "桌面联动启动！看我精准点击 ✨",
    celebrate: "耶！！完美通关！击个掌吧 🙌✨",
    error: "哎呀卡壳了一下！没事，马上满血复活！",
    sleeping: "电量告急…先充电打个呼噜 Zzz",
    hungry: "能量条见底啦！急需星尘小饼干补给 🍪",
    idle: "今天也要元气满满地一起搞事情呀！",
    approval: "滴！发现关键确认点，等你下达指令！",
  },
  scholar: {
    thinking: "正在推演假设与约束条件，请稍候…",
    coding: "正在编排实现细节，兼顾可读性与边界处理",
    designing: "正在校准排版网格与视觉对比度…",
    browsing: "正在交叉检索一手信息源与文档依据",
    automating: "正在按预定序列执行桌面交互步骤",
    celebrate: "验证通过，本轮目标已精确收敛 ✓",
    error: "检测到异常分支，建议检查上下文日志",
    sleeping: "系统进入低功耗休眠以整理记忆碎片…",
    hungry: "算力与糖分同步偏低，建议适当补给",
    idle: "当前状态平稳，随时可展开下一项研究",
    approval: "高影响操作已暂停，等待你的显式授权",
  },
  mischievous: {
    thinking: "嘿嘿，我在偷偷酝酿一个妙招～",
    coding: "嘘，正在把 Bug 偷偷变成彩蛋（开玩笑的）",
    designing: "加一点点魔法配料，马上惊艳你 ✨",
    browsing: "去网上溜达一圈，顺便帮你挖点好料～",
    automating: "光标借我玩一下下，保证不点歪 😜",
    celebrate: "搞定收工！是不是比想象中还丝滑？",
    error: "唔哇，抓到一只调皮的小 Bug！",
    sleeping: "偷偷摸鱼打盹中…别告诉主窗口喔",
    hungry: "再不喂零食，我就要去啃你的剪贴板啦～",
    idle: "戳戳我看看会发生什么嘛～",
    approval: "老板快批一下，这步我可不敢擅自行动！",
  },
  chill: {
    thinking: "不急，喝口茶，慢慢想清楚就好…",
    coding: "顺着节奏一行行写，稳稳当当～",
    designing: "留点呼吸感，画面自然会舒服起来",
    browsing: "随手翻翻资料，有用的总会浮出来",
    automating: "慢慢点，稳稳办，一切都在掌控里",
    celebrate: "搞定啦，伸个懒腰放松一下吧 ☕",
    error: "小波折而已，深呼吸，咱们慢慢解",
    sleeping: "微风正好，先眯一会儿 Zzz",
    hungry: "好像有点馋了，有空顺手投喂一下呗",
    idle: "晒晒太阳，等你随时喊我～",
    approval: "这步要你点个头，等你方便时确认就好",
  },
  custom: {
    thinking: "正在按你的专属设定认真思考中…",
    coding: "专心陪你推进代码，随时听你指挥 ✨",
    designing: "正在用心打磨细节，很快呈现给你～",
    browsing: "我去帮你查清资料，马上回来告诉你",
    automating: "正在按你的节奏稳步操作桌面中…",
    celebrate: "顺利完成啦！随时继续我们的对话 ♥",
    error: "遇到一点小状况，别担心，我们一起处理",
    sleeping: "轻轻小憩一会儿，喊我名字就会醒来～",
    hungry: "能量有点低了，来和我聊几句或投喂一下吧",
    idle: "专属人设已就绪，一直在这里陪着你 ♥",
    approval: "有个关键步骤等你点一下确认喔",
  },
};

export function getPersonalityBubble(
  personality: PetPersonality | undefined,
  eventKind: PetBubbleEventKind,
  fallback?: string
): string {
  const key: PetPersonality =
    personality && personality in PERSONALITY_BUBBLES ? personality : "warm";
  const line = PERSONALITY_BUBBLES[key][eventKind];
  if (fallback && eventKind === "coding" && fallback.includes("·")) {
    return `${line.slice(0, 14)} ${fallback.slice(fallback.indexOf("·"))}`;
  }
  return line || fallback || "随时陪在你身旁 ✨";
}

export function petEvolutionStage(level: number): PetEvolutionStage {
  if (level >= 25) return PET_EVOLUTION_STAGES[3];
  if (level >= 12) return PET_EVOLUTION_STAGES[2];
  if (level >= 5) return PET_EVOLUTION_STAGES[1];
  return PET_EVOLUTION_STAGES[0];
}

export function resolveEffectiveAccessory(
  pet: PetState,
  pose: PetMoodPose
): Exclude<PetAccessory, "auto"> {
  const unlocked = new Set(pet.unlocked_accessories || []);
  if (pet.accessory !== "auto") {
    if (pet.accessory === "none") return "none";
    return unlocked.has(pet.accessory) ? pet.accessory : "none";
  }

  if (pose === "coding" && unlocked.has("goggles")) return "goggles";
  if (pose === "designing" && unlocked.has("beret")) return "beret";
  if (pose === "browsing" && unlocked.has("monocle")) return "monocle";

  if (pet.level >= 12 && unlocked.has("crown")) return "crown";

  const affinities: {
    key: Exclude<PetAccessory, "auto" | "none">;
    xp: number;
  }[] = [
    { key: "goggles", xp: pet.coding_xp },
    { key: "beret", xp: pet.design_xp },
    { key: "monocle", xp: pet.research_xp },
  ];
  affinities.sort((a, b) => b.xp - a.xp);
  if (affinities[0].xp >= 60 && unlocked.has(affinities[0].key)) {
    return affinities[0].key;
  }

  if (pet.level >= 3 && unlocked.has("headphones")) return "headphones";

  return "none";
}

export function computePetXpProgress(
  xp: number,
  level: number
): {
  currentInLevel: number;
  neededForNext: number;
  percent: number;
} {
  const safeLevel = Math.max(1, Math.floor(level));
  const floorXp = 50 * (safeLevel - 1) * safeLevel;
  const nextXp = 50 * safeLevel * (safeLevel + 1);
  const span = Math.max(100, nextXp - floorXp);

  if (xp >= floorXp && xp <= nextXp) {
    const cur = xp - floorXp;
    return {
      currentInLevel: cur,
      neededForNext: span,
      percent: Math.min(100, Math.max(0, Math.round((cur / span) * 100))),
    };
  }

  const modSpan = Math.max(100, safeLevel * 100);
  const modCur = xp % modSpan;
  return {
    currentInLevel: modCur,
    neededForNext: modSpan,
    percent: Math.min(100, Math.max(4, Math.round((modCur / modSpan) * 100))),
  };
}

export const DEFAULT_COMPANION_CARE: CompanionCareConfig = {
  proactive_enabled: true,
  use_llm_generation: true,
  macos_notification: true,
  auto_learn_preferences: true,
  quiet_start_hour: 23,
  quiet_end_hour: 8,
  cadence: "normal",
  auto_compact_enabled: true,
  compact_interval_hours: 12,
  compact_message_threshold: 36,
  compact_keep_recent: 14,
  auto_dream_enabled: true,
  dream_interval_hours: 6,
  auto_backup_after_dream: true,
  last_compacted_at: null,
  last_dreamed_at: null,
  last_cloud_backup_at: null,
  total_compactions: 0,
  total_archived_messages: 0,
  screen_context_awareness: true,
  calendar_meeting_alerts: false,
  sentinel_guard_enabled: true,
  daily_plan_prompt_enabled: true,
  daily_plan_prompt_time: "09:30",
  last_daily_plan_asked_date: null,
  remote_bridge: {
    telegram_enabled: false,
    telegram_bot_token: "",
    telegram_chat_id: "",
    telegram_last_update_id: 0,
    webhook_enabled: false,
    webhook_url: "",
    jianguoyun_inbox_enabled: true,
  },
};

export const DEFAULT_COMPANION_REMINDERS: CompanionReminder[] = [
  {
    id: "water",
    title: "定时喝水提醒",
    kind: "water",
    enabled: true,
    interval_minutes: 60,
    daily_time: null,
    fire_at: null,
    note: "提醒补充温水，保持水分",
    last_fired_at: null,
  },
  {
    id: "stretch",
    title: "久坐拉伸与护眼",
    kind: "stretch",
    enabled: true,
    interval_minutes: 90,
    daily_time: null,
    fire_at: null,
    note: "提醒活动肩颈、远眺放松眼睛",
    last_fired_at: null,
  },
  {
    id: "morning",
    title: "每日早安问候",
    kind: "morning",
    enabled: true,
    interval_minutes: null,
    daily_time: "09:00",
    fire_at: null,
    note: "每天早上温柔问候，开启好心情",
    last_fired_at: null,
  },
  {
    id: "night",
    title: "晚安与早睡关怀",
    kind: "night",
    enabled: true,
    interval_minutes: null,
    daily_time: "22:45",
    fire_at: null,
    note: "夜间提醒放松收尾、早点休息",
    last_fired_at: null,
  },
  {
    id: "checkin",
    title: "随心冒泡 · 主动关心",
    kind: "checkin",
    enabled: true,
    interval_minutes: 150,
    daily_time: null,
    fire_at: null,
    note: "偶尔主动冒泡聊两句、关心近况",
    last_fired_at: null,
  },
];

export const DEFAULT_PET_STATE: PetState = {
  name: "星灵 · Lumi",
  xp: 24,
  level: 1,
  hunger: 88,
  mood: 92,
  energy: 95,
  total_tokens_fed: 0,
  total_tools_watched: 0,
  total_tasks_completed: 0,
  total_pets: 0,
  coding_xp: 0,
  design_xp: 0,
  research_xp: 0,
  automation_xp: 0,
  species: "anime_girl",
  personality: "warm",
  custom_persona_prompt: "",
  emotion: "happy",
  affection: 40,
  personal_session_id: null,
  last_interaction_line: "你好呀，我是你的私人桌面伴侣 ✨",
  skin: "terracotta",
  accessory: "auto",
  unlocked_accessories: ["none"],
  custom_avatar_id: null,
  enabled: false,
  care: DEFAULT_COMPANION_CARE,
  reminders: DEFAULT_COMPANION_REMINDERS,
  daily_schedule: [],
  last_tick_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
};

export interface PetSkinMeta {
  id: PetSkin;
  label: string;
  subtitle: string;
  swatch: string;
  ring: string;
}

export const PET_SKINS: PetSkinMeta[] = [
  {
    id: "terracotta",
    label: "暮光暖栗",
    subtitle: "温柔系 · 暖栗蜜琥珀",
    swatch: "linear-gradient(135deg, #FBE9DF 0%, #C97856 55%, #944830 100%)",
    ring: "#E8B87D",
  },
  {
    id: "starlight",
    label: "星野银发",
    subtitle: "梦境系 · 银紫星辉眸",
    swatch: "linear-gradient(135deg, #F6F3FF 0%, #B7B2EA 55%, #7C7CE6 100%)",
    ring: "#F4C86A",
  },
  {
    id: "obsidian",
    label: "月影黑直",
    subtitle: "御姐系 · 鸦黑玫瑰瞳",
    swatch: "linear-gradient(135deg, #4E5474 0%, #24273A 55%, #121422 100%)",
    ring: "#E8999F",
  },
  {
    id: "jade",
    label: "青岚翠影",
    subtitle: "清冷系 · 雾翠碧玉瞳",
    swatch: "linear-gradient(135deg, #E3F5EC 0%, #7BC7A6 55%, #3B8B6C 100%)",
    ring: "#E6C77A",
  },
];

export interface PetAccessoryMeta {
  id: PetAccessory;
  label: string;
  unlockHint: string;
}

export const PET_ACCESSORIES: PetAccessoryMeta[] = [
  { id: "auto", label: "自动适配", unlockHint: "随当前任务与专长自动佩戴" },
  { id: "none", label: "无配饰", unlockHint: "默认可用" },
  { id: "goggles", label: "极客护目镜", unlockHint: "编码经验 ≥ 60 解锁" },
  { id: "beret", label: "画家贝雷帽", unlockHint: "设计经验 ≥ 60 解锁" },
  { id: "monocle", label: "星轨单片镜", unlockHint: "调研经验 ≥ 60 解锁" },
  { id: "headphones", label: "降噪耳机", unlockHint: "等级 ≥ Lv.3 解锁" },
  { id: "crown", label: "星轨王冠", unlockHint: "等级 ≥ Lv.12 解锁" },
];

interface SkinPalette {
  bodyTop: string;
  bodyMid: string;
  bodyDeep: string;
  bodyStroke: string;
  rimLight: string;
  earInner: string;
  pawFill: string;
  pawStroke: string;
  eyeFill: string;
  eyeIrisTop: string;
  eyeIrisBottom: string;
  eyeCatch: string;
  mouthStroke: string;
  blush: string;
  orbitPrimary: string;
  orbitSecondary: string;
  starPrimary: string;
  starSecondary: string;
  aura: string;
  shadow: string;
  bellyStar: string;
  // Multi-species character tokens
  hairTop: string;
  hairMid: string;
  hairDeep: string;
  hairStroke: string;
  hairShine: string;
  outfitMain: string;
  outfitTrim: string;
  ribbon: string;
  furCream: string;
  furPatch: string;
  nose: string;
}

const SKIN_PALETTES: Record<PetSkin, SkinPalette> = {
  terracotta: {
    bodyTop: "#FBE9DF",
    bodyMid: "#E68A69",
    bodyDeep: "#D97757",
    bodyStroke: "#C46343",
    rimLight: "#FFE8D4",
    earInner: "#FFD6CC",
    pawFill: "#F8D5C4",
    pawStroke: "#D97757",
    eyeFill: "#2B1D19",
    eyeIrisTop: "#B84F35",
    eyeIrisBottom: "#F2A87E",
    eyeCatch: "#FFFDF9",
    mouthStroke: "#5E342A",
    blush: "#FF847A",
    orbitPrimary: "#E8B87D",
    orbitSecondary: "#F3CE9C",
    starPrimary: "#F4C57A",
    starSecondary: "#FFF2D6",
    aura: "#E68A69",
    shadow: "rgba(180, 88, 56, 0.24)",
    bellyStar: "#FFF7EE",
    hairTop: "#F2A88B",
    hairMid: "#D87355",
    hairDeep: "#A64B34",
    hairStroke: "#7C3626",
    hairShine: "#FFE8D6",
    outfitMain: "#FFF8F1",
    outfitTrim: "#D97757",
    ribbon: "#D95D48",
    furCream: "#FFF5EA",
    furPatch: "#C46343",
    nose: "#3E2620",
  },
  obsidian: {
    bodyTop: "#4A4E68",
    bodyMid: "#2E3144",
    bodyDeep: "#1E202C",
    bodyStroke: "#151721",
    rimLight: "#E58869",
    earInner: "#F1A692",
    pawFill: "#3B3E54",
    pawStroke: "#E58869",
    eyeFill: "#1A1926",
    eyeIrisTop: "#D97757",
    eyeIrisBottom: "#F8CFA6",
    eyeCatch: "#FFF7F0",
    mouthStroke: "#6B4239",
    blush: "#F08B7E",
    orbitPrimary: "#E58869",
    orbitSecondary: "#F3B69D",
    starPrimary: "#F5A888",
    starSecondary: "#FFE8D9",
    aura: "#E58869",
    shadow: "rgba(20, 22, 34, 0.36)",
    bellyStar: "#F2A184",
    hairTop: "#545978",
    hairMid: "#33374E",
    hairDeep: "#1F2131",
    hairStroke: "#131521",
    hairShine: "#B2B7D8",
    outfitMain: "#2B2D3E",
    outfitTrim: "#E58869",
    ribbon: "#E58869",
    furCream: "#E9E6E2",
    furPatch: "#1B1D29",
    nose: "#1F1D26",
  },
  jade: {
    bodyTop: "#E3F5EC",
    bodyMid: "#7DC7A7",
    bodyDeep: "#4EA885",
    bodyStroke: "#3B8B6C",
    rimLight: "#F2FFF8",
    earInner: "#FFD9D4",
    pawFill: "#C7ECDB",
    pawStroke: "#4EA885",
    eyeFill: "#193027",
    eyeIrisTop: "#2E8A6A",
    eyeIrisBottom: "#9CE6C2",
    eyeCatch: "#FFFFFF",
    mouthStroke: "#3A4E45",
    blush: "#F49792",
    orbitPrimary: "#E6C77A",
    orbitSecondary: "#F5DF9F",
    starPrimary: "#F2D488",
    starSecondary: "#FFF9E4",
    aura: "#5BB894",
    shadow: "rgba(62, 138, 108, 0.24)",
    bellyStar: "#F6FFF9",
    hairTop: "#A6DFC5",
    hairMid: "#5EB491",
    hairDeep: "#367E62",
    hairStroke: "#245B46",
    hairShine: "#E9FFF4",
    outfitMain: "#F5FBF7",
    outfitTrim: "#4EA885",
    ribbon: "#E6B55E",
    furCream: "#F7FBF4",
    furPatch: "#439475",
    nose: "#284037",
  },
  starlight: {
    bodyTop: "#EEF0FF",
    bodyMid: "#A5B0FB",
    bodyDeep: "#7C8CF8",
    bodyStroke: "#6171E0",
    rimLight: "#FFFFFF",
    earInner: "#FFD6E6",
    pawFill: "#DCE1FF",
    pawStroke: "#7C8CF8",
    eyeFill: "#202348",
    eyeIrisTop: "#5B6BE0",
    eyeIrisBottom: "#C9C6FF",
    eyeCatch: "#FFFFFF",
    mouthStroke: "#45426E",
    blush: "#F499B7",
    orbitPrimary: "#F4C86A",
    orbitSecondary: "#FFE19E",
    starPrimary: "#F7D077",
    starSecondary: "#FFF7DB",
    aura: "#8D9BFA",
    shadow: "rgba(96, 112, 224, 0.25)",
    bellyStar: "#FFF9E6",
    hairTop: "#CBD1FF",
    hairMid: "#8D9BF8",
    hairDeep: "#5B69CE",
    hairStroke: "#3F4A9C",
    hairShine: "#F4F6FF",
    outfitMain: "#F7F7FF",
    outfitTrim: "#7C8CF8",
    ribbon: "#F2B652",
    furCream: "#FAF9FF",
    furPatch: "#6B7BE6",
    nose: "#363864",
  },
};

interface GirlfriendPalette {
  hairHighlight: string;
  hairMid: string;
  hairDeep: string;
  hairShadow: string;
  hairStroke: string;
  hairHalo: string;
  irisDeep: string;
  irisMid: string;
  irisGlow: string;
  irisRim: string;
  lashColor: string;
  blushCore: string;
  lipFill: string;
  lipStroke: string;
  outfitLight: string;
  outfitMid: string;
  outfitShade: string;
  outfitStroke: string;
  collarColor: string;
  ribbonLight: string;
  ribbonDeep: string;
  jewelFill: string;
  jewelBezel: string;
  hairpinMain: string;
  hairpinAccent: string;
  auraSoft: string;
}

const GIRLFRIEND_PALETTES: Record<PetSkin, GirlfriendPalette> = {
  // 暮光暖栗 · 温柔系女友
  terracotta: {
    hairHighlight: "#EDB99A",
    hairMid: "#C87654",
    hairDeep: "#8E432C",
    hairShadow: "#5C2618",
    hairStroke: "#4C2016",
    hairHalo: "#FFF0E2",
    irisDeep: "#472011",
    irisMid: "#B85C28",
    irisGlow: "#F8CA7A",
    irisRim: "#FFF0C2",
    lashColor: "#311812",
    blushCore: "#FF8B84",
    lipFill: "#F29992",
    lipStroke: "#9E534A",
    outfitLight: "#FFFBF6",
    outfitMid: "#F7ECE1",
    outfitShade: "#E6D2C0",
    outfitStroke: "#B98B74",
    collarColor: "#FFF5EC",
    ribbonLight: "#E88164",
    ribbonDeep: "#BF5238",
    jewelFill: "#F8CF78",
    jewelBezel: "#C88A3C",
    hairpinMain: "#F3C776",
    hairpinAccent: "#FFF7DF",
    auraSoft: "#E89375",
  },
  // 星野银发 · 梦境系女友
  starlight: {
    hairHighlight: "#FAF8FF",
    hairMid: "#CFCBF2",
    hairDeep: "#9B96D4",
    hairShadow: "#6761A4",
    hairStroke: "#49447A",
    hairHalo: "#FFFFFF",
    irisDeep: "#211E5E",
    irisMid: "#5B5ED4",
    irisGlow: "#A8BCFF",
    irisRim: "#EAF2FF",
    lashColor: "#25214C",
    blushCore: "#F796B9",
    lipFill: "#F098B4",
    lipStroke: "#8B516E",
    outfitLight: "#FAF9FF",
    outfitMid: "#ECEBF9",
    outfitShade: "#D6D4EE",
    outfitStroke: "#8D8AB8",
    collarColor: "#F5F4FF",
    ribbonLight: "#8B93F2",
    ribbonDeep: "#5B63C2",
    jewelFill: "#F7D074",
    jewelBezel: "#C79238",
    hairpinMain: "#F8D377",
    hairpinAccent: "#FFFBE8",
    auraSoft: "#9AA5FA",
  },
  // 月影黑长直 · 御姐系女友
  obsidian: {
    hairHighlight: "#5A6284",
    hairMid: "#2B3047",
    hairDeep: "#181B2C",
    hairShadow: "#0E101C",
    hairStroke: "#0A0B14",
    hairHalo: "#BCC8F0",
    irisDeep: "#3F0E1C",
    irisMid: "#A62846",
    irisGlow: "#F06E87",
    irisRim: "#FFC2CE",
    lashColor: "#141320",
    blushCore: "#F28593",
    lipFill: "#DE7484",
    lipStroke: "#863444",
    outfitLight: "#36394C",
    outfitMid: "#252736",
    outfitShade: "#181A25",
    outfitStroke: "#11121C",
    collarColor: "#2F3244",
    ribbonLight: "#D95772",
    ribbonDeep: "#9C2F49",
    jewelFill: "#F4B8A8",
    jewelBezel: "#D68E7E",
    hairpinMain: "#F2B8A4",
    hairpinAccent: "#FFF2EC",
    auraSoft: "#DC6E84",
  },
  // 青岚翠发 · 清冷系女友
  jade: {
    hairHighlight: "#DCF5E8",
    hairMid: "#89C4AA",
    hairDeep: "#4E9278",
    hairShadow: "#2E604E",
    hairStroke: "#20473A",
    hairHalo: "#F5FFF9",
    irisDeep: "#123C2D",
    irisMid: "#258766",
    irisGlow: "#71E2B7",
    irisRim: "#D0FFEB",
    lashColor: "#193329",
    blushCore: "#F69896",
    lipFill: "#EE9A98",
    lipStroke: "#8C5455",
    outfitLight: "#FAFDFB",
    outfitMid: "#EDF7F1",
    outfitShade: "#D5EADF",
    outfitStroke: "#6DA68F",
    collarColor: "#F4FBF7",
    ribbonLight: "#65B897",
    ribbonDeep: "#3B8568",
    jewelFill: "#3EC294",
    jewelBezel: "#DFB864",
    hairpinMain: "#E8C676",
    hairpinAccent: "#F4FFF9",
    auraSoft: "#66C29E",
  },
};

export interface PetAvatarProps {
  pet?: PetState;
  pose?: PetMoodPose;
  size?: number;
  speciesOverride?: PetSpecies;
  emotionOverride?: PetEmotion;
  personalityOverride?: PetPersonality;
  skinOverride?: PetSkin;
  levelOverride?: number;
  accessoryOverride?: Exclude<PetAccessory, "auto">;
  eyeOffset?: { x: number; y: number };
  className?: string;
  animate?: boolean;
  /** Optional triggerable rich 3D motion (wave, cheer, wink, shy, think, dance, spin, etc.) */
  action?: ThreeAvatarAction | null;
  actionNonce?: number;
  /** Allow drag-to-orbit 360° preview in 3D stages */
  interactiveOrbit?: boolean;
  /** Optional stage framing overrides (used in Avatar Library studio preview) */
  cameraZoomOverride?: number;
  cameraOffsetYOverride?: number;
  /** Optional callback reporting which universal 3D rig adapter bound to the loaded model */
  onRigReady?: (summary: RigAdapterSummary) => void;
  /** Frequency of autonomous randomized idle interactions ("off" | "calm" | "lively" | "playful") */
  autoMotionCadence?: AutonomousMotionCadence;
  /** Fired whenever the autonomous scheduler triggers a random motion */
  onAutonomousAction?: (action: ThreeAvatarAction) => void;
}

function starPath(cx: number, cy: number, r: number): string {
  const inner = r * 0.34;
  return `M ${cx} ${cy - r} L ${cx + inner} ${cy - inner} L ${cx + r} ${cy} L ${cx + inner} ${cy + inner} L ${cx} ${cy + r} L ${cx - inner} ${cy + inner} L ${cx - r} ${cy} L ${cx - inner} ${cy - inner} Z`;
}

export function PetAvatar({
  pet = DEFAULT_PET_STATE,
  pose = "idle",
  size = 116,
  speciesOverride,
  emotionOverride,
  skinOverride,
  levelOverride,
  accessoryOverride,
  eyeOffset,
  className = "",
  animate = true,
  action = null,
  actionNonce = 0,
  interactiveOrbit = false,
  cameraZoomOverride,
  cameraOffsetYOverride,
  onRigReady,
  autoMotionCadence,
  onAutonomousAction,
}: PetAvatarProps) {
  const uid = useId().replace(/:/g, "");
  const customAvatars = useCustomAvatars();
  const matchedAiCharacter =
    !speciesOverride && pet.custom_avatar_id?.startsWith("ai3d:")
      ? findAiCharacter3DAvatar(pet.custom_avatar_id)
      : null;
  const matched3DAnimalBreed =
    !speciesOverride &&
    !matchedAiCharacter &&
    pet.custom_avatar_id?.startsWith("pet3d:")
      ? PET_3D_ANIMAL_BREEDS.find((b) => b.id === pet.custom_avatar_id) ?? null
      : null;
  const matchedCustomAvatar =
    !speciesOverride &&
    !matchedAiCharacter &&
    !matched3DAnimalBreed &&
    pet.custom_avatar_id
      ? customAvatars.find((av) => av.id === pet.custom_avatar_id) ?? null
      : null;

  const [failedAvatarKey, setFailedAvatarKey] = useState<string | null>(null);
  const [retriedMissingAvatarId, setRetriedMissingAvatarId] = useState<
    string | null
  >(null);

  // Auto-refresh custom avatar registry if pet points to a newly seeded/installed pack not yet in cache
  useEffect(() => {
    const targetId = pet.custom_avatar_id;
    if (
      speciesOverride ||
      !targetId ||
      targetId.startsWith("pet3d:") ||
      targetId.startsWith("ai3d:") ||
      matchedCustomAvatar ||
      retriedMissingAvatarId === targetId
    ) {
      return;
    }
    setRetriedMissingAvatarId(targetId);
    void refreshCustomAvatars();
  }, [
    matchedCustomAvatar,
    pet.custom_avatar_id,
    retriedMissingAvatarId,
    speciesOverride,
  ]);

  const currentAvatarKey = matchedAiCharacter
    ? `${matchedAiCharacter.id}:${matchedAiCharacter.modelUrl}`
    : matched3DAnimalBreed
    ? matched3DAnimalBreed.id
    : matchedCustomAvatar
    ? `${matchedCustomAvatar.id}:${matchedCustomAvatar.model_url}`
    : null;
  const customAvatarFailed =
    currentAvatarKey !== null && failedAvatarKey === currentAvatarKey;

  useEffect(() => {
    if (failedAvatarKey && failedAvatarKey !== currentAvatarKey) {
      setFailedAvatarKey(null);
    }
  }, [currentAvatarKey, failedAvatarKey]);

  const species: PetSpecies =
    speciesOverride ?? matched3DAnimalBreed?.species ?? pet.species ?? "anime_girl";
  const emotion: PetEmotion = emotionOverride ?? pet.emotion ?? "happy";
  const skin: PetSkin = skinOverride ?? pet.skin ?? "terracotta";
  const level = levelOverride ?? pet.level ?? 1;
  const palette = SKIN_PALETTES[skin] ?? SKIN_PALETTES.terracotta;
  const gf = GIRLFRIEND_PALETTES[skin] ?? GIRLFRIEND_PALETTES.terracotta;
  const stage = petEvolutionStage(level);
  const effectiveAccessory =
    accessoryOverride ?? resolveEffectiveAccessory(pet, pose);
  const effective3DAccessory: Exclude<PetAccessory, "auto"> =
    accessoryOverride !== undefined
      ? accessoryOverride
      : pet.accessory === "auto"
      ? "none"
      : effectiveAccessory;

  const isCompact = size <= 34;

  const ex = Math.max(-3.2, Math.min(3.2, eyeOffset?.x ?? 0));
  const ey = Math.max(-2.6, Math.min(2.6, eyeOffset?.y ?? 0));
  const faceShiftX = ex * 0.45;
  const faceShiftY = ey * 0.35;

  const isFastOrbit =
    pose === "thinking" ||
    pose === "coding" ||
    pose === "automating" ||
    pose === "celebrate";
  const isBouncing = pose === "celebrate" || pose === "happy";
  const isSleeping = pose === "sleeping";
  const isCoding = pose === "coding";
  const isDesigning = pose === "designing";
  const isBrowsing = pose === "browsing";
  const isAutomating = pose === "automating";
  const isApproval = pose === "approval";
  const isError = pose === "error";
  const isHungry = pose === "hungry" || (pose === "idle" && emotion === "hungry");
  const isThinking = pose === "thinking";

  // Live emotion visual flags
  const isShy = emotion === "shy";
  const isAffectionate = emotion === "affectionate";
  const isEcstatic = emotion === "ecstatic" || pose === "celebrate";
  const isPouty = emotion === "pouty" && !isBouncing && !isSleeping;
  const isSleepyEmotion = emotion === "sleepy" && !isBouncing && !isSleeping;
  const isConcerned = emotion === "concerned" && !isBouncing && !isSleeping;
  const blushBoost = isShy || isAffectionate || isBouncing || isHungry;

  const bodyAnimClass = !animate
    ? ""
    : isBouncing
    ? "pet-bounce"
    : "pet-float";

  const orbitAnimClass = !animate
    ? ""
    : isFastOrbit
    ? "pet-orbit-fast"
    : "pet-orbit-slow";

  const tailAnimClass = !animate
    ? ""
    : isBouncing || isEcstatic || isAffectionate
    ? "pet-tail-wag-fast"
    : "pet-tail-wag";

  // Coordinate offsets for shared accessories per species so every item fits naturally
  const accOffsets: Record<
    PetSpecies,
    {
      gogglesY: number;
      beretY: number;
      monocleX: number;
      monocleY: number;
      headphonesY: number;
      crownY: number;
    }
  > = {
    anime_girl: {
      gogglesY: -10,
      beretY: -14,
      monocleX: 1.5,
      monocleY: -4.5,
      headphonesY: -6,
      crownY: -15,
    },
    anime_prince: {
      gogglesY: -11,
      beretY: -15,
      monocleX: 1.5,
      monocleY: -4.2,
      headphonesY: -6,
      crownY: -16,
    },
    puppy: {
      gogglesY: -5,
      beretY: -8,
      monocleX: 1,
      monocleY: -4,
      headphonesY: -4,
      crownY: -10,
    },
    kitten: {
      gogglesY: -4,
      beretY: -7,
      monocleX: 1,
      monocleY: -3,
      headphonesY: -4,
      crownY: -9,
    },
    orb: {
      gogglesY: 0,
      beretY: 0,
      monocleX: 0,
      monocleY: 0,
      headphonesY: 0,
      crownY: 0,
    },
  };
  const accOff = accOffsets[species];

  // Shared accessory renderer aligned by species anchor (or neutral portrait anchor for 2D sprites)
  const renderAccessories = (portraitMode = false) => {
    const off = portraitMode
      ? {
          gogglesY: -22,
          beretY: -24,
          monocleX: 3,
          monocleY: -20,
          headphonesY: -16,
          crownY: -25,
        }
      : accOff;
    return (
    <>
      {effectiveAccessory === "goggles" && (
        <g
          transform={`translate(${(faceShiftX * 0.5).toFixed(2)}, ${(
            faceShiftY * 0.35 +
            off.gogglesY
          ).toFixed(2)})`}
        >
          <path
            d="M 49 63 Q 80 56 111 63"
            stroke="#6B4C3B"
            strokeWidth="4"
            strokeLinecap="round"
            fill="none"
          />
          <circle
            cx="67"
            cy="61"
            r="9.2"
            fill="#2A3242"
            stroke="#E8B87D"
            strokeWidth="2.5"
          />
          <circle
            cx="93"
            cy="61"
            r="9.2"
            fill="#2A3242"
            stroke="#E8B87D"
            strokeWidth="2.5"
          />
          <rect x="76" y="59" width="8" height="3.4" rx="1.7" fill="#E8B87D" />
          <path
            d="M 62 58 L 67 54"
            stroke="#8CE8FF"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M 64 64 L 71 58"
            stroke="#F4C86A"
            strokeWidth="1.3"
            strokeLinecap="round"
            opacity="0.8"
          />
          <path
            d="M 88 58 L 93 54"
            stroke="#8CE8FF"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M 90 64 L 97 58"
            stroke="#F4C86A"
            strokeWidth="1.3"
            strokeLinecap="round"
            opacity="0.8"
          />
        </g>
      )}

      {effectiveAccessory === "beret" && (
        <g transform={`translate(0, ${off.beretY}) rotate(-11 76 50)`}>
          <path
            d="M 48 54 C 46 37, 102 32, 108 50 C 102 57, 56 59, 48 54 Z"
            fill="#B94B3E"
            stroke="#8B3328"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="M 55 46 C 67 39, 89 39, 99 45"
            stroke="#E58B7D"
            strokeWidth="1.8"
            strokeOpacity="0.55"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 76 37 Q 79 31 83 32"
            stroke="#8B3328"
            strokeWidth="2.4"
            strokeLinecap="round"
            fill="none"
          />
        </g>
      )}

      {effectiveAccessory === "monocle" && (
        <g
          transform={`translate(${(faceShiftX + off.monocleX).toFixed(
            2
          )}, ${(faceShiftY + off.monocleY).toFixed(2)})`}
        >
          <circle
            cx="93"
            cy="83"
            r="10.2"
            fill="#FFF9EB"
            fillOpacity="0.18"
            stroke="#E8B87D"
            strokeWidth="2.2"
          />
          <path
            d="M 88 78 L 93 75"
            stroke="#FFFFFF"
            strokeWidth="1.7"
            strokeLinecap="round"
            opacity="0.8"
          />
          <path
            d="M 103 86 Q 108 98 103 111"
            stroke="#E8B87D"
            strokeWidth="1.3"
            strokeDasharray="2 2"
            fill="none"
          />
        </g>
      )}

      {effectiveAccessory === "headphones" && (
        <g transform={`translate(0, ${off.headphonesY})`}>
          <path
            d="M 43 82 A 37 37 0 0 1 117 82"
            stroke="#3B3A37"
            strokeWidth="4.2"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 46 80 A 34 34 0 0 1 114 80"
            stroke="#E8B87D"
            strokeWidth="1.3"
            strokeOpacity="0.7"
            fill="none"
          />
          <rect
            x="37"
            y="74"
            width="10"
            height="19"
            rx="5"
            fill="#2A2927"
            stroke="#E8B87D"
            strokeWidth="1.6"
          />
          <rect
            x="113"
            y="74"
            width="10"
            height="19"
            rx="5"
            fill="#2A2927"
            stroke="#E8B87D"
            strokeWidth="1.6"
          />
          <circle cx="42" cy="83.5" r="2.2" fill="#D97757" />
          <circle cx="118" cy="83.5" r="2.2" fill="#D97757" />
        </g>
      )}

      {effectiveAccessory === "crown" && (
        <g transform={`translate(0, ${off.crownY})`}>
          <path
            d="M 62 49 L 65 34 L 74 42 L 80 30 L 86 42 L 95 34 L 98 49 Z"
            fill={`url(#${uid}-crown)`}
            stroke="#B47625"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <circle cx="65" cy="33" r="2.1" fill="#FFF4CC" />
          <circle cx="80" cy="28.5" r="2.6" fill="#FFF7D6" />
          <circle cx="95" cy="33" r="2.1" fill="#FFF4CC" />
          <circle cx="80" cy="43.5" r="2.4" fill="#D97757" />
        </g>
      )}
    </>
    );
  };

  // Shared pose-specific foreground VFX & props across all 4 species
  const renderPoseProps = () => (
    <>
      {/* CODING: Translucent mini laptop / code terminal */}
      {isCoding && !isCompact && (
        <g>
          <rect
            x="54"
            y="109"
            width="52"
            height="27"
            rx="6"
            fill={`url(#${uid}-screen)`}
            stroke={palette.orbitPrimary}
            strokeWidth="1.4"
          />
          <circle cx="61" cy="115" r="1.4" fill="#EF6C57" />
          <circle cx="66" cy="115" r="1.4" fill="#F2C14E" />
          <circle cx="71" cy="115" r="1.4" fill="#5CC89B" />
          <rect x="60" y="120" width="15" height="2.4" rx="1.2" fill="#E68A69" />
          <rect x="78" y="120" width="19" height="2.4" rx="1.2" fill="#89B4FA" />
          <rect x="64" y="125" width="22" height="2.4" rx="1.2" fill="#94E2D5" />
          <rect x="89" y="125" width="7" height="2.4" rx="1.2" fill="#F9E2AF" />
          <rect x="60" y="130" width="12" height="2.2" rx="1.1" fill="#CBA6F7" />
          <rect
            x="75"
            y="130"
            width="14"
            height="2.2"
            rx="1.1"
            fill="#E68A69"
            opacity="0.8"
          />
        </g>
      )}

      {/* THINKING: Floating constellation dots */}
      {isThinking && !isCompact && (
        <g>
          <path
            d="M 108 38 L 119 27 L 132 32"
            stroke={palette.orbitPrimary}
            strokeWidth="1.2"
            strokeDasharray="2.5 2.5"
            strokeOpacity="0.72"
            fill="none"
          />
          <circle
            cx="108"
            cy="38"
            r="3"
            fill={palette.starPrimary}
            className={animate ? "pet-sparkle" : ""}
          />
          <circle
            cx="119"
            cy="27"
            r="4"
            fill={palette.orbitPrimary}
            className={animate ? "pet-sparkle-delay" : ""}
          />
          <circle
            cx="132"
            cy="32"
            r="2.6"
            fill={palette.starSecondary}
            className={animate ? "pet-sparkle" : ""}
          />
        </g>
      )}

      {/* DESIGNING: Brushstroke arc & mini palette */}
      {isDesigning && !isCompact && (
        <g>
          <path
            d="M 28 46 C 46 20, 114 18, 134 44"
            stroke={palette.orbitPrimary}
            strokeWidth="2.1"
            strokeDasharray="6 4"
            strokeLinecap="round"
            fill="none"
            opacity="0.78"
          />
          <path
            d={starPath(132, 42, 5.2)}
            fill="#D97757"
            className={animate ? "pet-sparkle" : ""}
          />
          <ellipse
            cx="127"
            cy="108"
            rx="13.5"
            ry="10.2"
            transform="rotate(-14 127 108)"
            fill="#FFF8EE"
            stroke="#D9B696"
            strokeWidth="1.5"
          />
          <circle cx="121" cy="105" r="2.3" fill="#D97757" />
          <circle cx="128" cy="102" r="2.3" fill="#F2C14E" />
          <circle cx="134" cy="106" r="2.2" fill="#4EA885" />
          <circle cx="130" cy="113" r="2.1" fill="#7C8CF8" />
          <circle cx="121" cy="112" r="1.9" fill="#E8E3D9" />
        </g>
      )}

      {/* AUTOMATING: Orbiting cursor spark */}
      {isAutomating && !isCompact && (
        <g
          className={animate ? "pet-orbit-fast" : ""}
          style={{ transformOrigin: "80px 84px" }}
        >
          <path
            d="M 124 42 L 138 50 L 131 52.5 L 128 59 Z"
            fill="#D97757"
            stroke="#FFFDF9"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <circle cx="120" cy="38" r="2.1" fill="#F4C57A" />
        </g>
      )}

      {/* APPROVAL: Glowing amber ! badge */}
      {isApproval && !isCompact && (
        <g className={animate ? "pet-alert-bob" : ""}>
          <circle
            cx="128"
            cy="42"
            r="12"
            fill="#F59E0B"
            stroke="#FFF8EB"
            strokeWidth="2.2"
            filter={`url(#${uid}-softglow)`}
          />
          <rect x="126.3" y="34.5" width="3.4" height="8.8" rx="1.7" fill="#FFFFFF" />
          <circle cx="128" cy="47.4" r="2" fill="#FFFFFF" />
        </g>
      )}

      {/* ERROR: Little storm puff */}
      {isError && !isCompact && (
        <g>
          <path
            d="M 109 39 C 105 39, 103 34, 107 32 C 108 27, 116 26, 119 30 C 124 29, 128 33, 126 37 C 128 40, 124 43, 120 42 L 110 42 Z"
            fill="#9CA3AF"
            stroke="#6B7280"
            strokeWidth="1.2"
          />
          <path
            d="M 116 41 L 113.5 46.5 L 116.5 46.5 L 114.5 51.5"
            stroke="#F59E0B"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </g>
      )}

      {/* CELEBRATE or ECSTATIC: Starburst confetti */}
      {(pose === "celebrate" || (isEcstatic && !isSleeping && !isError)) &&
        !isCompact && (
          <g>
            <path
              d={starPath(30, 40, 7.2)}
              fill="#D97757"
              className={animate ? "pet-sparkle" : ""}
            />
            <path
              d={starPath(130, 36, 6.6)}
              fill="#F4C57A"
              className={animate ? "pet-sparkle-delay" : ""}
            />
            <path
              d={starPath(137, 84, 5)}
              fill="#E68A69"
              className={animate ? "pet-sparkle" : ""}
            />
            <path
              d={starPath(23, 86, 5.2)}
              fill="#F4C57A"
              className={animate ? "pet-sparkle-delay" : ""}
            />
          </g>
        )}

      {/* HAPPY or AFFECTIONATE: Floating warm heart */}
      {(pose === "happy" || (isAffectionate && !isSleeping && !isError)) &&
        !isCompact && (
          <g className={animate ? "pet-heart-float" : ""}>
            <path
              d="M 124 46 C 124 42.5, 119 41.5, 118 45 C 117 41.5, 112 42.5, 112 46 C 112 50.5, 118 54, 118 54 C 118 54, 124 50.5, 124 46 Z"
              fill="#F07368"
              stroke="#FFF6F4"
              strokeWidth="1.2"
            />
          </g>
        )}

      {/* CONCERNED: Tiny delicate sweat drop */}
      {isConcerned && !isCompact && !isError && (
        <path
          d="M 116 56 C 116 56, 121 63, 121 66.5 A 5 5 0 1 1 111 66.5 C 111 63, 116 56, 116 56 Z"
          fill="#93C5FD"
          fillOpacity="0.88"
          stroke="#60A5FA"
          strokeWidth="1.1"
        />
      )}

      {/* SLEEPING: Rising Z z z */}
      {isSleeping && !isCompact && (
        <g
          fill={palette.orbitPrimary}
          fontWeight="700"
          fontFamily="var(--font-sans)"
        >
          <text x="109" y="50" fontSize="11" className={animate ? "pet-zzz-1" : ""}>
            z
          </text>
          <text
            x="118"
            y="40"
            fontSize="13.5"
            className={animate ? "pet-zzz-2" : ""}
          >
            Z
          </text>
          <text x="127" y="30" fontSize="16" className={animate ? "pet-zzz-3" : ""}>
            Z
          </text>
        </g>
      )}

      {/* HUNGRY: Subtle wavy rumble lines */}
      {isHungry && !isCompact && (
        <g
          stroke={palette.orbitPrimary}
          strokeWidth="1.7"
          strokeLinecap="round"
          fill="none"
          opacity="0.72"
        >
          <path d="M 28 102 Q 31 99 34 102 T 40 102" />
          <path d="M 120 102 Q 123 99 126 102 T 132 102" />
        </g>
      )}
    </>
  );

  // =========================================================================
  // RENDERER 1: ANIME GIRL (星语美少女 · Refined Japanese AI Girlfriend Portrait)
  // =========================================================================
  const renderAnimeGirl = () => {
    const lookX = isThinking ? ex * 0.4 + 1.2 : ex;
    const lookY = isThinking ? -1.8 : isCoding ? 1.4 : isHungry ? 1 : ey;
    const showWaveHand =
      !isCompact &&
      !isCoding &&
      (pose === "happy" || pose === "celebrate" || isAffectionate);
    const intenseBlush = isShy || isAffectionate || isEcstatic || pose === "happy";

    return (
      <g>
        {/* Soft portrait ambient halo */}
        {!isCompact && (
          <circle
            cx="80"
            cy="80"
            r="60"
            fill={`url(#${uid}-gf-aura)`}
            opacity={isAffectionate || isEcstatic ? "0.95" : "0.72"}
          />
        )}

        {/* Subtle rear celestial ring for evolution stage 2+ */}
        {stage.id >= 2 && (
          <g transform="rotate(-14 80 80)" opacity="0.56">
            <ellipse
              cx="80"
              cy="80"
              rx="60"
              ry="17"
              stroke={`url(#${uid}-orbit1)`}
              strokeWidth={isCompact ? 2.2 : 1.5}
              strokeDasharray={stage.id >= 3 ? "none" : "5 4"}
              fill="none"
            />
          </g>
        )}

        {/* LAYER 1: LUSH SWEEPING BACK HAIR CASCADING PAST BOTH SHOULDERS */}
        <g className={animate && !isCompact ? "pet-hair-sway" : ""}>
          {/* Main flowing long hair silhouette with graceful tapered ends */}
          <path
            d="M 41 54 C 33 73, 27 98, 28 122 C 29 131, 33 139, 39 144 C 42 136, 44 132, 47 141 C 53 145, 62 142, 66 135 L 94 135 C 98 142, 107 145, 113 141 C 116 132, 118 136, 121 144 C 127 139, 131 131, 132 122 C 133 98, 127 73, 119 54 C 111 32, 97 26, 80 26 C 63 26, 49 32, 41 54 Z"
            fill={`url(#${uid}-gf-hair-back)`}
            stroke={gf.hairStroke}
            strokeWidth={isCompact ? 1.8 : 1.25}
            strokeLinejoin="round"
          />
          {/* Silky inner depth shadow behind shoulders */}
          <path
            d="M 46 84 C 41 104, 42 124, 49 138 L 111 138 C 118 124, 119 104, 114 84 Z"
            fill={gf.hairShadow}
            fillOpacity="0.48"
          />
          {/* Subtle vertical silky hair strand accents on outer cascades */}
          {!isCompact && (
            <g
              stroke={gf.hairHighlight}
              strokeWidth="1.2"
              strokeOpacity="0.34"
              strokeLinecap="round"
              fill="none"
            >
              <path d="M 39 76 C 34 95, 33 114, 37 131" />
              <path d="M 44 92 C 42 108, 43 122, 47 134" />
              <path d="M 121 76 C 126 95, 127 114, 123 131" />
              <path d="M 116 92 C 118 108, 117 122, 113 134" />
            </g>
          )}
        </g>

        {/* LAYER 2: SLENDER NECK, CLAVICLE & COZY OFF-SHOULDER KNIT / COLLARED BLOUSE */}
        <g>
          {/* Graceful slender neck */}
          <path
            d="M 73.8 99 L 73.2 113.5 C 73.2 117, 86.8 117, 86.8 113.5 L 86.2 99 Z"
            fill={`url(#${uid}-gf-skin)`}
          />
          {/* Delicate bare upper-chest / off-shoulder décolletage */}
          <path
            d="M 55 122 C 60 113, 68 110.5, 80 110.5 C 92 110.5, 100 113, 105 122 L 98 134 L 62 134 Z"
            fill={`url(#${uid}-gf-skin)`}
          />
          {/* Soft crescent shadow cast by chin onto neck */}
          <path
            d="M 73.7 103.8 Q 80 110.5 86.3 103.8 L 86.1 101 Q 80 105.5 73.9 101 Z"
            fill="#DFA592"
            fillOpacity="0.52"
          />
          {/* Delicate clavicle hints */}
          {!isCompact && (
            <g
              stroke="#DCAA98"
              strokeWidth="1"
              strokeLinecap="round"
              strokeOpacity="0.62"
              fill="none"
            >
              <path d="M 65.5 117.2 Q 72.5 119.4 77.2 117.6" />
              <path d="M 94.5 117.2 Q 87.5 119.4 82.8 117.6" />
            </g>
          )}

          {/* Cozy off-shoulder knit cardigan / chic blouse silhouette */}
          <path
            d="M 46 144 C 47 124, 54 115.5, 64 114.5 C 68.5 120.5, 74 124, 80 124.2 C 86 124, 91.5 120.5, 96 114.5 C 106 115.5, 113 124, 114 144 C 104 147.5, 56 147.5, 46 144 Z"
            fill={`url(#${uid}-gf-outfit)`}
            stroke={gf.outfitStroke}
            strokeWidth="1.25"
            strokeLinejoin="round"
          />

          {/* Soft inner camisole / blouse trim along V-neckline */}
          <path
            d="M 64.5 116.5 Q 80 127.5 95.5 116.5 L 92.5 123.5 Q 80 131.5 67.5 123.5 Z"
            fill={gf.collarColor}
            fillOpacity="0.92"
            stroke={gf.outfitStroke}
            strokeWidth="0.9"
            strokeOpacity="0.6"
          />

          {/* Delicate knit cardigan folds & lapel contour */}
          {!isCompact && (
            <g
              stroke={gf.outfitShade}
              strokeWidth="1.2"
              strokeLinecap="round"
              fill="none"
            >
              <path d="M 55 125 C 53.5 131, 53 137, 54 143" />
              <path d="M 105 125 C 106.5 131, 107 137, 106 143" />
              <path d="M 67 126 L 69 144" strokeOpacity="0.65" />
              <path d="M 93 126 L 91 144" strokeOpacity="0.65" />
            </g>
          )}

          {/* Delicate Satin Neck Ribbon + Flowing Tails */}
          <path
            d="M 68 117.5 Q 80 124.5 92 117.5"
            stroke={gf.ribbonDeep}
            strokeWidth="1.6"
            strokeLinecap="round"
            fill="none"
            opacity="0.85"
          />
          {/* Ribbon bow wings */}
          <path
            d="M 79.5 124.5 C 74 120.5, 69 121.5, 69.8 126.2 C 70.6 129.8, 75.8 128.4, 79.5 125.6 Z"
            fill={`url(#${uid}-gf-ribbon)`}
            stroke={gf.ribbonDeep}
            strokeWidth="0.85"
            strokeLinejoin="round"
          />
          <path
            d="M 80.5 124.5 C 86 120.5, 91 121.5, 90.2 126.2 C 89.4 129.8, 84.2 128.4, 80.5 125.6 Z"
            fill={`url(#${uid}-gf-ribbon)`}
            stroke={gf.ribbonDeep}
            strokeWidth="0.85"
            strokeLinejoin="round"
          />
          {/* Flowing ribbon tails */}
          <path
            d="M 78.2 126.5 C 76.2 132, 74 137, 72.5 141.5 M 81.8 126.5 C 83.8 132, 86 137, 87.5 141.5"
            stroke={gf.ribbonLight}
            strokeWidth="2.3"
            strokeLinecap="round"
            fill="none"
          />
          {/* Pendant Jewel / Brooch */}
          <circle
            cx="80"
            cy="125.2"
            r="3.2"
            fill={gf.jewelFill}
            stroke={gf.jewelBezel}
            strokeWidth="1"
          />
          <circle cx="79" cy="124.2" r="1" fill="#FFFFFF" fillOpacity="0.92" />
        </g>

        {/* ANIMATED WAVING HAND (on happy / celebrate / affectionate) */}
        {showWaveHand && (
          <g className={animate ? "pet-wave-hand" : ""}>
            <path
              d="M 106 125 C 115 119, 122 110, 124 100"
              stroke={gf.outfitLight}
              strokeWidth="8.2"
              strokeLinecap="round"
            />
            <path
              d="M 106 125 C 115 119, 122 110, 124 100"
              stroke={gf.outfitStroke}
              strokeWidth="1.2"
              strokeLinecap="round"
              fill="none"
            />
            <ellipse
              cx="125"
              cy="96.5"
              rx="4.6"
              ry="5.1"
              fill={`url(#${uid}-gf-skin)`}
              stroke="#D59F8C"
              strokeWidth="1.05"
            />
          </g>
        )}

        {/* LAYER 3: REFINED ANIME HEAD, TAPERED V-CHIN, SOULFUL EYES & LUSH BANGS */}
        <g
          transform={`translate(${(faceShiftX * 0.6).toFixed(2)}, ${(
            faceShiftY * 0.5
          ).toFixed(2)})`}
        >
          {/* Delicate ears + pearl/gold stud earrings */}
          <g>
            <ellipse
              cx="50.5"
              cy="80.5"
              rx="3.7"
              ry="5.4"
              fill={`url(#${uid}-gf-skin)`}
              stroke="#CFA08E"
              strokeWidth="1.05"
            />
            <ellipse
              cx="109.5"
              cy="80.5"
              rx="3.7"
              ry="5.4"
              fill={`url(#${uid}-gf-skin)`}
              stroke="#CFA08E"
              strokeWidth="1.05"
            />
            {!isCompact && (
              <>
                <circle
                  cx="50.2"
                  cy="85.2"
                  r="1.45"
                  fill={gf.jewelFill}
                  stroke={gf.jewelBezel}
                  strokeWidth="0.55"
                />
                <circle
                  cx="109.8"
                  cy="85.2"
                  r="1.45"
                  fill={gf.jewelFill}
                  stroke={gf.jewelBezel}
                  strokeWidth="0.55"
                />
              </>
            )}
          </g>

          {/* Graceful tapered V-chin & soft jawline anime face */}
          <path
            d="M 51.5 68 C 51 48, 109 48, 108.5 68 C 108.5 82.5, 104 92.5, 95 99.5 C 89.2 104, 84.2 106.2, 80 106.5 C 75.8 106.2, 70.8 104, 65 99.5 C 56 92.5, 51.5 82.5, 51.5 68 Z"
            fill={`url(#${uid}-gf-skin)`}
            stroke="#CDA08E"
            strokeWidth={isCompact ? 1.65 : 1.15}
            strokeLinejoin="round"
          />

          {/* Soft airbrushed radial-gradient cheek blush (never flat harsh circles!) */}
          <g className={animate && (isShy || isAffectionate) ? "pet-blush-pulse" : ""}>
            <ellipse
              cx="59.5"
              cy="87.2"
              rx="9.4"
              ry="5.1"
              fill={`url(#${uid}-gf-blush)`}
              opacity={intenseBlush ? "0.95" : "0.62"}
            />
            <ellipse
              cx="100.5"
              cy="87.2"
              rx="9.4"
              ry="5.1"
              fill={`url(#${uid}-gf-blush)`}
              opacity={intenseBlush ? "0.95" : "0.62"}
            />
            {/* Delicate anime blush lines when shy or affectionate */}
            {(isShy || isAffectionate) && !isCompact && (
              <g
                stroke={gf.blushCore}
                strokeWidth="0.95"
                strokeLinecap="round"
                opacity="0.72"
              >
                <line x1="55.8" y1="88.6" x2="57.6" y2="85.8" />
                <line x1="59.2" y1="89" x2="61" y2="86.2" />
                <line x1="62.4" y1="88.6" x2="64.1" y2="86" />
                <line x1="95.9" y1="88.6" x2="97.6" y2="86" />
                <line x1="99" y1="89" x2="100.8" y2="86.2" />
                <line x1="102.4" y1="88.6" x2="104.2" y2="85.8" />
              </g>
            )}
          </g>

          {/* SOULFUL GLOSSY JEWEL ANIME EYES */}
          {isSleeping ? (
            <g fill="none" strokeLinecap="round">
              {/* Closed serene curved eyelashes + outer wing flicks */}
              <path
                d="M 56.5 79.5 Q 65 85.2 73 79.5"
                stroke={gf.lashColor}
                strokeWidth="2.2"
              />
              <path
                d="M 57 79.8 L 54.5 78.6 M 103 79.8 L 105.5 78.6"
                stroke={gf.lashColor}
                strokeWidth="1.4"
              />
              <path
                d="M 87 79.5 Q 95 85.2 103.5 79.5"
                stroke={gf.lashColor}
                strokeWidth="2.2"
              />
            </g>
          ) : pose === "celebrate" || pose === "happy" ? (
            <g fill="none" strokeLinecap="round">
              {/* Joyful crescent smile eyes with graceful outer lash flicks */}
              <path
                d="M 56.5 81 Q 65 72.5 73 80.5"
                stroke={gf.lashColor}
                strokeWidth="2.5"
              />
              <path
                d="M 87 80.5 Q 95 72.5 103.5 81"
                stroke={gf.lashColor}
                strokeWidth="2.5"
              />
              {!isCompact && (
                <g stroke={gf.lashColor} strokeWidth="1.35">
                  <path d="M 56.8 80.2 L 54.4 78.5" />
                  <path d="M 103.2 80.2 L 105.6 78.5" />
                  <path
                    d="M 59 74.2 Q 65 71.2 71 74.2"
                    strokeWidth="0.85"
                    strokeOpacity="0.48"
                  />
                  <path
                    d="M 89 74.2 Q 95 71.2 101 74.2"
                    strokeWidth="0.85"
                    strokeOpacity="0.48"
                  />
                </g>
              )}
            </g>
          ) : isError ? (
            <g
              stroke={gf.lashColor}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            >
              {/* Cute flustered > < anime eyes */}
              <path d="M 59.5 75.5 L 70 79.8 L 59.5 84" />
              <path d="M 100.5 75.5 L 90 79.8 L 100.5 84" />
            </g>
          ) : (
            <g className={animate && !isCompact ? "pet-blink" : ""}>
              {[65, 95].map((cx, idx) => {
                const isLeft = idx === 0;
                const eyeY = 78.8;
                const px = cx + lookX * 0.55;
                const py = eyeY + 0.4 + lookY * 0.45;
                const ry = isSleepyEmotion ? 4.8 : 7.4;
                const irisRy = isSleepyEmotion ? 4.1 : 6.2;

                return (
                  <g key={cx}>
                    {/* Pearlescent sclera */}
                    <ellipse
                      cx={cx}
                      cy={eyeY}
                      rx="7.6"
                      ry={ry}
                      fill="#FFFDFD"
                    />
                    {/* Subtle upper eyelid cast shadow across top of sclera */}
                    <path
                      d={`M ${cx - 7.4} ${eyeY - ry * 0.15} A 7.6 ${ry} 0 0 1 ${cx + 7.4} ${eyeY - ry * 0.15} Q ${cx} ${eyeY - ry * 0.5} ${cx - 7.4} ${eyeY - ry * 0.15} Z`}
                      fill="#C6C0D4"
                      fillOpacity="0.34"
                    />

                    {/* Multi-stop jewel iris */}
                    <ellipse
                      cx={px}
                      cy={py}
                      rx="5.5"
                      ry={irisRy}
                      fill={`url(#${uid}-gf-iris)`}
                    />

                    {/* Luminous glowing lower iris crescent */}
                    {!isCompact && (
                      <path
                        d={`M ${px - 3.6} ${py + irisRy * 0.34} Q ${px} ${py + irisRy * 0.94} ${px + 3.6} ${py + irisRy * 0.34} Q ${px} ${py + irisRy * 0.62} ${px - 3.6} ${py + irisRy * 0.34} Z`}
                        fill={gf.irisRim}
                        fillOpacity="0.86"
                      />
                    )}

                    {/* Deep crystalline pupil */}
                    <ellipse
                      cx={px}
                      cy={py + 0.15}
                      rx="2.55"
                      ry={isSleepyEmotion ? 2 : 3.05}
                      fill={gf.irisDeep}
                    />

                    {/* Subtle iris upper depth veil */}
                    <ellipse
                      cx={px}
                      cy={py - irisRy * 0.48}
                      rx="4.8"
                      ry="1.8"
                      fill={gf.irisDeep}
                      fillOpacity="0.38"
                    />

                    {/* Dual crystalline specular catchlights */}
                    {isEcstatic ? (
                      <path
                        d={starPath(px - 1.9, py - 2.3, 2.7)}
                        fill="#FFFFFF"
                      />
                    ) : (
                      <ellipse
                        cx={px - 2.0}
                        cy={py - 2.4}
                        rx="2.1"
                        ry="1.85"
                        transform={`rotate(-18 ${px - 2.0} ${py - 2.4})`}
                        fill="#FFFFFF"
                      />
                    )}
                    {/* Secondary lower-right starlight glint */}
                    <circle
                      cx={px + 2.15}
                      cy={py + 2.35}
                      r="1.05"
                      fill="#FFFFFF"
                      fillOpacity="0.94"
                    />
                    {!isCompact && (
                      <circle
                        cx={px + 2.5}
                        cy={py - 1.3}
                        r="0.62"
                        fill="#FFFFFF"
                        fillOpacity="0.72"
                      />
                    )}

                    {/* Delicate lower lash rim accent */}
                    {!isCompact && (
                      <path
                        d={
                          isLeft
                            ? `M ${cx - 5.2} ${eyeY + ry * 0.82} Q ${cx} ${eyeY + ry * 1.04} ${cx + 4.8} ${eyeY + ry * 0.85}`
                            : `M ${cx - 4.8} ${eyeY + ry * 0.85} Q ${cx} ${eyeY + ry * 1.04} ${cx + 5.2} ${eyeY + ry * 0.82}`
                        }
                        stroke={gf.lashColor}
                        strokeWidth="0.95"
                        strokeOpacity="0.42"
                        strokeLinecap="round"
                        fill="none"
                      />
                    )}

                    {/* Sculpted curved upper eyelash with graceful outer wing flick */}
                    <path
                      d={
                        isLeft
                          ? `M ${cx - 8.6} ${isSleepyEmotion ? 75.5 : 74.2} C ${cx - 5.8} ${isSleepyEmotion ? 73.2 : 69.8}, ${cx + 2.8} ${isSleepyEmotion ? 73.5 : 70.2}, ${cx + 7.4} ${isSleepyEmotion ? 76.2 : 74.6} C ${cx + 3.2} ${isSleepyEmotion ? 75.2 : 72.2}, ${cx - 4.6} ${isSleepyEmotion ? 75.0 : 72.3}, ${cx - 7.8} ${isSleepyEmotion ? 77.2 : 76.2} Z`
                          : `M ${cx + 8.6} ${isSleepyEmotion ? 75.5 : 74.2} C ${cx + 5.8} ${isSleepyEmotion ? 73.2 : 69.8}, ${cx - 2.8} ${isSleepyEmotion ? 73.5 : 70.2}, ${cx - 7.4} ${isSleepyEmotion ? 76.2 : 74.6} C ${cx - 3.2} ${isSleepyEmotion ? 75.2 : 72.2}, ${cx + 4.6} ${isSleepyEmotion ? 75.0 : 72.3}, ${cx + 7.8} ${isSleepyEmotion ? 77.2 : 76.2} Z`
                      }
                      fill={gf.lashColor}
                    />

                    {/* Graceful outer lash wing & double-eyelid crease line */}
                    {!isCompact && (
                      <>
                        <path
                          d={
                            isLeft
                              ? `M ${cx - 7.6} ${isSleepyEmotion ? 75.2 : 73.8} L ${cx - 9.8} ${isSleepyEmotion ? 73.6 : 72.0} M ${cx - 6.8} ${isSleepyEmotion ? 76.6 : 75.4} L ${cx - 8.8} ${isSleepyEmotion ? 76.0 : 74.6}`
                              : `M ${cx + 7.6} ${isSleepyEmotion ? 75.2 : 73.8} L ${cx + 9.8} ${isSleepyEmotion ? 73.6 : 72.0} M ${cx + 6.8} ${isSleepyEmotion ? 76.6 : 75.4} L ${cx + 8.8} ${isSleepyEmotion ? 76.0 : 74.6}`
                          }
                          stroke={gf.lashColor}
                          strokeWidth="1.2"
                          strokeLinecap="round"
                        />
                        <path
                          d={
                            isLeft
                              ? `M ${cx - 6.2} ${isSleepyEmotion ? 71.8 : 69.5} Q ${cx - 0.5} ${isSleepyEmotion ? 70.2 : 67.2} ${cx + 5.4} ${isSleepyEmotion ? 71.8 : 69.8}`
                              : `M ${cx - 5.4} ${isSleepyEmotion ? 71.8 : 69.8} Q ${cx + 0.5} ${isSleepyEmotion ? 70.2 : 67.2} ${cx + 6.2} ${isSleepyEmotion ? 71.8 : 69.5}`
                          }
                          stroke="#B88676"
                          strokeWidth="0.9"
                          strokeOpacity="0.68"
                          strokeLinecap="round"
                          fill="none"
                        />
                      </>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* DELICATE EXPRESSIVE EYEBROWS */}
          {!isCompact && (
            <g
              stroke={gf.hairStroke}
              strokeWidth="1.25"
              strokeLinecap="round"
              fill="none"
              opacity="0.78"
            >
              {isPouty ? (
                <>
                  <path d="M 58 65.8 Q 64 66.8 70.5 68.8" />
                  <path d="M 102 65.8 Q 96 66.8 89.5 68.8" />
                </>
              ) : isConcerned || isHungry ? (
                <>
                  <path d="M 58 68.5 Q 64 66.4 70.2 64.8" />
                  <path d="M 102 68.5 Q 96 66.4 89.8 64.8" />
                </>
              ) : isShy ? (
                <>
                  <path d="M 58.5 67.2 Q 64.5 65.4 70.5 65.8" />
                  <path d="M 101.5 67.2 Q 95.5 65.4 89.5 65.8" />
                </>
              ) : (
                <>
                  <path d="M 58.5 66.2 Q 64.8 64 71 65.8" />
                  <path d="M 89 65.8 Q 95.2 64 101.5 66.2" />
                </>
              )}
            </g>
          )}

          {/* DELICATE NOSE SHADOW & PORCELAIN HIGHLIGHT DOT */}
          {!isCompact && (
            <g>
              <path
                d="M 79.6 85.4 Q 80 86.7 80.7 86.9"
                stroke="#CE9885"
                strokeWidth="0.95"
                strokeLinecap="round"
                fill="none"
              />
              <circle cx="79.5" cy="86.2" r="0.65" fill="#FFFDFB" fillOpacity="0.85" />
            </g>
          )}

          {/* SOFT ROSE EXPRESSIVE LIPS / MOUTH */}
          {pose === "celebrate" || isEcstatic ? (
            /* Sparkling happy open laugh */
            <g>
              <path
                d="M 74.2 92.4 Q 80 100.2 85.8 92.4 Q 80 93.8 74.2 92.4 Z"
                fill={gf.lipFill}
                stroke={gf.lipStroke}
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <path
                d="M 76.2 93.2 Q 80 94.3 83.8 93.2"
                stroke="#FFFDFC"
                strokeWidth="1.15"
                strokeLinecap="round"
                fill="none"
              />
            </g>
          ) : isPouty ? (
            /* Cute tsundere pout */
            <g>
              <path
                d="M 76.8 94.8 Q 80 92.4 83.2 94.8"
                stroke={gf.lipStroke}
                strokeWidth="1.45"
                strokeLinecap="round"
                fill="none"
              />
              <path
                d="M 78.6 96.4 Q 80 97.1 81.4 96.4"
                stroke={gf.lipFill}
                strokeWidth="1.1"
                strokeLinecap="round"
                opacity="0.7"
                fill="none"
              />
            </g>
          ) : isShy ? (
            /* Shy parted smile */
            <g>
              <path
                d="M 76.2 93.5 Q 80 96.8 83.8 93.5 Q 80 94.5 76.2 93.5 Z"
                fill={gf.lipFill}
                fillOpacity="0.82"
                stroke={gf.lipStroke}
                strokeWidth="1.15"
                strokeLinejoin="round"
              />
            </g>
          ) : isAffectionate ? (
            /* Warm affectionate girlfriend smile + soft lip gloss */
            <g>
              <path
                d="M 74.8 93.0 Q 80 97.6 85.2 93.0"
                stroke={gf.lipStroke}
                strokeWidth="1.45"
                strokeLinecap="round"
                fill="none"
              />
              <ellipse
                cx="80"
                cy="96.1"
                rx="2.6"
                ry="0.95"
                fill={gf.lipFill}
                fillOpacity="0.58"
              />
            </g>
          ) : isThinking || isApproval ? (
            /* Curious soft 'o' */
            <ellipse
              cx="80"
              cy="94.2"
              rx="2.1"
              ry="2.3"
              fill={gf.lipFill}
              fillOpacity="0.55"
              stroke={gf.lipStroke}
              strokeWidth="1.25"
            />
          ) : isError || isConcerned || isHungry ? (
            <path
              d="M 75.8 94.8 Q 77.9 92.8 80 94.8 T 84.2 94.8"
              stroke={gf.lipStroke}
              strokeWidth="1.35"
              strokeLinecap="round"
              fill="none"
            />
          ) : isSleeping || isSleepyEmotion ? (
            /* Soft sleeping breath */
            <ellipse
              cx="80"
              cy="94.2"
              rx="1.9"
              ry="1.35"
              fill={gf.lipFill}
              fillOpacity="0.65"
              stroke={gf.lipStroke}
              strokeWidth="1.05"
            />
          ) : (
            /* Gentle warm girlfriend smile with subtle rose lip tint */
            <g>
              <path
                d="M 75.4 93.2 Q 80 97.2 84.6 93.2"
                stroke={gf.lipStroke}
                strokeWidth="1.4"
                strokeLinecap="round"
                fill="none"
              />
              <path
                d="M 78 95.8 Q 80 96.7 82 95.8"
                stroke={gf.lipFill}
                strokeWidth="1.5"
                strokeLinecap="round"
                opacity="0.6"
                fill="none"
              />
            </g>
          )}

          {/* LAYER 4: LUSH MULTI-LAYERED BANGS, GLOSSY HALO RIBBON, SIDE LOCKS & AHOGE */}
          <g>
            {/* Soft forehead shadow cast by bangs */}
            {!isCompact && (
              <path
                d="M 52 67 C 58 63, 66 64, 71 71 C 74 63, 81 62, 85 71 C 89 63, 98 62, 108 67 L 106 55 L 54 55 Z"
                fill="#D49A89"
                fillOpacity="0.22"
              />
            )}

            {/* Main upper hair dome + airy sculpted bangs */}
            <path
              d="M 45 71 C 43 43, 59 29, 80 29 C 101 29, 117 43, 115 71 C 111 61, 106 54, 99 51 C 98 60, 95 66, 91.5 70.5 C 90.5 62, 89 56, 86.5 52 C 85 60, 82.5 67.5, 79.5 72 C 78.2 63, 76.5 56, 74 52 C 71.5 59, 68.5 66, 65.5 70 C 64.5 62, 63 56, 60.5 52 C 54.5 55, 49.5 62, 45 71 Z"
              fill={`url(#${uid}-gf-hair)`}
              stroke={gf.hairStroke}
              strokeWidth={isCompact ? 1.7 : 1.15}
              strokeLinejoin="round"
            />

            {/* Airy translucent inner forehead wisps */}
            {!isCompact && (
              <g fill={`url(#${uid}-gf-hair)`} fillOpacity="0.72">
                <path d="M 67 54 C 66.5 62, 68.5 68, 70.5 72.5 C 71.5 66, 71 59, 70 53 Z" />
                <path d="M 88 53 C 88 61, 86.5 67, 84.5 71.5 C 83.5 65, 84.5 58, 86 52 Z" />
              </g>
            )}

            {/* TRANSLUCENT ANIME GLOSSY HALO HIGHLIGHT RIBBON ("Angel Ring") */}
            <g opacity="0.74">
              <path
                d="M 55 49.5 C 60 44.8, 67 43.2, 72.5 44.5 L 70.5 48.2 C 65.8 47.4, 60.2 48.8, 56.2 52.2 Z"
                fill={`url(#${uid}-gf-halo)`}
              />
              <path
                d="M 75.5 44.2 C 79 43.6, 82.8 43.6, 86 44.3 L 84.8 48.0 C 81.8 47.5, 78.6 47.5, 75.8 48.0 Z"
                fill={`url(#${uid}-gf-halo)`}
              />
              <path
                d="M 89 44.8 C 95 44.0, 101 46.0, 105.5 50.2 L 103.2 52.8 C 99.5 49.4, 94.2 47.8, 88.8 48.4 Z"
                fill={`url(#${uid}-gf-halo)`}
              />
            </g>

            {/* Delicate stray hair wisp (ahoge) fluttering gently at the crown */}
            <path
              d="M 78.5 30.2 C 76.5 21.5, 84.5 18.5, 90.5 23.2 C 85.8 22.5, 82.2 25.2, 81.8 30.2 Z"
              fill={`url(#${uid}-gf-hair)`}
              stroke={gf.hairStroke}
              strokeWidth="1.05"
              strokeLinejoin="round"
            />

            {/* Wispy cheek-framing Hime / Face-framing side locks */}
            <g className={animate && !isCompact ? "pet-hair-sway" : ""}>
              <path
                d="M 46.5 60 C 41.5 76, 42.5 96, 51.5 113.5 C 53.5 102, 54 88, 53 74 C 52.4 67.5, 50.5 63, 46.5 60 Z"
                fill={`url(#${uid}-gf-hair)`}
                stroke={gf.hairStroke}
                strokeWidth="1.15"
                strokeLinejoin="round"
              />
              {!isCompact && (
                <path
                  d="M 52.2 76 C 51.2 88, 53 99, 57.2 108.5 C 56.4 98, 56 87, 55.2 78 Z"
                  fill={`url(#${uid}-gf-hair)`}
                  fillOpacity="0.86"
                />
              )}
            </g>
            <g className={animate && !isCompact ? "pet-hair-sway-alt" : ""}>
              <path
                d="M 113.5 60 C 118.5 76, 117.5 96, 108.5 113.5 C 106.5 102, 106 88, 107 74 C 107.6 67.5, 109.5 63, 113.5 60 Z"
                fill={`url(#${uid}-gf-hair)`}
                stroke={gf.hairStroke}
                strokeWidth="1.15"
                strokeLinejoin="round"
              />
              {!isCompact && (
                <path
                  d="M 107.8 76 C 108.8 88, 107 99, 102.8 108.5 C 103.6 98, 104 87, 104.8 78 Z"
                  fill={`url(#${uid}-gf-hair)`}
                  fillOpacity="0.86"
                />
              )}
            </g>

            {/* Elegant Signature Star / Gold Hairpin */}
            <g transform="rotate(16 102 54)">
              <rect
                x="94.5"
                y="53"
                width="13"
                height="2.4"
                rx="1.2"
                fill={gf.hairpinMain}
                stroke={gf.jewelBezel}
                strokeWidth="0.65"
              />
              <path
                d={starPath(106.5, 54.2, 4.9)}
                fill={gf.hairpinMain}
                stroke={gf.jewelBezel}
                strokeWidth="0.65"
              />
              <circle cx="106.5" cy="54.2" r="1.25" fill={gf.hairpinAccent} />
            </g>
          </g>
        </g>

        {/* CODING HANDS */}
        {isCoding && !isCompact && (
          <g>
            <ellipse
              cx="63"
              cy="116"
              rx="5.2"
              ry="4.6"
              fill={`url(#${uid}-gf-skin)`}
              stroke="#CFA08D"
              strokeWidth="1.05"
              className={animate ? "pet-type-l" : ""}
            />
            <ellipse
              cx="97"
              cy="116"
              rx="5.2"
              ry="4.6"
              fill={`url(#${uid}-gf-skin)`}
              stroke="#CFA08D"
              strokeWidth="1.05"
              className={animate ? "pet-type-r" : ""}
            />
          </g>
        )}

        {/* Evolution Stage 3+ orbiting starlight charm */}
        {stage.id >= 3 && !isCompact && (
          <g className={orbitAnimClass} style={{ transformOrigin: "80px 80px" }}>
            <path
              d={starPath(137, 70, 5.5)}
              fill={palette.starPrimary}
              filter={`url(#${uid}-softglow)`}
            />
            <circle cx="137" cy="70" r="1.5" fill="#FFFFFF" />
          </g>
        )}
      </g>
    );
  };

  // =========================================================================
  // RENDERER 1B: ANIME PRINCE (星穹王子 · Refined Royal Bishounen Companion)
  // =========================================================================
  const renderAnimePrince = () => {
    const lookX = isThinking ? ex * 0.4 + 1.2 : ex;
    const lookY = isThinking ? -1.6 : isCoding ? 1.4 : isHungry ? 0.9 : ey;
    const showGentleWave =
      !isCompact &&
      !isCoding &&
      (pose === "happy" || pose === "celebrate" || isAffectionate);
    const subtleBlush = isShy || isAffectionate || isEcstatic;

    // Prince theme harmonizes with active skin while keeping signature royal elegance
    const pr =
      skin === "obsidian"
        ? {
            hairLight: "#E8ECF5",
            hairMid: "#B6C0D4",
            hairDeep: "#74809B",
            hairStroke: "#535E78",
            tunicLight: "#2B3242",
            tunicDeep: "#1B202C",
            tunicStroke: "#141824",
            capeMain: "#243554",
            capeShade: "#162238",
            gold: "#EBC374",
            goldDeep: "#B98B38",
            eyeTop: "#1B2E66",
            eyeMid: "#3B82F6",
            eyeBottom: "#93C5FD",
            brooch: "#38BDF8",
            aura: "#93C5FD",
          }
        : skin === "jade"
        ? {
            hairLight: "#F3F6FA",
            hairMid: "#C8D3DE",
            hairDeep: "#8897A8",
            hairStroke: "#5F6E80",
            tunicLight: "#FBFBF7",
            tunicDeep: "#EAEBE2",
            tunicStroke: "#C6C9BC",
            capeMain: "#1D4A43",
            capeShade: "#12322D",
            gold: "#E7BE6B",
            goldDeep: "#B58936",
            eyeTop: "#134E4A",
            eyeMid: "#10B981",
            eyeBottom: "#86EFAC",
            brooch: "#34D399",
            aura: "#6EE7B7",
          }
        : skin === "starlight"
        ? {
            hairLight: "#F5F2FC",
            hairMid: "#CFC6E6",
            hairDeep: "#9286B5",
            hairStroke: "#675B8A",
            tunicLight: "#FCF9FF",
            tunicDeep: "#ECE5F7",
            tunicStroke: "#CCC2DF",
            capeMain: "#2E2759",
            capeShade: "#1D183D",
            gold: "#F1CA78",
            goldDeep: "#BC913B",
            eyeTop: "#312E81",
            eyeMid: "#6366F1",
            eyeBottom: "#C4B5FD",
            brooch: "#818CF8",
            aura: "#C4B5FD",
          }
        : {
            hairLight: "#F5F6FA",
            hairMid: "#CDD2DF",
            hairDeep: "#8F97AD",
            hairStroke: "#656D84",
            tunicLight: "#FFFDF9",
            tunicDeep: "#EFEAE0",
            tunicStroke: "#D2C9BA",
            capeMain: "#1E3054",
            capeShade: "#13203B",
            gold: "#E9BF6A",
            goldDeep: "#B78B36",
            eyeTop: "#17326B",
            eyeMid: "#3B82F6",
            eyeBottom: "#93C5FD",
            brooch: "#2563EB",
            aura: "#93C5FD",
          };

    return (
      <g>
        {/* Soft regal ambient halo */}
        {!isCompact && (
          <circle
            cx="80"
            cy="80"
            r="60"
            fill={pr.aura}
            fillOpacity={isAffectionate || isEcstatic ? "0.2" : "0.12"}
          />
        )}

        {/* Evolution stage 2+ subtle celestial ring */}
        {stage.id >= 2 && (
          <g transform="rotate(-14 80 80)" opacity="0.54">
            <ellipse
              cx="80"
              cy="80"
              rx="60"
              ry="17"
              stroke={`url(#${uid}-orbit1)`}
              strokeWidth={isCompact ? 2.2 : 1.5}
              strokeDasharray={stage.id >= 3 ? "none" : "5 4"}
              fill="none"
            />
          </g>
        )}

        {/* LAYER 1: BACK HAIR SILHOUETTE (Clean layered short prince cut + tapered nape) */}
        <g className={animate && !isCompact ? "pet-hair-sway" : ""}>
          <path
            d="M 45 64 C 42 44, 57 27, 80 27 C 103 27, 118 44, 115 64 C 117 74, 114 84, 108 92 C 106 99, 102 104, 96 107 L 64 107 C 58 104, 54 99, 52 92 C 46 84, 43 74, 45 64 Z"
            fill={pr.hairMid}
            stroke={pr.hairStroke}
            strokeWidth={isCompact ? 1.8 : 1.25}
            strokeLinejoin="round"
          />
          {/* Subtle darker nape shadow behind neck */}
          <path
            d="M 55 89 L 61 107 L 99 107 L 105 89 Z"
            fill={pr.hairDeep}
            fillOpacity="0.58"
          />
        </g>

        {/* LAYER 2: NECK, TAILORED ROYAL HIGH-COLLAR PRINCE UNIFORM & HALF-CAPE */}
        <g>
          {/* Structured neck */}
          <path
            d="M 72.5 98 L 71.5 113.5 C 71.5 117.5, 88.5 117.5, 88.5 113.5 L 87.5 98 Z"
            fill={`url(#${uid}-gf-skin)`}
          />
          {/* Chin cast shadow on neck */}
          <path
            d="M 72.5 103 Q 80 109.5 87.5 103 L 87.3 100.5 Q 80 105 72.7 100.5 Z"
            fill="#D89E8B"
            fillOpacity="0.48"
          />

          {/* Broad royal prince shoulders & tailored ivory tunic */}
          <path
            d="M 38 145 C 39 124, 47 115, 62 112.5 L 80 116 L 98 112.5 C 113 115, 121 124, 122 145 C 108 148.5, 52 148.5, 38 145 Z"
            fill={pr.tunicLight}
            stroke={pr.tunicStroke}
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          {/* Subtle inner tunic shading */}
          <path
            d="M 41 144 C 42 128, 48 120, 58 117 L 57 146 Z"
            fill={pr.tunicDeep}
            fillOpacity="0.65"
          />

          {/* Midnight-navy royal chest panel with gold trim */}
          <path
            d="M 62 117.5 L 80 123.5 L 98 117.5 L 96 146.5 L 64 146.5 Z"
            fill={pr.capeMain}
            stroke={pr.gold}
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          {/* Center gold placket & royal frog buttons */}
          <line
            x1="80"
            y1="123"
            x2="80"
            y2="146.5"
            stroke={pr.gold}
            strokeWidth="1.5"
          />
          {!isCompact && (
            <g stroke={pr.gold} strokeWidth="1.05" strokeLinecap="round">
              <line x1="68" y1="131" x2="77" y2="131" />
              <line x1="83" y1="131" x2="92" y2="131" />
              <line x1="68.5" y1="138.5" x2="77" y2="138.5" />
              <line x1="83" y1="138.5" x2="91.5" y2="138.5" />
              <circle cx="67.5" cy="131" r="1.3" fill={pr.gold} stroke="none" />
              <circle cx="92.5" cy="131" r="1.3" fill={pr.gold} stroke="none" />
              <circle cx="68" cy="138.5" r="1.3" fill={pr.gold} stroke="none" />
              <circle cx="92" cy="138.5" r="1.3" fill={pr.gold} stroke="none" />
            </g>
          )}

          {/* Sweeping royal navy half-cape draped over right shoulder */}
          <path
            d="M 94 112.5 C 107 113.5, 118 120, 124 144 C 117 147, 108 147.5, 101 146.5 C 99 135, 97 123, 94 112.5 Z"
            fill={pr.capeMain}
            stroke={pr.gold}
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M 103 119 C 111 124, 116 133, 118 145"
            stroke={pr.capeShade}
            strokeWidth="1.6"
            strokeLinecap="round"
            fill="none"
            opacity="0.7"
          />

          {/* Golden braided shoulder epaulettes */}
          <path
            d="M 46 118.5 Q 55 113 64 114.2"
            stroke={pr.gold}
            strokeWidth="3.8"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 46 118.5 Q 55 113 64 114.2"
            stroke={pr.goldDeep}
            strokeWidth="1.1"
            strokeDasharray="2.2 2.4"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 114 118.5 Q 105 113 96 114.2"
            stroke={pr.gold}
            strokeWidth="3.8"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 114 118.5 Q 105 113 96 114.2"
            stroke={pr.goldDeep}
            strokeWidth="1.1"
            strokeDasharray="2.2 2.4"
            strokeLinecap="round"
            fill="none"
          />

          {/* Royal high standing collar + pleated white cravat */}
          <path
            d="M 69 108.5 L 70 119 Q 80 124 90 119 L 91 108.5 Q 80 113.5 69 108.5 Z"
            fill={pr.capeMain}
            stroke={pr.gold}
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M 75.5 111.5 L 76.2 120.2 Q 80 122 83.8 120.2 L 84.5 111.5 Q 80 113.5 75.5 111.5 Z"
            fill="#FFFFFF"
            stroke="#DCDCE4"
            strokeWidth="0.7"
          />

          {/* Gold aiguillette cord across chest to cape clasp */}
          {!isCompact && (
            <path
              d="M 73 142 Q 91 139 104 126"
              stroke={pr.gold}
              strokeWidth="1.35"
              strokeLinecap="round"
              fill="none"
              opacity="0.92"
            />
          )}

          {/* Sapphire Collar Brooch */}
          <ellipse
            cx="80"
            cy="121.2"
            rx="3.1"
            ry="4.0"
            fill={pr.brooch}
            stroke={pr.gold}
            strokeWidth="1.15"
          />
          <circle cx="79" cy="119.8" r="1.05" fill="#FFFFFF" fillOpacity="0.92" />
        </g>

        {/* GENTLEMANLY GLOVED WAVE ON HAPPY / CELEBRATE / AFFECTIONATE */}
        {showGentleWave && (
          <g className={animate ? "pet-wave-hand" : ""}>
            <path
              d="M 112 126 C 120 120, 126 111, 128 101"
              stroke={pr.capeMain}
              strokeWidth="8.2"
              strokeLinecap="round"
            />
            <path
              d="M 112 126 C 120 120, 126 111, 128 101"
              stroke={pr.gold}
              strokeWidth="1.15"
              strokeLinecap="round"
              fill="none"
            />
            {/* Crisp white royal glove */}
            <ellipse
              cx="128.5"
              cy="97.5"
              rx="4.6"
              ry="5.2"
              fill="#FFFFFF"
              stroke="#C9CED8"
              strokeWidth="1.05"
            />
          </g>
        )}

        {/* LAYER 3: REFINED BISHOUNEN PRINCE FACE, SAPPHIRE EYES & LAYERED SILVER BANGS */}
        <g
          transform={`translate(${(faceShiftX * 0.6).toFixed(2)}, ${(
            faceShiftY * 0.5
          ).toFixed(2)})`}
        >
          {/* Clean sculpted ears */}
          <ellipse
            cx="50.5"
            cy="80"
            rx="3.6"
            ry="5.5"
            fill={`url(#${uid}-gf-skin)`}
            stroke="#CBA08E"
            strokeWidth="1.05"
          />
          <ellipse
            cx="109.5"
            cy="80"
            rx="3.6"
            ry="5.5"
            fill={`url(#${uid}-gf-skin)`}
            stroke="#CBA08E"
            strokeWidth="1.05"
          />

          {/* Refined masculine anime face with slightly sharper jawline */}
          <path
            d="M 51.5 67 C 51 47, 109 47, 108.5 67 C 108.4 81.5, 104.5 92, 94.5 99.5 C 88.5 104.2, 83.8 106.8, 80 107 C 76.2 106.8, 71.5 104.2, 65.5 99.5 C 55.5 92, 51.6 81.5, 51.5 67 Z"
            fill={`url(#${uid}-gf-skin)`}
            stroke="#C99F8D"
            strokeWidth={isCompact ? 1.65 : 1.15}
            strokeLinejoin="round"
          />

          {/* Subtle noble cheek warmth (prominent when shy/affectionate) */}
          <g className={animate && (isShy || isAffectionate) ? "pet-blush-pulse" : ""}>
            <ellipse
              cx="59.5"
              cy="86.8"
              rx="8.2"
              ry="4.2"
              fill={`url(#${uid}-gf-blush)`}
              opacity={subtleBlush ? "0.82" : "0.32"}
            />
            <ellipse
              cx="100.5"
              cy="86.8"
              rx="8.2"
              ry="4.2"
              fill={`url(#${uid}-gf-blush)`}
              opacity={subtleBlush ? "0.82" : "0.32"}
            />
          </g>

          {/* Subtle nose bridge */}
          {!isCompact && (
            <path
              d="M 79.4 84.5 L 78.9 88.3 L 80.7 88.7"
              stroke="#C99986"
              strokeWidth="1.05"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
              opacity="0.72"
            />
          )}

          {/* LUMINOUS SAPPHIRE PRINCE EYES (slightly sleeker almond proportion) */}
          {isSleeping ? (
            <g fill="none" strokeLinecap="round">
              <path
                d="M 57 79 Q 65 84 73 79"
                stroke="#3A4256"
                strokeWidth="2.1"
              />
              <path
                d="M 87 79 Q 95 84 103 79"
                stroke="#3A4256"
                strokeWidth="2.1"
              />
            </g>
          ) : pose === "celebrate" || pose === "happy" ? (
            <g fill="none" strokeLinecap="round">
              <path
                d="M 57 80.5 Q 65 73.5 73 80"
                stroke="#3A4256"
                strokeWidth="2.35"
              />
              <path
                d="M 87 80 Q 95 73.5 103 80.5"
                stroke="#3A4256"
                strokeWidth="2.35"
              />
            </g>
          ) : (
            <g
              className={animate ? "pet-blink" : ""}
              style={{ transformOrigin: "80px 79px" }}
            >
              {[65, 95].map((cx) => (
                <g key={cx}>
                  {/* Sclera */}
                  <ellipse
                    cx={cx}
                    cy="79.2"
                    rx="8.4"
                    ry="6.6"
                    fill="#FFFFFF"
                  />
                  {/* Sleek masculine upper lash line */}
                  <path
                    d={`M ${cx - 8.6} 77.6 Q ${cx} 71.8 ${cx + 8.6} 77.6`}
                    stroke="#2E3548"
                    strokeWidth="2.45"
                    strokeLinecap="round"
                    fill="none"
                  />
                  {/* Dynamic gaze-tracking sapphire iris */}
                  <g
                    transform={`translate(${(lookX * 0.9).toFixed(2)}, ${(
                      lookY * 0.7
                    ).toFixed(2)})`}
                  >
                    <ellipse
                      cx={cx}
                      cy="79.4"
                      rx="5.2"
                      ry="5.5"
                      fill={pr.eyeMid}
                    />
                    <path
                      d={`M ${cx - 5.1} 78.2 A 5.2 5.4 0 0 1 ${cx + 5.1} 78.2 L ${cx + 5.1} 75.2 Q ${cx} 72.5 ${cx - 5.1} 75.2 Z`}
                      fill={pr.eyeTop}
                    />
                    <ellipse
                      cx={cx}
                      cy="82.4"
                      rx="3.4"
                      ry="1.7"
                      fill={pr.eyeBottom}
                      fillOpacity="0.88"
                    />
                    <circle cx={cx} cy="79.5" r="2.1" fill="#0F1B3A" />
                    {/* Crisp starlight catchlights */}
                    <circle cx={cx - 2.1} cy="77.2" r="1.55" fill="#FFFFFF" />
                    <circle
                      cx={cx + 2.0}
                      cy="81.6"
                      r="0.85"
                      fill="#FFFFFF"
                      fillOpacity="0.9"
                    />
                  </g>
                  {/* Subtle lower lid & upper crease */}
                  {!isCompact && (
                    <>
                      <path
                        d={`M ${cx - 6.2} 84.8 Q ${cx} 86.2 ${cx + 6.2} 84.8`}
                        stroke="#7D869E"
                        strokeWidth="0.8"
                        strokeOpacity="0.55"
                        strokeLinecap="round"
                        fill="none"
                      />
                      <path
                        d={`M ${cx - 6.5} 72.2 Q ${cx} 70.2 ${cx + 6.5} 72.2`}
                        stroke="#B88E7C"
                        strokeWidth="0.8"
                        strokeOpacity="0.55"
                        strokeLinecap="round"
                        fill="none"
                      />
                    </>
                  )}
                </g>
              ))}
            </g>
          )}

          {/* Refined masculine silver-slate eyebrows */}
          <g
            stroke={pr.hairStroke}
            strokeWidth="1.65"
            strokeLinecap="round"
            fill="none"
          >
            {isPouty || emotion === "focused" ? (
              <>
                <path d="M 56.5 69.5 L 72 71.8" />
                <path d="M 103.5 69.5 L 88 71.8" />
              </>
            ) : isConcerned || isShy ? (
              <>
                <path d="M 56.5 71.6 Q 64 68.5 72 69.6" />
                <path d="M 103.5 71.6 Q 96 68.5 88 69.6" />
              </>
            ) : (
              <>
                <path d="M 56.5 70.4 Q 64.5 68.2 72.2 69.8" />
                <path d="M 103.5 70.4 Q 95.5 68.2 87.8 69.8" />
              </>
            )}
          </g>

          {/* EXPRESSIVE PRINCE MOUTH */}
          {pose === "celebrate" || pose === "happy" || isEcstatic ? (
            <path
              d="M 74.5 93.2 Q 80 98.4 85.5 93.2 Q 80 94.4 74.5 93.2 Z"
              fill="#D97C7C"
              stroke="#9D5D55"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
          ) : isPouty ? (
            <path
              d="M 76 95.2 Q 80 93.4 84 95.2"
              stroke="#9D5D55"
              strokeWidth="1.35"
              strokeLinecap="round"
              fill="none"
            />
          ) : isShy ? (
            <path
              d="M 76.2 94.2 Q 80 95.6 83.8 94.2"
              stroke="#9D5D55"
              strokeWidth="1.3"
              strokeLinecap="round"
              fill="none"
            />
          ) : isSleeping || isSleepyEmotion ? (
            <path
              d="M 77.2 94.6 Q 80 95.6 82.8 94.6"
              stroke="#9D5D55"
              strokeWidth="1.2"
              strokeLinecap="round"
              fill="none"
            />
          ) : (
            /* Composed, warm regal half-smile */
            <path
              d="M 74.8 93.8 Q 80 97.2 85.2 93.4"
              stroke="#9D5D55"
              strokeWidth="1.35"
              strokeLinecap="round"
              fill="none"
            />
          )}

          {/* LAYER 4: LAYERED SILVERY-PLATINUM PRINCE HAIR & SWEEPING BANGS */}
          <g>
            {/* Soft forehead shadow cast by bangs */}
            {!isCompact && (
              <path
                d="M 52 67 C 60 63, 70 65, 76 74 C 81 64, 92 63, 108 67 L 106 53 L 54 53 Z"
                fill="#C89B8B"
                fillOpacity="0.28"
              />
            )}
            {/* Main sculpted prince crown & side-swept bangs */}
            <path
              d="M 46 69 C 43 47, 56 26, 80 26 C 104 26, 117 47, 114 69 C 111 63, 107 58, 103 65 C 101 58, 96 55, 92 67 C 89 58, 84 55, 79 72 C 75 61, 70 57, 65 68 C 62 59, 57 57, 53 66 C 50 61, 48 64, 46 69 Z"
              fill={pr.hairLight}
              stroke={pr.hairStroke}
              strokeWidth={isCompact ? 1.7 : 1.2}
              strokeLinejoin="round"
            />
            {/* Layered silver shading near tips */}
            <path
              d="M 48 56 C 55 48, 66 49, 72 58 C 77 48, 88 48, 94 58 C 100 49, 108 50, 112 58 C 110 64, 106 61, 103 65 C 99 58, 95 57, 92 67 C 88 58, 83 56, 79 72 C 74 61, 69 58, 65 68 C 61 59, 57 58, 53 66 Z"
              fill={pr.hairMid}
              fillOpacity="0.58"
            />
            {/* Crisp layered outer hair tufts framing cheeks */}
            <path
              d="M 46 65 C 43 74, 45 84, 51 90 C 50 82, 50 74, 53 66 Z"
              fill={pr.hairLight}
              stroke={pr.hairStroke}
              strokeWidth="1.05"
              strokeLinejoin="round"
            />
            <path
              d="M 114 65 C 117 74, 115 84, 109 90 C 110 82, 110 74, 107 66 Z"
              fill={pr.hairLight}
              stroke={pr.hairStroke}
              strokeWidth="1.05"
              strokeLinejoin="round"
            />
            {/* Crown sheen highlight */}
            {!isCompact && (
              <path
                d="M 60 41 Q 72 34 84 36 Q 94 37 101 43"
                stroke="#FFFFFF"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeOpacity="0.72"
                fill="none"
              />
            )}
          </g>
        </g>

        {/* CODING POSE: Gloved hands typing */}
        {isCoding && !isCompact && (
          <g>
            <ellipse
              cx="63"
              cy="116"
              rx="5.2"
              ry="4.6"
              fill="#FFFFFF"
              stroke="#C9CED8"
              strokeWidth="1.05"
              className={animate ? "pet-type-l" : ""}
            />
            <ellipse
              cx="97"
              cy="116"
              rx="5.2"
              ry="4.6"
              fill="#FFFFFF"
              stroke="#C9CED8"
              strokeWidth="1.05"
              className={animate ? "pet-type-r" : ""}
            />
          </g>
        )}

        {/* Evolution Stage 3+ orbiting starlight charm */}
        {stage.id >= 3 && !isCompact && (
          <g className={orbitAnimClass} style={{ transformOrigin: "80px 80px" }}>
            <path
              d={starPath(137, 70, 5.5)}
              fill={pr.gold}
              filter={`url(#${uid}-softglow)`}
            />
            <circle cx="137" cy="70" r="1.5" fill="#FFFFFF" />
          </g>
        )}
      </g>
    );
  };

  // =========================================================================
  // RENDERER 2: PUPPY (元气小狗 · Shiba/Corgi)
  // =========================================================================
  const renderPuppy = () => {
    const lookX = isThinking ? ex * 0.4 + 1.2 : ex;
    const lookY = isThinking ? -2 : isCoding ? 1.5 : isHungry ? 1 : ey;

    return (
      <g>
        {/* WAGGING FLUFFY CURLED SHIBA TAIL */}
        <g className={tailAnimClass}>
          <path
            d="M 106 116 C 127 110, 134 90, 121 82 C 113 78, 108 86, 114 92 C 118 96, 115 104, 104 106 Z"
            fill={`url(#${uid}-body)`}
            stroke={palette.bodyStroke}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="M 119 84 C 125 88, 125 97, 118 103"
            stroke={palette.furCream}
            strokeWidth="3.2"
            strokeLinecap="round"
            fill="none"
          />
        </g>

        {/* CHUBBY SEATED BODY */}
        <path
          d="M 52 126 C 50 105, 60 95, 80 95 C 100 95, 110 105, 108 126 C 107 136, 97 140, 80 140 C 63 140, 53 136, 52 126 Z"
          fill={`url(#${uid}-body)`}
          stroke={palette.bodyStroke}
          strokeWidth={isCompact ? 2.2 : 1.6}
        />
        {/* Creamy fluffy chest */}
        <path
          d="M 65 103 C 64 118, 69 132, 80 133 C 91 132, 96 118, 95 103 Q 80 110 65 103 Z"
          fill={palette.furCream}
        />
        {/* Cute collar + golden star bell */}
        <path
          d="M 60 101 Q 80 109 100 101"
          stroke={palette.ribbon}
          strokeWidth="4.4"
          strokeLinecap="round"
          fill="none"
        />
        <circle
          cx="80"
          cy="108"
          r="4.2"
          fill={palette.starPrimary}
          stroke="#B47625"
          strokeWidth="1.1"
        />
        <circle cx="80" cy="108" r="1.2" fill="#FFFDF8" />

        {/* CUTE PAWS WITH PINK TOE BEANS */}
        {!isCompact && (
          <g>
            <g className={animate && isCoding ? "pet-type-l" : ""}>
              <ellipse
                cx={isCoding ? 62 : 62}
                cy={isCoding ? 114 : isBouncing ? 108 : 131}
                rx="8.5"
                ry="6.6"
                fill={palette.furCream}
                stroke={palette.bodyStroke}
                strokeWidth="1.4"
              />
              <circle
                cx="62"
                cy={isCoding ? 115 : isBouncing ? 109 : 132.5}
                r="2.4"
                fill={palette.earInner}
              />
              <circle
                cx="58.5"
                cy={isCoding ? 112 : isBouncing ? 106 : 129.5}
                r="1.1"
                fill={palette.earInner}
              />
              <circle
                cx="62"
                cy={isCoding ? 111 : isBouncing ? 105 : 128.8}
                r="1.1"
                fill={palette.earInner}
              />
              <circle
                cx="65.5"
                cy={isCoding ? 112 : isBouncing ? 106 : 129.5}
                r="1.1"
                fill={palette.earInner}
              />
            </g>
            <g className={animate && isCoding ? "pet-type-r" : ""}>
              <ellipse
                cx={isCoding ? 98 : 98}
                cy={isCoding ? 114 : isBouncing ? 108 : 131}
                rx="8.5"
                ry="6.6"
                fill={palette.furCream}
                stroke={palette.bodyStroke}
                strokeWidth="1.4"
              />
              <circle
                cx="98"
                cy={isCoding ? 115 : isBouncing ? 109 : 132.5}
                r="2.4"
                fill={palette.earInner}
              />
              <circle
                cx="94.5"
                cy={isCoding ? 112 : isBouncing ? 106 : 129.5}
                r="1.1"
                fill={palette.earInner}
              />
              <circle
                cx="98"
                cy={isCoding ? 111 : isBouncing ? 105 : 128.8}
                r="1.1"
                fill={palette.earInner}
              />
              <circle
                cx="101.5"
                cy={isCoding ? 112 : isBouncing ? 106 : 129.5}
                r="1.1"
                fill={palette.earInner}
              />
            </g>
          </g>
        )}

        {/* HEAD GROUP */}
        <g
          transform={`translate(${(faceShiftX * 0.6).toFixed(2)}, ${(
            faceShiftY * 0.5
          ).toFixed(2)})`}
        >
          {/* Perky Shiba/Corgi Ears with subtle twitch */}
          <g className={animate && !isCompact ? "pet-ear-twitch" : ""}>
            <path
              d="M 48 64 C 38 40, 50 32, 65 49 Z"
              fill={`url(#${uid}-body)`}
              stroke={palette.bodyStroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M 51 58 C 46 45, 53 40, 61 50 Z" fill={palette.earInner} />
          </g>
          <g className={animate && !isCompact ? "pet-ear-twitch-delay" : ""}>
            <path
              d="M 112 64 C 122 40, 110 32, 95 49 Z"
              fill={`url(#${uid}-body)`}
              stroke={palette.bodyStroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M 109 58 C 114 45, 107 40, 99 50 Z" fill={palette.earInner} />
          </g>

          {/* Rounded fluffy Shiba head with chubby cheeks */}
          <path
            d="M 44 77 C 44 52, 60 44, 80 44 C 100 44, 116 52, 116 77 C 116 95, 101 105, 80 105 C 59 105, 44 95, 44 77 Z"
            fill={`url(#${uid}-body)`}
            stroke={palette.bodyStroke}
            strokeWidth={isCompact ? 2.2 : 1.6}
          />

          {/* Classic Cream Shiba Cheek & Muzzle Mask */}
          <path
            d="M 47 82 C 47 71, 61 74, 71 79 C 75 81, 85 81, 89 79 C 99 74, 113 71, 113 82 C 113 96, 98 104, 80 104 C 62 104, 47 96, 47 82 Z"
            fill={palette.furCream}
          />

          {/* Iconic Shiba cream dot eyebrows */}
          <ellipse
            cx="65"
            cy="66.5"
            rx="3.6"
            ry="2.2"
            transform={`rotate(${isPouty ? 18 : isConcerned || isHungry ? -18 : -8} 65 66.5)`}
            fill={palette.furCream}
          />
          <ellipse
            cx="95"
            cy="66.5"
            rx="3.6"
            ry="2.2"
            transform={`rotate(${isPouty ? -18 : isConcerned || isHungry ? 18 : 8} 95 66.5)`}
            fill={palette.furCream}
          />

          {/* Rosy Blush */}
          <g className={animate && (isShy || isAffectionate) ? "pet-blush-pulse" : ""}>
            <ellipse
              cx="56.5"
              cy="86.5"
              rx="6.2"
              ry="3.4"
              fill={palette.blush}
              fillOpacity={blushBoost ? "0.52" : "0.26"}
            />
            <ellipse
              cx="103.5"
              cy="86.5"
              rx="6.2"
              ry="3.4"
              fill={palette.blush}
              fillOpacity={blushBoost ? "0.52" : "0.26"}
            />
          </g>

          {/* PUPPY EYES */}
          {isSleeping ? (
            <g stroke={palette.eyeFill} strokeWidth="2.4" strokeLinecap="round" fill="none">
              <path d="M 60 78 Q 66 83 72 78" />
              <path d="M 88 78 Q 94 83 100 78" />
            </g>
          ) : pose === "celebrate" || pose === "happy" ? (
            <g stroke={palette.eyeFill} strokeWidth="2.6" strokeLinecap="round" fill="none">
              <path d="M 60 80 Q 66 72.5 72 80" />
              <path d="M 88 80 Q 94 72.5 100 80" />
            </g>
          ) : isError ? (
            <g stroke={palette.eyeFill} strokeWidth="2.3" strokeLinecap="round">
              <line x1="62" y1="74" x2="70" y2="82" />
              <line x1="70" y1="74" x2="62" y2="82" />
              <line x1="90" y1="74" x2="98" y2="82" />
              <line x1="98" y1="74" x2="90" y2="82" />
            </g>
          ) : (
            <g className={animate && !isCompact ? "pet-blink" : ""}>
              {[66, 94].map((cx) => (
                <g key={cx}>
                  <ellipse
                    cx={cx}
                    cy="77.5"
                    rx="5.4"
                    ry={isSleepyEmotion ? 3.8 : isHungry ? 6.5 : 5.8}
                    fill={palette.eyeFill}
                  />
                  {isEcstatic ? (
                    <path
                      d={starPath(cx - 1.2 + lookX * 0.45, 75.5 + lookY * 0.45, 2.4)}
                      fill="#FFFFFF"
                    />
                  ) : (
                    <circle
                      cx={cx - 1.5 + lookX * 0.5}
                      cy={75.4 + lookY * 0.5}
                      r="2.1"
                      fill="#FFFFFF"
                    />
                  )}
                  <circle
                    cx={cx + 2 + lookX * 0.35}
                    cy={79.6 + lookY * 0.35}
                    r="1"
                    fill="#FFFFFF"
                    fillOpacity="0.88"
                  />
                </g>
              ))}
            </g>
          )}

          {/* Shiny Button Nose */}
          <ellipse cx="80" cy="84" rx="4.4" ry="3.2" fill={palette.nose} />
          <ellipse cx="78.8" cy="83" rx="1.4" ry="0.8" fill="#FFFFFF" fillOpacity="0.55" />

          {/* Puppy Mouth + Happy Pink Tongue */}
          {pose === "celebrate" || pose === "happy" || isEcstatic ? (
            <g>
              <path
                d="M 73 88.5 Q 76.5 92.5 80 88.8 Q 83.5 92.5 87 88.5"
                stroke={palette.mouthStroke}
                strokeWidth="1.9"
                strokeLinecap="round"
                fill="none"
              />
              <path
                d="M 76.8 90.8 C 76.8 98.5, 83.2 98.5, 83.2 90.8 Z"
                fill="#F58990"
                stroke={palette.mouthStroke}
                strokeWidth="1.2"
              />
            </g>
          ) : isPouty ? (
            <path
              d="M 75.5 92 Q 80 89 84.5 92"
              stroke={palette.mouthStroke}
              strokeWidth="1.9"
              strokeLinecap="round"
              fill="none"
            />
          ) : isError || isHungry || isConcerned ? (
            <path
              d="M 75 91.5 Q 77.5 89.2 80 91.5 T 85 91.5"
              stroke={palette.mouthStroke}
              strokeWidth="1.8"
              strokeLinecap="round"
              fill="none"
            />
          ) : (
            <path
              d="M 73.5 88.8 Q 76.8 92.6 80 89 Q 83.2 92.6 86.5 88.8"
              stroke={palette.mouthStroke}
              strokeWidth="1.85"
              strokeLinecap="round"
              fill="none"
            />
          )}
        </g>

        {/* Evolution stage 2+ floating star charm */}
        {stage.id >= 2 && !isCompact && (
          <g className={orbitAnimClass} style={{ transformOrigin: "80px 84px" }}>
            <path d={starPath(134, 70, 5.4)} fill={palette.starPrimary} />
          </g>
        )}
      </g>
    );
  };

  // =========================================================================
  // RENDERER 3: KITTEN (软萌小猫 · Calico/Cream)
  // =========================================================================
  const renderKitten = () => {
    const lookX = isThinking ? ex * 0.4 + 1.2 : ex;
    const lookY = isThinking ? -2 : isCoding ? 1.5 : isHungry ? 1 : ey;

    return (
      <g>
        {/* GRACEFULLY SWISHING LONG CAT TAIL */}
        <g className={tailAnimClass}>
          <path
            d="M 103 125 C 122 126, 134 114, 131 99 C 129 90, 121 86, 123 79"
            stroke={`url(#${uid}-body)`}
            strokeWidth="8.5"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M 103 125 C 122 126, 134 114, 131 99 C 129 90, 121 86, 123 79"
            stroke={palette.bodyStroke}
            strokeWidth="1.5"
            strokeLinecap="round"
            fill="none"
            opacity="0.65"
          />
          <circle cx="123" cy="79" r="4" fill={palette.furCream} />
        </g>

        {/* COZY SEATED KITTEN BODY */}
        <path
          d="M 55 127 C 54 106, 63 97, 80 97 C 97 97, 106 106, 105 127 C 104 137, 94 140, 80 140 C 66 140, 56 137, 55 127 Z"
          fill={palette.furCream}
          stroke={palette.bodyStroke}
          strokeWidth={isCompact ? 2.2 : 1.5}
        />
        {/* Soft calico/coat shoulder patch */}
        <path
          d="M 57 111 C 62 103, 72 101, 76 111 C 71 118, 61 119, 57 111 Z"
          fill={`url(#${uid}-body)`}
          fillOpacity="0.88"
        />
        {/* Ribbon collar + tiny Orrery star charm */}
        <path
          d="M 62 101 Q 80 108 98 101"
          stroke={palette.ribbon}
          strokeWidth="3.8"
          strokeLinecap="round"
          fill="none"
        />
        <path d={starPath(80, 108, 4.4)} fill={palette.starPrimary} />

        {/* DAINTY FRONT PAWS */}
        {!isCompact && (
          <g>
            <g className={animate && isCoding ? "pet-type-l" : ""}>
              <ellipse
                cx="66"
                cy={isCoding ? 114 : isBouncing ? 109 : 133}
                rx="7.4"
                ry="5.6"
                fill={palette.furCream}
                stroke={palette.bodyStroke}
                strokeWidth="1.4"
              />
              <circle
                cx="66"
                cy={isCoding ? 115 : isBouncing ? 110 : 134}
                r="2"
                fill={palette.earInner}
              />
            </g>
            <g className={animate && isCoding ? "pet-type-r" : ""}>
              <ellipse
                cx="94"
                cy={isCoding ? 114 : isBouncing ? 109 : 133}
                rx="7.4"
                ry="5.6"
                fill={palette.furCream}
                stroke={palette.bodyStroke}
                strokeWidth="1.4"
              />
              <circle
                cx="94"
                cy={isCoding ? 115 : isBouncing ? 110 : 134}
                r="2"
                fill={palette.earInner}
              />
            </g>
          </g>
        )}

        {/* KITTEN HEAD GROUP */}
        <g
          transform={`translate(${(faceShiftX * 0.6).toFixed(2)}, ${(
            faceShiftY * 0.5
          ).toFixed(2)})`}
        >
          {/* Pointed Triangular Cat Ears with soft pink inner ears */}
          <g className={animate && !isCompact ? "pet-ear-twitch" : ""}>
            <path
              d="M 48 66 L 44 37 L 69 51 Z"
              fill={`url(#${uid}-body)`}
              stroke={palette.bodyStroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M 51 60 L 49 44 L 64 53 Z" fill={palette.earInner} />
          </g>
          <g className={animate && !isCompact ? "pet-ear-twitch-delay" : ""}>
            <path
              d="M 112 66 L 116 37 L 91 51 Z"
              fill={palette.furCream}
              stroke={palette.bodyStroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M 109 60 L 111 44 L 96 53 Z" fill={palette.earInner} />
          </g>

          {/* Soft round kitten head */}
          <ellipse
            cx="80"
            cy="77"
            rx="34"
            ry="29.5"
            fill={palette.furCream}
            stroke={palette.bodyStroke}
            strokeWidth={isCompact ? 2.2 : 1.55}
          />

          {/* Calico/Cream forehead patch & delicate tabby stripes */}
          <path
            d="M 49 65 C 53 49, 71 47, 81 55 C 74 64, 59 69, 49 65 Z"
            fill={`url(#${uid}-body)`}
            fillOpacity="0.9"
          />
          <g stroke={palette.bodyStroke} strokeWidth="1.5" strokeLinecap="round" opacity="0.62">
            <line x1="76" y1="51" x2="76" y2="57" />
            <line x1="80" y1="49.5" x2="80" y2="57.5" />
            <line x1="84" y1="51" x2="84" y2="57" />
          </g>

          {/* Delicate Cat Whiskers */}
          {!isCompact && (
            <g stroke={palette.mouthStroke} strokeWidth="1.25" strokeLinecap="round" opacity="0.65">
              <line x1="40" y1="81" x2="53" y2="83" />
              <line x1="39" y1="86.5" x2="52" y2="86.5" />
              <line x1="42" y1="92" x2="54" y2="89.5" />
              <line x1="120" y1="81" x2="107" y2="83" />
              <line x1="121" y1="86.5" x2="108" y2="86.5" />
              <line x1="118" y1="92" x2="106" y2="89.5" />
            </g>
          )}

          {/* Rosy Blush */}
          <g className={animate && (isShy || isAffectionate) ? "pet-blush-pulse" : ""}>
            <ellipse
              cx="57.5"
              cy="86"
              rx="6"
              ry="3.4"
              fill={palette.blush}
              fillOpacity={blushBoost ? "0.52" : "0.28"}
            />
            <ellipse
              cx="102.5"
              cy="86"
              rx="6"
              ry="3.4"
              fill={palette.blush}
              fillOpacity={blushBoost ? "0.52" : "0.28"}
            />
          </g>

          {/* BIG GLOSSY CAT EYES */}
          {isSleeping ? (
            <g stroke={palette.eyeFill} strokeWidth="2.3" strokeLinecap="round" fill="none">
              <path d="M 60 78 Q 66 83 72 78" />
              <path d="M 88 78 Q 94 83 100 78" />
            </g>
          ) : pose === "celebrate" || pose === "happy" ? (
            <g stroke={palette.eyeFill} strokeWidth="2.5" strokeLinecap="round" fill="none">
              <path d="M 60 79.5 Q 66 72.5 72 79.5" />
              <path d="M 88 79.5 Q 94 72.5 100 79.5" />
            </g>
          ) : isError ? (
            <g stroke={palette.eyeFill} strokeWidth="2.3" strokeLinecap="round">
              <line x1="62" y1="74" x2="70" y2="82" />
              <line x1="70" y1="74" x2="62" y2="82" />
              <line x1="90" y1="74" x2="98" y2="82" />
              <line x1="98" y1="74" x2="90" y2="82" />
            </g>
          ) : (
            <g className={animate && !isCompact ? "pet-blink" : ""}>
              {[66, 94].map((cx) => (
                <g key={cx}>
                  <ellipse
                    cx={cx}
                    cy="77.5"
                    rx="6.2"
                    ry={isSleepyEmotion ? 4.2 : 6.6}
                    fill={`url(#${uid}-iris)`}
                  />
                  <ellipse
                    cx={cx + lookX * 0.45}
                    cy={77.8 + lookY * 0.45}
                    rx="3.4"
                    ry={isSleepyEmotion ? 2.8 : 4.5}
                    fill={palette.eyeFill}
                  />
                  {isEcstatic ? (
                    <path
                      d={starPath(cx - 1.4 + lookX * 0.4, 75.4 + lookY * 0.4, 2.5)}
                      fill="#FFFFFF"
                    />
                  ) : (
                    <circle
                      cx={cx - 1.8 + lookX * 0.45}
                      cy={75.2 + lookY * 0.45}
                      r="2.1"
                      fill="#FFFFFF"
                    />
                  )}
                  <circle
                    cx={cx + 2 + lookX * 0.3}
                    cy={80.2 + lookY * 0.3}
                    r="1"
                    fill="#FFFFFF"
                    fillOpacity="0.88"
                  />
                </g>
              ))}
              {isPouty && (
                <g stroke={palette.mouthStroke} strokeWidth="1.6" strokeLinecap="round">
                  <line x1="60" y1="70" x2="70" y2="73" />
                  <line x1="100" y1="70" x2="90" y2="73" />
                </g>
              )}
              {(isConcerned || isHungry) && (
                <g stroke={palette.mouthStroke} strokeWidth="1.5" strokeLinecap="round" opacity="0.72">
                  <line x1="60" y1="72" x2="69" y2="69.5" />
                  <line x1="100" y1="72" x2="91" y2="69.5" />
                </g>
              )}
            </g>
          )}

          {/* Tiny Pink Triangle Cat Nose */}
          <path d="M 77.6 83.2 L 82.4 83.2 L 80 86.2 Z" fill="#F2949C" />

          {/* Signature :3 Cat Mouth */}
          {pose === "celebrate" ? (
            <path
              d="M 74 88.2 Q 80 96 86 88.2 Z"
              fill="#F58F98"
              stroke={palette.mouthStroke}
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          ) : isPouty ? (
            <path
              d="M 76 91 Q 80 88.5 84 91"
              stroke={palette.mouthStroke}
              strokeWidth="1.7"
              strokeLinecap="round"
              fill="none"
            />
          ) : (
            <path
              d="M 73.5 88.2 Q 76.8 92 80 88.4 Q 83.2 92 86.5 88.2"
              stroke={palette.mouthStroke}
              strokeWidth="1.75"
              strokeLinecap="round"
              fill="none"
            />
          )}
        </g>

        {/* Soft purr sparkles when happy/affectionate */}
        {(pose === "happy" || isAffectionate) && !isCompact && (
          <g>
            <path
              d={starPath(35, 62, 4.2)}
              fill={palette.starPrimary}
              className={animate ? "pet-sparkle" : ""}
            />
            <path
              d={starPath(126, 60, 3.8)}
              fill={palette.orbitPrimary}
              className={animate ? "pet-sparkle-delay" : ""}
            />
          </g>
        )}
      </g>
    );
  };

  // =========================================================================
  // RENDERER 4: CELESTIAL ORB (星轨星灵 · Classic Refined)
  // =========================================================================
  const renderOrb = () => (
    <g>
      {/* BACK HALF of Orbit Ring 1 */}
      <g transform="rotate(-17 80 86)">
        <path
          d="M 24 86 A 56 20 0 0 1 136 86"
          stroke={`url(#${uid}-orbit1)`}
          strokeWidth={isCompact ? 3.2 : 2.3}
          strokeOpacity="0.45"
          strokeLinecap="round"
          fill="none"
        />
      </g>

      {/* BACK HALF of Orbit Ring 2 (Lv 5+) */}
      {stage.id >= 2 && (
        <g transform="rotate(22 80 86)">
          <path
            d="M 28 86 A 52 17 0 0 1 132 86"
            stroke={`url(#${uid}-orbit2)`}
            strokeWidth={isCompact ? 2.4 : 1.75}
            strokeOpacity="0.38"
            strokeLinecap="round"
            fill="none"
          />
        </g>
      )}

      {/* Stage 2+ Twin Celestial Ear-Fins */}
      {stage.id >= 2 && (
        <g>
          <path
            d="M 52 62 C 42 42, 54 34, 65 51 Z"
            fill={`url(#${uid}-body)`}
            stroke={palette.bodyStroke}
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M 54 57 C 48 45, 55 41, 61 52 Z"
            fill={palette.earInner}
            fillOpacity="0.72"
          />
          <path
            d="M 108 62 C 118 42, 106 34, 95 51 Z"
            fill={`url(#${uid}-body)`}
            stroke={palette.bodyStroke}
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M 106 57 C 112 45, 105 41, 99 52 Z"
            fill={palette.earInner}
            fillOpacity="0.72"
          />
        </g>
      )}

      {/* Main Celestial Orb Body */}
      <circle
        cx="80"
        cy="84"
        r="35"
        fill={`url(#${uid}-body)`}
        stroke={palette.bodyStroke}
        strokeWidth={isCompact ? 2.4 : 1.6}
      />
      <ellipse
        cx="67"
        cy="65"
        rx="12.5"
        ry="6.8"
        transform="rotate(-28 67 65)"
        fill="#FFFFFF"
        fillOpacity={skin === "obsidian" ? "0.14" : "0.42"}
      />
      <circle
        cx="58"
        cy="74"
        r="2.4"
        fill="#FFFFFF"
        fillOpacity={skin === "obsidian" ? "0.16" : "0.38"}
      />
      <path
        d="M 57 107 A 31 31 0 0 0 105 105"
        stroke={palette.rimLight}
        strokeWidth="2.2"
        strokeOpacity={skin === "obsidian" ? "0.48" : "0.52"}
        strokeLinecap="round"
        fill="none"
      />
      {!isCompact && !isCoding && (
        <path
          d={starPath(80, 106, 4.4)}
          fill={palette.bellyStar}
          fillOpacity="0.65"
        />
      )}

      {/* EXPRESSIVE FACE GROUP */}
      <g transform={`translate(${faceShiftX.toFixed(2)}, ${faceShiftY.toFixed(2)})`}>
        <g className={animate && (isShy || isAffectionate) ? "pet-blush-pulse" : ""}>
          <ellipse
            cx="57.5"
            cy="91.5"
            rx="6.2"
            ry="3.6"
            fill={palette.blush}
            fillOpacity={blushBoost ? "0.52" : "0.28"}
          />
          <ellipse
            cx="102.5"
            cy="91.5"
            rx="6.2"
            ry="3.6"
            fill={palette.blush}
            fillOpacity={blushBoost ? "0.52" : "0.28"}
          />
        </g>

        {isSleeping ? (
          <g
            stroke={skin === "obsidian" ? "#FFF2E6" : palette.eyeFill}
            strokeWidth="2.5"
            strokeLinecap="round"
            fill="none"
          >
            <path d="M 61 83 Q 67 88 73 83" />
            <path d="M 87 83 Q 93 88 99 83" />
          </g>
        ) : pose === "celebrate" ? (
          <g
            stroke={skin === "obsidian" ? "#FFF2E6" : palette.eyeFill}
            strokeWidth="2.8"
            strokeLinecap="round"
            fill="none"
          >
            <path d="M 60.5 85 Q 67 76.5 73.5 85" />
            <path d="M 86.5 85 Q 93 76.5 99.5 85" />
          </g>
        ) : pose === "happy" ? (
          <g
            stroke={skin === "obsidian" ? "#FFF2E6" : palette.eyeFill}
            strokeWidth="2.7"
            strokeLinecap="round"
            fill="none"
          >
            <path d="M 61 84.5 Q 67 78 73 84.5" />
            <path d="M 87 84.5 Q 93 78 99 84.5" />
          </g>
        ) : isError ? (
          <g
            stroke={skin === "obsidian" ? "#FFF2E6" : palette.eyeFill}
            strokeWidth="2.4"
            strokeLinecap="round"
          >
            <line x1="63" y1="79" x2="71" y2="87" />
            <line x1="71" y1="79" x2="63" y2="87" />
            <line x1="89" y1="79" x2="97" y2="87" />
            <line x1="97" y1="79" x2="89" y2="87" />
          </g>
        ) : (
          <g className={animate && !isCompact ? "pet-blink" : ""}>
            {(() => {
              const eyeColor = skin === "obsidian" ? "#FFF2E6" : palette.eyeFill;
              const catchColor = skin === "obsidian" ? "#E58869" : palette.eyeCatch;
              const lookX = isThinking ? ex * 0.4 + 1.2 : ex;
              const lookY = isThinking
                ? -2.2
                : isCoding
                ? 1.5
                : isHungry
                ? 1.1
                : ey;
              const ry = isSleepyEmotion
                ? 4
                : isCoding
                ? 5.2
                : isHungry
                ? 6.8
                : isApproval
                ? 6.7
                : 6.1;
              const rx = isHungry ? 5.6 : 5.2;
              return (
                <>
                  {[67, 93].map((cx) => (
                    <g key={cx}>
                      <ellipse cx={cx} cy="83" rx={rx} ry={ry} fill={eyeColor} />
                      {isEcstatic ? (
                        <path
                          d={starPath(cx - 1.5 + lookX * 0.5, 80.8 + lookY * 0.5, 2.5)}
                          fill={catchColor}
                        />
                      ) : (
                        <circle
                          cx={cx - 1.7 + lookX * 0.55}
                          cy={80.6 + lookY * 0.55}
                          r={isHungry ? 2.4 : 2.1}
                          fill={catchColor}
                        />
                      )}
                      <circle
                        cx={cx + 2.2 + lookX * 0.4}
                        cy={85.4 + lookY * 0.4}
                        r="1.05"
                        fill={catchColor}
                        fillOpacity="0.88"
                      />
                    </g>
                  ))}
                  {(isHungry || isConcerned) && (
                    <g
                      stroke={skin === "obsidian" ? "#F7C5B0" : palette.mouthStroke}
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      opacity="0.72"
                    >
                      <line x1="61" y1="74.5" x2="68.5" y2="72.5" />
                      <line x1="99" y1="74.5" x2="91.5" y2="72.5" />
                    </g>
                  )}
                  {isPouty && (
                    <g
                      stroke={skin === "obsidian" ? "#F7C5B0" : palette.mouthStroke}
                      strokeWidth="1.7"
                      strokeLinecap="round"
                    >
                      <line x1="61" y1="72.5" x2="69" y2="75.2" />
                      <line x1="99" y1="72.5" x2="91" y2="75.2" />
                    </g>
                  )}
                </>
              );
            })()}
          </g>
        )}

        {/* ORB MOUTH */}
        {(() => {
          const mStroke = skin === "obsidian" ? "#F7C5B0" : palette.mouthStroke;
          if (pose === "celebrate") {
            return (
              <path
                d="M 73.5 91.5 Q 80 100.5 86.5 91.5 Z"
                fill={palette.blush}
                stroke={mStroke}
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            );
          }
          if (isPouty) {
            return (
              <path
                d="M 76 94.5 Q 80 91.8 84 94.5"
                stroke={mStroke}
                strokeWidth="1.9"
                strokeLinecap="round"
                fill="none"
              />
            );
          }
          if (pose === "happy") {
            return (
              <path
                d="M 74.5 92 Q 80 97.5 85.5 92"
                stroke={mStroke}
                strokeWidth="2.1"
                strokeLinecap="round"
                fill="none"
              />
            );
          }
          if (isThinking || isApproval) {
            return (
              <circle
                cx="80"
                cy="93.8"
                r="2.6"
                fill="none"
                stroke={mStroke}
                strokeWidth="1.9"
              />
            );
          }
          if (isError || isHungry || isConcerned) {
            return (
              <path
                d="M 74.5 94.5 Q 77.2 92 80 94.5 T 85.5 94.5"
                stroke={mStroke}
                strokeWidth="1.9"
                strokeLinecap="round"
                fill="none"
              />
            );
          }
          if (isSleeping) {
            return (
              <path
                d="M 77.5 93.5 Q 80 95.5 82.5 93.5"
                stroke={mStroke}
                strokeWidth="1.6"
                strokeLinecap="round"
                fill="none"
              />
            );
          }
          return (
            <path
              d="M 75.5 92.2 Q 80 96.2 84.5 92.2"
              stroke={mStroke}
              strokeWidth="2"
              strokeLinecap="round"
              fill="none"
            />
          );
        })()}
      </g>

      {/* FRONT HALF of Orbit Ring 1 */}
      <g transform="rotate(-17 80 86)">
        <path
          d="M 136 86 A 56 20 0 0 1 24 86"
          stroke={`url(#${uid}-orbit1)`}
          strokeWidth={isCompact ? 3.2 : 2.3}
          strokeLinecap="round"
          fill="none"
        />
        <g className={orbitAnimClass} style={{ transformOrigin: "80px 86px" }}>
          <path
            d={starPath(134, 86, isCompact ? 6.8 : 6.2)}
            fill={palette.starPrimary}
            filter={isCompact ? undefined : `url(#${uid}-softglow)`}
          />
          <circle cx="134" cy="86" r="1.8" fill="#FFFFFF" />
          {stage.id >= 3 && (
            <circle cx="28" cy="86" r="3.4" fill={palette.starSecondary} />
          )}
        </g>
      </g>

      {/* FRONT HALF of Orbit Ring 2 */}
      {stage.id >= 2 && (
        <g transform="rotate(22 80 86)">
          <path
            d="M 132 86 A 52 17 0 0 1 28 86"
            stroke={`url(#${uid}-orbit2)`}
            strokeWidth={isCompact ? 2.4 : 1.75}
            strokeLinecap="round"
            fill="none"
          />
          <circle
            cx="33"
            cy="91"
            r={isCompact ? 3.8 : 3.5}
            fill={palette.starSecondary}
          />
          <circle
            cx="127"
            cy="81"
            r={isCompact ? 3.2 : 2.9}
            fill={palette.orbitPrimary}
          />
        </g>
      )}

      {/* FLOATING MINI PAWS */}
      {!isCompact && (
        <g>
          <g className={animate && isCoding ? "pet-type-l" : ""}>
            <ellipse
              cx={isCoding ? 62 : isBouncing ? 47 : 49}
              cy={isCoding ? 114 : isBouncing ? 87 : isSleeping ? 105 : 99}
              rx="6.6"
              ry="5.2"
              transform={`rotate(${isBouncing ? -28 : isCoding ? 14 : -14} ${
                isCoding ? 62 : 49
              } ${isCoding ? 114 : 99})`}
              fill={palette.pawFill}
              stroke={palette.pawStroke}
              strokeWidth="1.4"
            />
          </g>
          <g className={animate && isCoding ? "pet-type-r" : ""}>
            <ellipse
              cx={isCoding ? 98 : isBouncing ? 113 : 111}
              cy={isCoding ? 114 : isBouncing ? 87 : isSleeping ? 105 : 99}
              rx="6.6"
              ry="5.2"
              transform={`rotate(${isBouncing ? 28 : isCoding ? -14 : 14} ${
                isCoding ? 98 : 111
              } ${isCoding ? 114 : 99})`}
              fill={palette.pawFill}
              stroke={palette.pawStroke}
              strokeWidth="1.4"
            />
          </g>
        </g>
      )}
    </g>
  );

  const renderBuiltinSvg = () => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 160 160"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`select-none overflow-visible ${className}`}
      role="img"
      aria-label={`${pet.name} (${stage.title} Lv.${level})`}
    >
      <defs>
        <radialGradient id={`${uid}-body`} cx="35%" cy="28%" r="72%">
          <stop offset="0%" stopColor={palette.bodyTop} />
          <stop offset="56%" stopColor={palette.bodyMid} />
          <stop offset="100%" stopColor={palette.bodyDeep} />
        </radialGradient>

        <linearGradient
          id={`${uid}-hair`}
          x1="80"
          y1="30"
          x2="80"
          y2="138"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor={palette.hairTop} />
          <stop offset="52%" stopColor={palette.hairMid} />
          <stop offset="100%" stopColor={palette.hairDeep} />
        </linearGradient>

        <radialGradient id={`${uid}-skin`} cx="44%" cy="32%" r="74%">
          <stop offset="0%" stopColor="#FFF7F1" />
          <stop offset="68%" stopColor="#FDE5D7" />
          <stop offset="100%" stopColor="#F6CFC0" />
        </radialGradient>

        <linearGradient
          id={`${uid}-iris`}
          x1="0"
          y1="0"
          x2="0"
          y2="1"
        >
          <stop offset="0%" stopColor={palette.eyeIrisTop} />
          <stop offset="100%" stopColor={palette.eyeIrisBottom} />
        </linearGradient>

        {/* Upgraded AI Girlfriend Multi-Stop Gradients */}
        <linearGradient
          id={`${uid}-gf-hair`}
          x1="80"
          y1="24"
          x2="80"
          y2="120"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor={gf.hairHighlight} />
          <stop offset="44%" stopColor={gf.hairMid} />
          <stop offset="86%" stopColor={gf.hairDeep} />
          <stop offset="100%" stopColor={gf.hairShadow} />
        </linearGradient>

        <linearGradient
          id={`${uid}-gf-hair-back`}
          x1="80"
          y1="26"
          x2="80"
          y2="146"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor={gf.hairMid} />
          <stop offset="52%" stopColor={gf.hairDeep} />
          <stop offset="100%" stopColor={gf.hairShadow} />
        </linearGradient>

        <linearGradient
          id={`${uid}-gf-halo`}
          x1="54"
          y1="44"
          x2="106"
          y2="52"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor={gf.hairHalo} stopOpacity="0.25" />
          <stop offset="50%" stopColor={gf.hairHalo} stopOpacity="0.95" />
          <stop offset="100%" stopColor={gf.hairHalo} stopOpacity="0.25" />
        </linearGradient>

        <radialGradient id={`${uid}-gf-skin`} cx="46%" cy="30%" r="76%">
          <stop offset="0%" stopColor="#FFFBF8" />
          <stop offset="62%" stopColor="#FDEAE0" />
          <stop offset="100%" stopColor="#F5CEC0" />
        </radialGradient>

        <radialGradient id={`${uid}-gf-blush`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={gf.blushCore} stopOpacity="0.68" />
          <stop offset="58%" stopColor={gf.blushCore} stopOpacity="0.26" />
          <stop offset="100%" stopColor={gf.blushCore} stopOpacity="0" />
        </radialGradient>

        <linearGradient id={`${uid}-gf-iris`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={gf.irisDeep} />
          <stop offset="38%" stopColor={gf.irisMid} />
          <stop offset="82%" stopColor={gf.irisGlow} />
          <stop offset="100%" stopColor={gf.irisRim} />
        </linearGradient>

        <linearGradient
          id={`${uid}-gf-outfit`}
          x1="80"
          y1="112"
          x2="80"
          y2="148"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor={gf.outfitLight} />
          <stop offset="62%" stopColor={gf.outfitMid} />
          <stop offset="100%" stopColor={gf.outfitShade} />
        </linearGradient>

        <linearGradient id={`${uid}-gf-ribbon`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={gf.ribbonLight} />
          <stop offset="100%" stopColor={gf.ribbonDeep} />
        </linearGradient>

        <radialGradient id={`${uid}-gf-aura`} cx="50%" cy="46%" r="52%">
          <stop offset="0%" stopColor={gf.auraSoft} stopOpacity="0.24" />
          <stop offset="65%" stopColor={gf.auraSoft} stopOpacity="0.06" />
          <stop offset="100%" stopColor={gf.auraSoft} stopOpacity="0" />
        </radialGradient>

        <radialGradient id={`${uid}-aura`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={palette.aura} stopOpacity="0.28" />
          <stop
            offset="62%"
            stopColor={palette.orbitPrimary}
            stopOpacity="0.1"
          />
          <stop offset="100%" stopColor={palette.aura} stopOpacity="0" />
        </radialGradient>

        <linearGradient
          id={`${uid}-orbit1`}
          x1="16"
          y1="64"
          x2="144"
          y2="104"
          gradientUnits="userSpaceOnUse"
        >
          <stop
            offset="0%"
            stopColor={palette.orbitSecondary}
            stopOpacity="0.95"
          />
          <stop
            offset="50%"
            stopColor={palette.orbitPrimary}
            stopOpacity="0.95"
          />
          <stop
            offset="100%"
            stopColor={palette.starSecondary}
            stopOpacity="0.85"
          />
        </linearGradient>

        <linearGradient
          id={`${uid}-orbit2`}
          x1="140"
          y1="54"
          x2="20"
          y2="112"
          gradientUnits="userSpaceOnUse"
        >
          <stop
            offset="0%"
            stopColor={palette.starPrimary}
            stopOpacity="0.88"
          />
          <stop
            offset="100%"
            stopColor={palette.orbitPrimary}
            stopOpacity="0.45"
          />
        </linearGradient>

        <linearGradient
          id={`${uid}-screen`}
          x1="56"
          y1="106"
          x2="104"
          y2="134"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#262836" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#161822" stopOpacity="0.95" />
        </linearGradient>

        <linearGradient
          id={`${uid}-crown`}
          x1="62"
          y1="28"
          x2="98"
          y2="50"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFE8A3" />
          <stop offset="55%" stopColor="#EBB75E" />
          <stop offset="100%" stopColor="#C98932" />
        </linearGradient>

        <filter
          id={`${uid}-softglow`}
          x="-30%"
          y="-30%"
          width="160%"
          height="160%"
        >
          <feGaussianBlur stdDeviation="2.6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Subtle floating ground shadow */}
      {!isCompact && (
        <ellipse
          cx="80"
          cy="146"
          rx={isBouncing ? 24 : 30}
          ry={isBouncing ? 4.6 : 6}
          fill={palette.shadow}
        />
      )}

      {/* Stage 3+ (Lv 12+): Warm luminous halo & astrolabe dial */}
      {stage.id >= 3 && !isCompact && (
        <g opacity="0.92">
          <circle cx="80" cy="84" r="64" fill={`url(#${uid}-aura)`} />
          <g className={animate ? "pet-orbit-slow" : ""}>
            <circle
              cx="80"
              cy="84"
              r="58"
              stroke={palette.orbitPrimary}
              strokeWidth="1"
              strokeOpacity="0.4"
              strokeDasharray="3 5"
            />
            {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map(
              (deg) => (
                <line
                  key={deg}
                  x1="80"
                  y1="23"
                  x2="80"
                  y2={deg % 90 === 0 ? "29" : "26.5"}
                  stroke={palette.orbitPrimary}
                  strokeWidth={deg % 90 === 0 ? "1.6" : "1"}
                  strokeOpacity={deg % 90 === 0 ? "0.68" : "0.4"}
                  strokeLinecap="round"
                  transform={`rotate(${deg} 80 84)`}
                />
              )
            )}
          </g>
        </g>
      )}

      {/* Stage 4 (Lv 25+): Radiant harmonic prism halo */}
      {stage.id >= 4 && !isCompact && (
        <g>
          <path
            d={starPath(80, 84, 68)}
            stroke={palette.starPrimary}
            strokeWidth="1.2"
            strokeOpacity="0.34"
            fill="none"
          />
          <path
            d={starPath(24, 34, 6)}
            fill={palette.starPrimary}
            className={animate ? "pet-sparkle" : ""}
          />
          <path
            d={starPath(137, 40, 5)}
            fill={palette.starSecondary}
            className={animate ? "pet-sparkle-delay" : ""}
          />
          <path
            d={starPath(132, 124, 4.5)}
            fill={palette.orbitPrimary}
            className={animate ? "pet-sparkle" : ""}
          />
        </g>
      )}

      {/* Browsing Pose: Concentric radar scan ripples */}
      {isBrowsing && !isCompact && (
        <g>
          <circle
            cx="80"
            cy="84"
            r="44"
            stroke={palette.orbitPrimary}
            strokeWidth="1.8"
            fill="none"
            className={animate ? "pet-radar" : ""}
          />
          <circle
            cx="80"
            cy="84"
            r="34"
            stroke={palette.starPrimary}
            strokeWidth="1.4"
            strokeDasharray="4 4"
            fill="none"
            opacity="0.7"
          />
        </g>
      )}

      {/* Main Animated Mascot Group */}
      <g className={bodyAnimClass}>
        {species === "anime_girl"
          ? renderAnimeGirl()
          : species === "anime_prince"
          ? renderAnimePrince()
          : species === "puppy"
          ? renderPuppy()
          : species === "kitten"
          ? renderKitten()
          : renderOrb()}

        {renderAccessories()}
        {renderPoseProps()}
      </g>
    </svg>
  );

  const renderPortraitWith3DTilt = (
    imgUrl: string,
    label: string,
    isSmall: boolean
  ) => {
    const tiltStyle =
      animate && !isSmall
        ? {
            transform: `perspective(520px) rotateY(${(ex * 3.8).toFixed(
              2
            )}deg) rotateX(${(-ey * 2.8).toFixed(2)}deg)`,
            transition: "transform 160ms ease-out",
          }
        : undefined;
    return (
      <div
        style={{ width: size, height: size, ...tiltStyle }}
        className={`relative select-none ${
          animate && !isSmall ? "pet-float" : ""
        } ${className}`}
        role="img"
        aria-label={label}
        title={label}
      >
        <div
          className={`w-full h-full overflow-hidden ${
            isSmall ? "rounded-full" : "rounded-2xl shadow-xs"
          }`}
        >
          <img
            src={imgUrl}
            alt={label}
            draggable={false}
            onError={() => {
              if (currentAvatarKey) {
                setFailedAvatarKey(currentAvatarKey);
              }
            }}
            className="w-full h-full object-cover select-none pointer-events-none"
          />
        </div>
        {effectiveAccessory !== "none" && size >= 44 && (
          <svg
            viewBox="0 0 160 160"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 w-full h-full overflow-visible drop-shadow-[0_2px_4px_rgba(0,0,0,0.28)]"
          >
            <defs>
              <linearGradient
                id={`${uid}-crown`}
                x1="62"
                y1="28"
                x2="98"
                y2="50"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#FFE8A3" />
                <stop offset="55%" stopColor="#EBB75E" />
                <stop offset="100%" stopColor="#C98932" />
              </linearGradient>
            </defs>
            <g
              transform="scale(1.08)"
              style={{ transformOrigin: "80px 80px" }}
            >
              {renderAccessories(true)}
            </g>
          </svg>
        )}
      </div>
    );
  };

  if (matchedAiCharacter && !customAvatarFailed) {
    if (size <= 56) {
      return renderPortraitWith3DTilt(
        matchedAiCharacter.imageUrl,
        matchedAiCharacter.name,
        true
      );
    }

    return (
      <div
        style={{ width: size, height: size }}
        className={`relative select-none ${className}`}
        role="img"
        aria-label={`${matchedAiCharacter.name} (3D GLB)`}
      >
        <Suspense
          fallback={renderPortraitWith3DTilt(
            matchedAiCharacter.imageUrl,
            matchedAiCharacter.name,
            false
          )}
        >
          <LazyThreeAvatarRenderer
            modelUrl={matchedAiCharacter.modelUrl}
            kind="glb"
            size={size}
            emotion={emotion}
            pose={pose}
            accessory={effective3DAccessory}
            eyeOffset={eyeOffset}
            cameraOffsetY={
              cameraOffsetYOverride ?? matchedAiCharacter.cameraOffsetY
            }
            cameraZoom={cameraZoomOverride ?? matchedAiCharacter.cameraZoom}
            animate={animate}
            autoRigHumanoid={matchedAiCharacter.rigProfile}
            action={action}
            actionNonce={actionNonce}
            interactiveOrbit={interactiveOrbit}
            onRigReady={onRigReady}
            autoMotionCadence={autoMotionCadence}
            onAutonomousAction={onAutonomousAction}
            onError={() => {
              if (currentAvatarKey) {
                setFailedAvatarKey(currentAvatarKey);
              }
            }}
          />
        </Suspense>
      </div>
    );
  }

  if (matched3DAnimalBreed && !customAvatarFailed) {
    if (size <= 56) {
      return renderPortraitWith3DTilt(
        matched3DAnimalBreed.imageUrl,
        matched3DAnimalBreed.name,
        true
      );
    }

    return (
      <div
        style={{ width: size, height: size }}
        className={`relative select-none ${className}`}
        role="img"
        aria-label={`${matched3DAnimalBreed.name} (3D GLB)`}
      >
        <Suspense fallback={renderBuiltinSvg()}>
          <LazyThreeAvatarRenderer
            modelUrl={matched3DAnimalBreed.modelUrl}
            kind="glb"
            size={size}
            emotion={emotion}
            pose={pose}
            accessory={effective3DAccessory}
            eyeOffset={eyeOffset}
            cameraOffsetY={cameraOffsetYOverride ?? 0}
            cameraZoom={cameraZoomOverride ?? 1.06}
            animate={animate}
            action={action}
            actionNonce={actionNonce}
            interactiveOrbit={interactiveOrbit}
            onRigReady={onRigReady}
            autoMotionCadence={autoMotionCadence}
            onAutonomousAction={onAutonomousAction}
            onError={() => {
              if (currentAvatarKey) {
                setFailedAvatarKey(currentAvatarKey);
              }
            }}
          />
        </Suspense>
      </div>
    );
  }

  if (matchedCustomAvatar && !customAvatarFailed) {
    if (
      matchedCustomAvatar.kind === "vrm" ||
      matchedCustomAvatar.kind === "glb"
    ) {
      if (size <= 56) {
        const thumbUrl = getAvatarThumbnailUrl(
          matchedCustomAvatar.id,
          matchedCustomAvatar
        );
        if (thumbUrl) {
          return renderPortraitWith3DTilt(
            thumbUrl,
            matchedCustomAvatar.name,
            true
          );
        }
        const monogram = (matchedCustomAvatar.name || pet.name || "3D")
          .trim()
          .slice(0, 1)
          .toUpperCase();
        return (
          <div
            style={{ width: size, height: size }}
            className={`relative select-none rounded-full bg-gradient-to-br from-[#F7D7C7] via-[#D97757] to-[#A64F35] text-white flex items-center justify-center shadow-2xs ring-1 ring-[#D97757]/35 ${className}`}
            role="img"
            aria-label={`${matchedCustomAvatar.name} (3D)`}
            title={`${matchedCustomAvatar.name} (${matchedCustomAvatar.kind.toUpperCase()})`}
          >
            <span
              className="font-semibold leading-none"
              style={{ fontSize: Math.max(10, Math.round(size * 0.42)) }}
            >
              {monogram}
            </span>
            <span
              className="absolute -bottom-0.5 -right-0.5 px-1 rounded-full bg-[#241E1C] text-[#F7D7C7] font-code font-bold leading-tight ring-1 ring-white/80"
              style={{ fontSize: Math.max(7, Math.round(size * 0.24)) }}
            >
              3D
            </span>
          </div>
        );
      }

      return (
        <div
          style={{ width: size, height: size }}
          className={`relative select-none ${className}`}
          role="img"
          aria-label={`${matchedCustomAvatar.name} (${matchedCustomAvatar.kind.toUpperCase()})`}
        >
          <Suspense fallback={renderBuiltinSvg()}>
            <LazyThreeAvatarRenderer
              modelUrl={matchedCustomAvatar.model_url}
              kind={matchedCustomAvatar.kind}
              size={size}
              emotion={emotion}
              pose={pose}
              accessory={effective3DAccessory}
              eyeOffset={eyeOffset}
              cameraOffsetY={
                cameraOffsetYOverride ?? matchedCustomAvatar.camera_offset_y
              }
              cameraZoom={
                cameraZoomOverride ?? matchedCustomAvatar.camera_zoom
              }
              animate={animate}
              autoRigHumanoid={
                matchedCustomAvatar.kind === "glb"
                  ? matchedCustomAvatar.rig_profile ?? "auto"
                  : null
              }
              action={action}
              actionNonce={actionNonce}
              interactiveOrbit={interactiveOrbit}
              onRigReady={onRigReady}
              autoMotionCadence={autoMotionCadence}
              onAutonomousAction={onAutonomousAction}
              onError={() => {
                if (currentAvatarKey) {
                  setFailedAvatarKey(currentAvatarKey);
                }
              }}
            />
          </Suspense>
        </div>
      );
    }

    if (matchedCustomAvatar.kind === "sprite") {
      const spriteUrl =
        matchedCustomAvatar.emotion_urls?.[emotion] ||
        matchedCustomAvatar.model_url;
      if (spriteUrl) {
        return renderPortraitWith3DTilt(
          spriteUrl,
          matchedCustomAvatar.name,
          size <= 44
        );
      }
    }
  }

  return renderBuiltinSvg();
}
