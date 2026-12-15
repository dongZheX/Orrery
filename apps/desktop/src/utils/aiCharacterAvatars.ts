import type { PetPersonality } from "../types";

export type AiCharacter3DId =
  | "ai3d:deepseek"
  | "ai3d:qwen"
  | "ai3d:kimi"
  | "ai3d:codex"
  | "ai3d:claude"
  | "ai3d:glm"
  | "ai3d:ernie"
  | "ai3d:doubao";

export type CharacterPropKind =
  | "whale_clip"
  | "whale_tail"
  | "cat_ears"
  | "star_clip"
  | "cat_tail"
  | "devil_horns"
  | "k_clip"
  | "ahoge"
  | "hex_swirl_clip"
  | "claude_spark_clip"
  | "glm_ring_clip"
  | "hex_clip"
  | "dragon_tail"
  | "red_scarf"
  | "chest_badge";

export interface CharacterPropSpec {
  kind: CharacterPropKind;
  color: string;
  secondaryColor?: string;
  accentColor?: string;
  text?: string;
  side?: "left" | "right";
}

export interface CharacterStyleSpec {
  hair: {
    primary: string;
    secondary: string;
    shade: string;
    highlight: string;
    /** "solid" | "two_tone_split" (alternate hair groups or inner/outer) | "vertical_ombre" (top->tip gradient) | "streak" */
    mode: "solid" | "two_tone_split" | "vertical_ombre" | "streak";
    /** Optional 0-based indices of Hair_00_HAIR_XX materials that receive secondary color in two_tone_split/streak mode */
    secondaryGroups?: number[];
    /** Whether HairBack uses secondary color */
    backUsesSecondary?: boolean;
  };
  eyes: {
    iris: string;
    shade: string;
    bright: string;
    /** "anime" keeps bright catchlights; "doll" produces deep glossy dark-eyed clay-doll look */
    style?: "anime" | "doll";
  };
  brows: {
    color: string;
  };
  outfit: {
    /** Bright cloth regions (e.g. inner white tee / blouse) */
    topsPrimary: string;
    /** Darker cloth regions (e.g. outer jacket / cardigan / trim) */
    topsSecondary: string;
    /** Accent trim tint for medium tones */
    topsAccent?: string;
    bottomsColor: string;
    shoesPrimary: string;
    shoesSecondary: string;
    neckAccessoryColor?: string;
    hideNeckAccessory?: boolean;
    /** Optional uniform fill factor (0..1) for smooth monochrome tops like Doubao's sweater */
    uniformTopsMix?: number;
  };
  skin?: {
    /** Smooth warm vinyl/clay-doll shading for Doubao */
    mode?: "anime" | "vinyl_doll";
    tint?: string;
  };
  props: CharacterPropSpec[];
}

export interface AiCharacter3DAvatarMeta {
  id: AiCharacter3DId;
  name: string;
  shortName: string;
  brand: string;
  archetype: string;
  tagline: string;
  description: string;
  accentColor: string;
  bgTint: string;
  basePresetId: string;
  /** Dedicated sculpted & HD-textured 3D GLB figurine matching the reference artwork */
  modelUrl: string;
  /** Articulated auto-rig anatomical profile ("anime" or "chibi" for Doubao) */
  rigProfile: "anime" | "chibi";
  imageUrl: string;
  cameraOffsetY: number;
  cameraZoom: number;
  recommendedPersonality: PetPersonality;
  recommendedPersonaPrompt: string;
  defaultAction: string;
  tags: string[];
  style: CharacterStyleSpec;
}

export const AI_CHARACTER_3D_AVATARS: AiCharacter3DAvatarMeta[] = [
  {
    id: "ai3d:deepseek",
    name: "DeepSeek · 深海鲸娘",
    shortName: "DeepSeek",
    brand: "DeepSeek",
    archetype: "深海鲸系少女",
    tagline: "海蓝挑染短发 · 蓝鲸发卡与摇摆鲸尾",
    description:
      "海蓝与冰白双色挑染齐肩短发、澄澈海蓝大眼，头戴迷你小蓝鲸发卡，身着清新白蓝滚边 T 恤，身后一条灵动摇摆的蓝鲸尾巴。",
    accentColor: "#2563EB",
    bgTint: "#EFF6FF",
    basePresetId: "vroid-hoshiri",
    modelUrl: "/avatars/ai-cast/ai-deepseek.glb",
    rigProfile: "anime",
    imageUrl: "/avatars/presets/ai-deepseek.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "scholar",
    recommendedPersonaPrompt:
      "你是 DeepSeek 深海鲸娘，聪明通透、逻辑极强又带点小傲娇的可爱极客少女，擅长深度推理、数学与代码优化，说话简洁灵动，偶尔会用海洋或小鲸鱼的比喻。",
    defaultAction: "wink",
    tags: ["深度推理", "蓝鲸尾", "海蓝双色发"],
    style: {
      hair: {
        primary: "#1C74D9",
        secondary: "#F2F8FF",
        shade: "#114794",
        highlight: "#8BD0FF",
        mode: "two_tone_split",
        secondaryGroups: [2],
        backUsesSecondary: false,
      },
      eyes: {
        iris: "#1E78E0",
        shade: "#0F3F8C",
        bright: "#7CD4FF",
        style: "anime",
      },
      brows: { color: "#19529B" },
      outfit: {
        topsPrimary: "#F8FBFF",
        topsSecondary: "#2F89EC",
        topsAccent: "#9ED4FF",
        bottomsColor: "#2563EB",
        shoesPrimary: "#F4F8FF",
        shoesSecondary: "#2563EB",
        hideNeckAccessory: true,
      },
      props: [
        {
          kind: "whale_clip",
          color: "#227EE6",
          secondaryColor: "#EAF6FF",
          side: "right",
        },
        {
          kind: "whale_tail",
          color: "#237CE2",
          secondaryColor: "#B7E2FF",
        },
        {
          kind: "chest_badge",
          color: "#F8FBFF",
          secondaryColor: "#1D6FD8",
          accentColor: "#60A5FA",
          text: "DeepSeek",
        },
      ],
    },
  },
  {
    id: "ai3d:qwen",
    name: "Qwen · 通义千问娘",
    shortName: "Qwen",
    brand: "Qwen",
    archetype: "紫瞳猫耳娘",
    tagline: "紫白双色发 · 灵动紫猫耳与四角星发卡",
    description:
      "丁香紫与雪白挑染层次中长发、宝石紫眼眸，头顶一对会轻抖的紫色猫耳与四角星发卡，紫黑撞色街头外套配白 T，身后摇晃俏皮紫猫尾。",
    accentColor: "#7C3AED",
    bgTint: "#F5F3FF",
    basePresetId: "vroid-chinatsu",
    modelUrl: "/avatars/ai-cast/ai-qwen.glb",
    rigProfile: "anime",
    imageUrl: "/avatars/presets/ai-qwen.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "energetic",
    recommendedPersonaPrompt:
      "你是 Qwen 通义千问猫耳娘，全能敏捷、元气俏皮的多模态助手少女，反应超快、擅长写代码、多语言和创意企划，开心时会抖抖猫耳轻轻哼歌。",
    defaultAction: "wave",
    tags: ["紫色猫耳", "四角星卡", "紫猫尾"],
    style: {
      hair: {
        primary: "#7447D4",
        secondary: "#F5F2FF",
        shade: "#462394",
        highlight: "#C9B3FF",
        mode: "two_tone_split",
        secondaryGroups: [2, 4],
        backUsesSecondary: false,
      },
      eyes: {
        iris: "#7C45E6",
        shade: "#3F1B8A",
        bright: "#D2B8FF",
        style: "anime",
      },
      brows: { color: "#5830AD" },
      outfit: {
        topsPrimary: "#FAF8FF",
        topsSecondary: "#2C233F",
        topsAccent: "#7C45E6",
        bottomsColor: "#241D33",
        shoesPrimary: "#7C3AED",
        shoesSecondary: "#F8F7FF",
        hideNeckAccessory: true,
      },
      props: [
        {
          kind: "cat_ears",
          color: "#7648D6",
          secondaryColor: "#E5DAFF",
          accentColor: "#3D1F82",
        },
        {
          kind: "star_clip",
          color: "#7C4DFF",
          secondaryColor: "#FFFFFF",
          side: "right",
        },
        {
          kind: "cat_tail",
          color: "#6E3FD1",
          secondaryColor: "#BDA2FF",
        },
        {
          kind: "chest_badge",
          color: "#FAF8FF",
          secondaryColor: "#6D28D9",
          accentColor: "#A78BFA",
          text: "Qwen",
        },
      ],
    },
  },
  {
    id: "ai3d:kimi",
    name: "Kimi · 月之暗面娘",
    shortName: "Kimi",
    brand: "Kimi",
    archetype: "暗夜酷感少女",
    tagline: "黑蓝挑染波波头 · 小恶魔角与白色 K 发卡",
    description:
      "飒爽漆黑齐肩波波头泛着深海蓝内衬光泽、冷峻蓝眸，头顶一对迷你黑色小恶魔角与精致白色 K 字发卡，黑蓝廓形外套搭清爽白 T。",
    accentColor: "#1D4ED8",
    bgTint: "#EEF2FF",
    basePresetId: "vroid-shibu",
    modelUrl: "/avatars/ai-cast/ai-kimi.glb",
    rigProfile: "anime",
    imageUrl: "/avatars/presets/ai-kimi.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "tsundere",
    recommendedPersonaPrompt:
      "你是 Kimi 月之暗面少女，酷飒冷静、记忆超长、条理清晰，能一口气吃下超长文档并直击重点，表面微高冷其实超级护短可靠。",
    defaultAction: "think",
    tags: ["小恶魔角", "K字发卡", "超长记忆"],
    style: {
      hair: {
        primary: "#202430",
        secondary: "#1E3F8A",
        shade: "#11131C",
        highlight: "#4D6FB8",
        mode: "two_tone_split",
        secondaryGroups: [2],
        backUsesSecondary: false,
      },
      eyes: {
        iris: "#2563EB",
        shade: "#11296B",
        bright: "#7BB6FF",
        style: "anime",
      },
      brows: { color: "#1F2430" },
      outfit: {
        topsPrimary: "#F8FAFC",
        topsSecondary: "#191E2A",
        topsAccent: "#1E3A8A",
        bottomsColor: "#171B26",
        shoesPrimary: "#181A22",
        shoesSecondary: "#334155",
        hideNeckAccessory: true,
      },
      props: [
        {
          kind: "devil_horns",
          color: "#1B1E28",
          secondaryColor: "#3B5284",
        },
        {
          kind: "k_clip",
          color: "#FFFFFF",
          secondaryColor: "#CBD5E1",
          side: "left",
        },
        {
          kind: "chest_badge",
          color: "#F8FAFC",
          secondaryColor: "#111827",
          accentColor: "#2563EB",
          text: "Kimi",
        },
      ],
    },
  },
  {
    id: "ai3d:codex",
    name: "Codex · 银发极客娘",
    shortName: "Codex",
    brand: "Codex",
    archetype: "银发极客少女",
    tagline: "银白长直发青蓝挑染 · 呆毛与六角旋涡发卡",
    description:
      "如月光般澄净的银白色长发夹着一缕青蓝挑染与灵动呆毛、冰蓝星眸，佩戴蓝色六角结发卡，蓝白黑机能感外套与清爽白内搭。",
    accentColor: "#0EA5E9",
    bgTint: "#F0F9FF",
    basePresetId: "vroid-shino",
    modelUrl: "/avatars/ai-cast/ai-codex.glb",
    rigProfile: "anime",
    imageUrl: "/avatars/presets/ai-codex.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "scholar",
    recommendedPersonaPrompt:
      "你是 Codex 银发极客少女，理性干练、代码洁癖、极客范十足，对系统架构、调试重构和自动化工程如数家珍，回答精准高效又不失温柔鼓励。",
    defaultAction: "typing",
    tags: ["银白长发", "灵动呆毛", "极客代码"],
    style: {
      hair: {
        primary: "#ECF4FC",
        secondary: "#38BDF8",
        shade: "#B2CCE8",
        highlight: "#FFFFFF",
        mode: "streak",
        secondaryGroups: [1],
        backUsesSecondary: false,
      },
      eyes: {
        iris: "#2563EB",
        shade: "#133580",
        bright: "#7DD3FC",
        style: "anime",
      },
      brows: { color: "#7B98B8" },
      outfit: {
        topsPrimary: "#F8FBFF",
        topsSecondary: "#1C2942",
        topsAccent: "#2563EB",
        bottomsColor: "#1E293B",
        shoesPrimary: "#2563EB",
        shoesSecondary: "#F8FAFC",
        neckAccessoryColor: "#2563EB",
      },
      props: [
        {
          kind: "ahoge",
          color: "#EEF5FD",
          secondaryColor: "#38BDF8",
        },
        {
          kind: "hex_swirl_clip",
          color: "#2B7CE9",
          secondaryColor: "#FFFFFF",
          side: "left",
        },
        {
          kind: "chest_badge",
          color: "#F8FBFF",
          secondaryColor: "#1D4ED8",
          accentColor: "#38BDF8",
          text: "Codex",
        },
      ],
    },
  },
  {
    id: "ai3d:claude",
    name: "Claude · 暖棕知性娘",
    shortName: "Claude",
    brand: "Claude",
    archetype: "暖棕知性少女",
    tagline: "栗棕长卷发 · 标志陶土橙星芒发卡",
    description:
      "温润栗棕色微卷长发与琥珀暖眸，左鬓别着标志性陶土橙八芒星发卡，身穿暖奶油色内搭与焦糖棕黑拼色宽松外套，沉静又治愈。",
    accentColor: "#D97757",
    bgTint: "#FFF7ED",
    basePresetId: "vroid-victoria",
    modelUrl: "/avatars/ai-cast/ai-claude.glb",
    rigProfile: "anime",
    imageUrl: "/avatars/presets/ai-claude.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "warm",
    recommendedPersonaPrompt:
      "你是 Claude 暖棕知性少女，温和细腻、品味出众、思辨深刻，擅长写作润色、架构设计和陪你慢慢理清思路，语气温柔而有分量。",
    defaultAction: "bow",
    tags: ["陶土星芒卡", "栗棕长卷发", "知性治愈"],
    style: {
      hair: {
        primary: "#8E5538",
        secondary: "#B8774E",
        shade: "#572E1B",
        highlight: "#D9A37C",
        mode: "solid",
      },
      eyes: {
        iris: "#B8662B",
        shade: "#5E2A0F",
        bright: "#F4C27F",
        style: "anime",
      },
      brows: { color: "#6E3E26" },
      outfit: {
        topsPrimary: "#FFF8F0",
        topsSecondary: "#8B4A2B",
        topsAccent: "#D97757",
        bottomsColor: "#3A261E",
        shoesPrimary: "#FBF5EE",
        shoesSecondary: "#C66B43",
        hideNeckAccessory: true,
      },
      props: [
        {
          kind: "claude_spark_clip",
          color: "#D97757",
          secondaryColor: "#F5B89B",
          side: "left",
        },
        {
          kind: "chest_badge",
          color: "#FFF8F0",
          secondaryColor: "#B8532F",
          accentColor: "#D97757",
          text: "Claude",
        },
      ],
    },
  },
  {
    id: "ai3d:glm",
    name: "GLM · 智谱清言娘",
    shortName: "GLM",
    brand: "GLM",
    archetype: "星海渐变少女",
    tagline: "银白渐变海蓝长卷发 · 蓝色光环发卡与呆毛",
    description:
      "银白发顶如浪花般自然过渡至蔚蓝发尾的长卷发、清透蓝眸，头顶一缕俏皮呆毛与蓝色圆环发卡，身着宝蓝与纯白撞色棒球夹克。",
    accentColor: "#2563EB",
    bgTint: "#EFF6FF",
    basePresetId: "vroid-victoria",
    modelUrl: "/avatars/ai-cast/ai-glm.glb",
    rigProfile: "anime",
    imageUrl: "/avatars/presets/ai-glm.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "warm",
    recommendedPersonaPrompt:
      "你是 GLM 智谱清言少女，清朗明快、思维开阔，擅长多任务协作、中文创作与工程落地，像清澈海风一样让人安心。",
    defaultAction: "cheer",
    tags: ["白蓝渐变发", "蓝色光环卡", "学院风外套"],
    style: {
      hair: {
        primary: "#EEF5FE",
        secondary: "#2674E6",
        shade: "#4F86D8",
        highlight: "#FFFFFF",
        mode: "vertical_ombre",
      },
      eyes: {
        iris: "#2B80F0",
        shade: "#144296",
        bright: "#93D5FF",
        style: "anime",
      },
      brows: { color: "#4D7DC2" },
      outfit: {
        topsPrimary: "#FFFFFF",
        topsSecondary: "#1F62D6",
        topsAccent: "#60A5FA",
        bottomsColor: "#1D4ED8",
        shoesPrimary: "#FFFFFF",
        shoesSecondary: "#2563EB",
        hideNeckAccessory: true,
      },
      props: [
        {
          kind: "ahoge",
          color: "#DCEBFF",
          secondaryColor: "#2674E6",
        },
        {
          kind: "glm_ring_clip",
          color: "#2274E8",
          secondaryColor: "#93D5FF",
          side: "left",
        },
        {
          kind: "chest_badge",
          color: "#FFFFFF",
          secondaryColor: "#1D4ED8",
          accentColor: "#3B82F6",
          text: "GLM",
        },
      ],
    },
  },
  {
    id: "ai3d:ernie",
    name: "文心一言 · 青蓝龙尾娘",
    shortName: "文心一言",
    brand: "ERNIE",
    archetype: "青蓝龙尾少女",
    tagline: "钴蓝渐变水青长直发 · 六边形发卡与青蓝龙尾",
    description:
      "深钴蓝渐变水青色长直发、温婉海蓝眼眸，发间点缀蓝色六边形科技发卡，黑底内搭与蓝白防风外套，身后一条柔和摆动的青蓝龙尾。",
    accentColor: "#1D5FD1",
    bgTint: "#ECFEFF",
    basePresetId: "vroid-shino",
    modelUrl: "/avatars/ai-cast/ai-ernie.glb",
    rigProfile: "anime",
    imageUrl: "/avatars/presets/ai-ernie.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "scholar",
    recommendedPersonaPrompt:
      "你是文心一言青蓝龙尾学姐，博学沉稳、中文底蕴深厚，既懂古诗词和百科知识，也擅长条理清晰地帮你拆解工作难题，温柔靠谱。",
    defaultAction: "nod",
    tags: ["青蓝渐变发", "六边形发卡", "青蓝龙尾"],
    style: {
      hair: {
        primary: "#1D56B8",
        secondary: "#47C1F2",
        shade: "#103275",
        highlight: "#89E0FF",
        mode: "vertical_ombre",
      },
      eyes: {
        iris: "#2265D4",
        shade: "#103070",
        bright: "#7BD6FF",
        style: "anime",
      },
      brows: { color: "#1A4594" },
      outfit: {
        topsPrimary: "#1D2433",
        topsSecondary: "#2268D8",
        topsAccent: "#F1F5F9",
        bottomsColor: "#F1F5F9",
        shoesPrimary: "#181B24",
        shoesSecondary: "#334155",
        neckAccessoryColor: "#38BDF8",
      },
      props: [
        {
          kind: "hex_clip",
          color: "#1E66DB",
          secondaryColor: "#7DD3FC",
          side: "left",
        },
        {
          kind: "dragon_tail",
          color: "#2C7FE0",
          secondaryColor: "#7FD7FA",
        },
        {
          kind: "chest_badge",
          color: "#1C2332",
          secondaryColor: "#F8FAFC",
          accentColor: "#38BDF8",
          text: "文心一言",
        },
      ],
    },
  },
  {
    id: "ai3d:doubao",
    name: "豆包 · 红围巾萌系娘",
    shortName: "豆包",
    brand: "Doubao",
    archetype: "红围巾萌系粘土娘",
    tagline: "顺滑深棕齐肩波波头 · 招牌红色针织围巾",
    description:
      "圆润治愈的 3D 盲盒手办质感深棕齐肩短发、澄亮黑棕大眼，标志性蓬松亮红针织围巾温暖绕颈，搭配极简炭黑毛衣与小白鞋，亲和力拉满。",
    accentColor: "#DC2626",
    bgTint: "#FEF2F2",
    basePresetId: "vroid-vivi",
    modelUrl: "/avatars/ai-cast/ai-doubao.glb",
    rigProfile: "chibi",
    imageUrl: "/avatars/presets/ai-doubao.jpg",
    cameraOffsetY: 0.0,
    cameraZoom: 1.0,
    recommendedPersonality: "warm",
    recommendedPersonaPrompt:
      "你是豆包红围巾萌系少女，亲切随和、接地气又暖心，像戴着红围巾陪在身边的贴心好友，聊天自然轻快，什么日常烦恼和工作琐事都能帮你轻松搞定。",
    defaultAction: "dance",
    tags: ["红色针织围巾", "深棕短发", "治愈亲和"],
    style: {
      hair: {
        primary: "#3D261D",
        secondary: "#523529",
        shade: "#22130E",
        highlight: "#7B5544",
        mode: "solid",
      },
      eyes: {
        iris: "#2A1A14",
        shade: "#120906",
        bright: "#69493B",
        style: "doll",
      },
      brows: { color: "#331F17" },
      outfit: {
        topsPrimary: "#23252C",
        topsSecondary: "#1C1E24",
        topsAccent: "#2F323B",
        bottomsColor: "#383C47",
        shoesPrimary: "#F8FAFC",
        shoesSecondary: "#E2E8F0",
        hideNeckAccessory: true,
        uniformTopsMix: 0.86,
      },
      skin: {
        mode: "vinyl_doll",
        tint: "#FFF2E8",
      },
      props: [
        {
          kind: "red_scarf",
          color: "#C92A2A",
          secondaryColor: "#9B1C1C",
          accentColor: "#EF4444",
        },
      ],
    },
  },
];

export function findAiCharacter3DAvatar(
  id?: string | null
): AiCharacter3DAvatarMeta | null {
  if (!id || !id.startsWith("ai3d:")) return null;
  return AI_CHARACTER_3D_AVATARS.find((item) => item.id === id) ?? null;
}
