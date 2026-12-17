import { useCallback, useEffect, useMemo, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Check,
  Download,
  FolderOpen,
  Heart,
  Loader2,
  MessageCircleHeart,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type {
  CustomAvatarDescriptor,
  PetAccessory,
  PetEmotion,
  PetSpecies,
  PetState,
  Preset3DAvatar,
} from "../types";
import {
  AI_CHARACTER_3D_AVATARS,
  findAiCharacter3DAvatar,
  type AiCharacter3DAvatarMeta,
} from "../utils/aiCharacterAvatars";
import {
  MOTION_PACKS,
  THREE_AVATAR_ACTIONS,
  type MotionPackId,
  type ThreeAvatarAction,
} from "../utils/avatarMotionEngine";
import type { RigAdapterSummary } from "../utils/avatarRigAdapter";
import {
  getAvatarThumbnailUrl,
  inferSpeciesForCustomAvatar,
  PET_3D_ANIMAL_BREEDS,
  PET_ACCESSORIES,
  PET_SPECIES,
  PetAvatar,
  refreshCustomAvatars,
  useCustomAvatars,
  type Pet3DAnimalBreedMeta,
  type PetSpeciesMeta,
} from "./PetAvatar";

type LibraryCategory =
  | "all"
  | "ai_cast"
  | "vroid"
  | "animals"
  | "custom"
  | "builtin";

interface UnifiedAvatarItem {
  key: string;
  category: Exclude<LibraryCategory, "all">;
  avatarId: string | null;
  species: PetSpecies;
  name: string;
  shortName: string;
  subtitle: string;
  description: string;
  accentColor: string;
  bgTint: string;
  thumbnailUrl: string | null;
  badgeText: string;
  tags: string[];
  installed: boolean;
  deletable: boolean;
  fileSizeBytes?: number;
  defaultAction?: ThreeAvatarAction;
  aiMeta?: AiCharacter3DAvatarMeta;
  presetMeta?: Preset3DAvatar;
  breedMeta?: Pet3DAnimalBreedMeta;
  customMeta?: CustomAvatarDescriptor;
  builtinMeta?: PetSpeciesMeta;
}

export interface AvatarLibraryViewProps {
  pet: PetState;
  onPetChange: (next: PetState) => void;
  onOpenPersonalAgent?: () => void;
  onNotice?: (msg: string, isError?: boolean) => void;
}

const PREVIEW_EMOTIONS: { id: PetEmotion; label: string; glyph: string }[] = [
  { id: "happy", label: "开心", glyph: "😊" },
  { id: "affectionate", label: "亲昵", glyph: "🥰" },
  { id: "ecstatic", label: "雀跃", glyph: "✨" },
  { id: "shy", label: "害羞", glyph: "😳" },
  { id: "focused", label: "专注", glyph: "🧠" },
  { id: "pouty", label: "傲娇", glyph: "😤" },
  { id: "sleepy", label: "犯困", glyph: "😴" },
];

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function AvatarLibraryView({
  pet,
  onPetChange,
  onOpenPersonalAgent,
  onNotice,
}: AvatarLibraryViewProps) {
  const customAvatars = useCustomAvatars();
  const [presets, setPresets] = useState<Preset3DAvatar[]>([]);
  const [category, setCategory] = useState<LibraryCategory>("all");
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string>(() => {
    if (pet.custom_avatar_id) return pet.custom_avatar_id;
    return `builtin:${pet.species ?? "anime_girl"}`;
  });

  // Live 3D Stage Controls
  const [previewAction, setPreviewAction] = useState<ThreeAvatarAction | null>(
    "wave"
  );
  const [previewActionNonce, setPreviewActionNonce] = useState(0);
  const [activeMotionPack, setActiveMotionPack] = useState<
    MotionPackId | "all"
  >("all");
  const [rigSummary, setRigSummary] = useState<RigAdapterSummary | null>(null);
  const [previewEmotion, setPreviewEmotion] = useState<PetEmotion>("happy");
  const [previewAccessory, setPreviewAccessory] = useState<
    Exclude<PetAccessory, "auto">
  >(pet.accessory === "auto" ? "none" : pet.accessory ?? "none");
  const [stageZoom, setStageZoom] = useState(1.0);
  const [stageOffsetY, setStageOffsetY] = useState(0);
  const [showStageSliders, setShowStageSliders] = useState(false);

  // Operations state
  const [busyEquipKey, setBusyEquipKey] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [applyingPersona, setApplyingPersona] = useState(false);

  const loadCatalog = useCallback(async () => {
    if (!isTauriRuntime()) return;
    await refreshCustomAvatars().catch(() => {});
    try {
      const list = await api.listPreset3dAvatars();
      setPresets(Array.isArray(list) ? list : []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const presetIdSet = useMemo(
    () => new Set(presets.map((p) => p.id)),
    [presets]
  );

  // Build unified searchable avatar catalog across all 5 categories
  const allItems = useMemo<UnifiedAvatarItem[]>(() => {
    const items: UnifiedAvatarItem[] = [];

    // 1. 8 AI Model Girls 3D Cast (featured first!)
    for (const c of AI_CHARACTER_3D_AVATARS) {
      items.push({
        key: c.id,
        category: "ai_cast",
        avatarId: c.id,
        species: "anime_girl",
        name: c.name,
        shortName: c.shortName,
        subtitle: c.archetype,
        description: c.description,
        accentColor: c.accentColor,
        bgTint: c.bgTint,
        thumbnailUrl: c.imageUrl,
        badgeText: "AI 大模型娘",
        tags: [c.brand, c.archetype, ...c.tags],
        installed: true,
        deletable: false,
        defaultAction: (c.defaultAction as ThreeAvatarAction) || "wave",
        aiMeta: c,
      });
    }

    // 2. Bundled / Preset VRoid 3D Models
    for (const p of presets) {
      const customMatch = customAvatars.find((a) => a.id === p.id);
      const isInstalled = p.installed || Boolean(customMatch);
      items.push({
        key: p.id,
        category: "vroid",
        avatarId: p.id,
        species: p.gender === "male" ? "anime_prince" : "anime_girl",
        name: p.name,
        shortName: p.name.split("·")[0]?.trim() || p.name,
        subtitle: p.archetype,
        description: p.description,
        accentColor: p.accent_color || "#D97757",
        bgTint: "#FBF7F2",
        thumbnailUrl: getAvatarThumbnailUrl(p.id, customMatch),
        badgeText: p.gender === "male" ? "VRoid 男生" : "VRoid 女生",
        tags: [p.archetype, p.gender === "male" ? "男生" : "女生", "VRM 3D"],
        installed: isInstalled,
        deletable: false,
        fileSizeBytes: customMatch?.file_size_bytes,
        defaultAction: "wave",
        presetMeta: p,
        customMeta: customMatch,
      });
    }

    // 3. 3D Animal Pets (GLB Dogs & Cats)
    for (const b of PET_3D_ANIMAL_BREEDS) {
      items.push({
        key: b.id,
        category: "animals",
        avatarId: b.id,
        species: b.species,
        name: b.name,
        shortName: b.name,
        subtitle: b.tag,
        description: b.description,
        accentColor: b.accentColor,
        bgTint: "#FFFBF5",
        thumbnailUrl: b.imageUrl,
        badgeText: b.tag,
        tags: [b.tag, b.species === "puppy" ? "狗狗" : "猫咪", "3D GLB"],
        installed: true,
        deletable: false,
        defaultAction: "cheer",
        breedMeta: b,
      });
    }

    // 4. User-Imported Custom Avatars (VRM / GLB / 2D Sprite Packs)
    for (const av of customAvatars) {
      if (presetIdSet.has(av.id)) continue;
      const inferred = inferSpeciesForCustomAvatar(av) ?? "anime_girl";
      items.push({
        key: av.id,
        category: "custom",
        avatarId: av.id,
        species: inferred,
        name: av.name,
        shortName: av.name,
        subtitle:
          av.kind === "vrm"
            ? "自定义 VRM 3D 模型"
            : av.kind === "glb"
            ? "自定义 GLB 3D 模型"
            : "自定义 2D 精灵立绘",
        description: av.author
          ? `作者：${av.author}${av.license ? ` · ${av.license}` : ""}`
          : `本地导入的 ${av.kind.toUpperCase()} 形象包，支持桌面悬浮伴侣与对话舞台实时联动。`,
        accentColor: "#D97757",
        bgTint: "#FBF5EF",
        thumbnailUrl: getAvatarThumbnailUrl(av.id, av),
        badgeText: av.kind.toUpperCase(),
        tags: ["自定义导入", av.kind.toUpperCase()],
        installed: true,
        deletable: true,
        fileSizeBytes: av.file_size_bytes,
        defaultAction: "wave",
        customMeta: av,
      });
    }

    // 5. Classic Builtin 2D Companion Forms
    for (const sp of PET_SPECIES) {
      items.push({
        key: `builtin:${sp.id}`,
        category: "builtin",
        avatarId: null,
        species: sp.id,
        name: sp.label,
        shortName: sp.label,
        subtitle: sp.tag,
        description: sp.description,
        accentColor: "#D97757",
        bgTint: "#FFF8F2",
        thumbnailUrl: null,
        badgeText: "经典内置",
        tags: [sp.tag, "矢量轻盈"],
        installed: true,
        deletable: false,
        builtinMeta: sp,
      });
    }

    return items;
  }, [customAvatars, presetIdSet, presets]);

  const counts = useMemo(() => {
    const map: Record<LibraryCategory, number> = {
      all: allItems.length,
      ai_cast: 0,
      vroid: 0,
      animals: 0,
      custom: 0,
      builtin: 0,
    };
    for (const item of allItems) {
      map[item.category] += 1;
    }
    return map;
  }, [allItems]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allItems.filter((item) => {
      if (category !== "all" && item.category !== category) return false;
      if (!q) return true;
      const hay = `${item.name} ${item.subtitle} ${item.description} ${item.tags.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allItems, category, query]);

  const selectedItem = useMemo<UnifiedAvatarItem>(() => {
    const found = allItems.find((i) => i.key === selectedKey);
    if (found) return found;
    return allItems[0];
  }, [allItems, selectedKey]);

  const isItemActive = useCallback(
    (item: UnifiedAvatarItem) => {
      if (item.avatarId) {
        return pet.custom_avatar_id === item.avatarId;
      }
      return !pet.custom_avatar_id && (pet.species ?? "anime_girl") === item.species;
    },
    [pet.custom_avatar_id, pet.species]
  );

  const triggerPreviewAction = useCallback((act: ThreeAvatarAction) => {
    setPreviewAction(act);
    setPreviewActionNonce((n) => n + 1);
  }, []);

  const handleSelectCard = useCallback(
    (item: UnifiedAvatarItem) => {
      setSelectedKey(item.key);
      setStageZoom(1.0);
      setStageOffsetY(0);
      if (item.defaultAction) {
        triggerPreviewAction(item.defaultAction);
      }
    },
    [triggerPreviewAction]
  );

  const handleEquip = useCallback(
    async (item: UnifiedAvatarItem) => {
      if (busyEquipKey) return;
      setBusyEquipKey(item.key);
      try {
        // Install preset VRM first if not yet downloaded
        if (item.presetMeta && !item.installed && isTauriRuntime()) {
          setInstallingId(item.presetMeta.id);
          try {
            await api.installPreset3dAvatar(item.presetMeta.id);
            await loadCatalog();
          } finally {
            setInstallingId(null);
          }
        }

        const customAvatarId = item.avatarId ?? "";
        if (isTauriRuntime()) {
          const updated = await api.interactPet({
            action: "customize",
            species: item.species,
            customAvatarId,
            accessory: previewAccessory,
          });
          onPetChange(updated);
        } else {
          onPetChange({
            ...pet,
            species: item.species,
            custom_avatar_id: item.avatarId,
            accessory: previewAccessory,
          });
        }
        triggerPreviewAction(item.defaultAction ?? "cheer");
        onNotice?.(`已切换桌面伴侣形象：${item.shortName} ✨`);
      } catch (err) {
        onNotice?.(`切换形象失败：${String(err)}`, true);
      } finally {
        setBusyEquipKey(null);
      }
    },
    [
      busyEquipKey,
      loadCatalog,
      onNotice,
      onPetChange,
      pet,
      previewAccessory,
      triggerPreviewAction,
    ]
  );

  const handleApplyAiPersona = useCallback(
    async (aiMeta: AiCharacter3DAvatarMeta) => {
      if (applyingPersona) return;
      setApplyingPersona(true);
      try {
        if (isTauriRuntime()) {
          const updated = await api.interactPet({
            action: "customize",
            name: aiMeta.shortName,
            species: "anime_girl",
            customAvatarId: aiMeta.id,
            personality: "custom",
            customPersonaPrompt: aiMeta.recommendedPersonaPrompt,
          });
          onPetChange(updated);
        } else {
          onPetChange({
            ...pet,
            name: aiMeta.shortName,
            species: "anime_girl",
            custom_avatar_id: aiMeta.id,
            personality: "custom",
            custom_persona_prompt: aiMeta.recommendedPersonaPrompt,
          });
        }
        triggerPreviewAction("cheer");
        onNotice?.(`已启用 ${aiMeta.shortName} 形象与专属角色人设 ✨`);
      } catch (err) {
        onNotice?.(`套用人设失败：${String(err)}`, true);
      } finally {
        setApplyingPersona(false);
      }
    },
    [applyingPersona, onNotice, onPetChange, pet, triggerPreviewAction]
  );

  const handleImportAvatar = useCallback(async () => {
    if (importing || !isTauriRuntime()) return;
    setImporting(true);
    try {
      const picked = await openFileDialog({
        multiple: false,
        title: "导入本地 3D (.vrm / .glb) 或 2D 伴侣形象",
        filters: [
          {
            name: "3D / 2D 形象文件",
            extensions: ["vrm", "glb", "png", "webp", "gif", "jpg", "jpeg"],
          },
        ],
      });
      const filePath = Array.isArray(picked) ? picked[0] : picked;
      if (!filePath || typeof filePath !== "string") return;

      const imported = await api.importCustomAvatar(filePath);
      await loadCatalog();
      setCategory("custom");
      setSelectedKey(imported.id);
      onNotice?.(`已成功导入形象「${imported.name}」✨`);
    } catch (err) {
      onNotice?.(`导入形象失败：${String(err)}`, true);
    } finally {
      setImporting(false);
    }
  }, [importing, loadCatalog, onNotice]);

  const handleDeleteCustom = useCallback(
    async (item: UnifiedAvatarItem) => {
      if (!item.customMeta || !item.deletable || deletingId) return;
      setDeletingId(item.customMeta.id);
      try {
        await api.deleteCustomAvatar(item.customMeta.id);
        await loadCatalog();
        if (selectedKey === item.key) {
          setSelectedKey(AI_CHARACTER_3D_AVATARS[0].id);
        }
        onNotice?.(`已移除自定义形象「${item.name}」`);
      } catch (err) {
        onNotice?.(`删除失败：${String(err)}`, true);
      } finally {
        setDeletingId(null);
      }
    },
    [deletingId, loadCatalog, onNotice, selectedKey]
  );

  const handleRandomShowcase = useCallback(() => {
    const picked =
      THREE_AVATAR_ACTIONS[
        Math.floor(Math.random() * THREE_AVATAR_ACTIONS.length)
      ];
    triggerPreviewAction(picked.id);
  }, [triggerPreviewAction]);

  // Construct preview PetState for the sticky right 3D Stage
  const previewPet = useMemo<PetState>(
    () => ({
      ...pet,
      species: selectedItem.species,
      custom_avatar_id: selectedItem.avatarId,
      emotion: previewEmotion,
      accessory: previewAccessory,
    }),
    [pet, previewAccessory, previewEmotion, selectedItem]
  );

  const selectedIs3D =
    selectedItem.category === "ai_cast" ||
    selectedItem.category === "vroid" ||
    selectedItem.category === "animals" ||
    (selectedItem.category === "custom" &&
      (selectedItem.customMeta?.kind === "vrm" ||
        selectedItem.customMeta?.kind === "glb"));

  const currentEquippedAi = findAiCharacter3DAvatar(pet.custom_avatar_id);
  const currentEquippedName =
    currentEquippedAi?.shortName ||
    allItems.find((i) => isItemActive(i))?.shortName ||
    pet.name;

  const tabs: { id: LibraryCategory; label: string; count: number }[] = [
    { id: "all", label: "全部形象", count: counts.all },
    { id: "ai_cast", label: "大模型娘天团", count: counts.ai_cast },
    { id: "vroid", label: "二次元 VRoid", count: counts.vroid },
    { id: "animals", label: "3D 萌宠", count: counts.animals },
    { id: "custom", label: "我的导入", count: counts.custom },
    { id: "builtin", label: "经典 2D", count: counts.builtin },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-main)] overflow-hidden">
      {/* TOP HEADER BAR */}
      <div className="shrink-0 px-6 pt-5 pb-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]/95 backdrop-blur-xs">
        <div className="max-w-[1360px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="font-editorial text-[24px] font-normal tracking-[-0.02em] text-[var(--text-primary)]">
                形象库
              </h1>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#D97757]/12 text-[#B95738] dark:text-[#F09A7B] border border-[#D97757]/25 text-[11px] font-medium">
                <Sparkles className="w-3 h-3" />
                <span>当前使用：{currentEquippedName}</span>
              </span>
            </div>
            <p className="text-[12.5px] text-[var(--text-muted)] mt-0.5">
              管理你的 3D 桌面伴侣形象库 · 通用动作模组自动重定向至 VRM / 带骨 GLB / 自动 13 骨人偶 / 3D 萌宠（{THREE_AVATAR_ACTIONS.length} 种跨模型动作）
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索 DeepSeek、Qwen、猫耳…"
                className="w-52 pl-8 pr-3 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[12px] text-[var(--text-primary)] outline-none transition-colors"
              />
            </div>

            {isTauriRuntime() && (
              <>
                <button
                  type="button"
                  onClick={() => void handleImportAvatar()}
                  disabled={importing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--text-primary)] text-[var(--bg-main)] hover:opacity-90 text-[12px] font-medium transition-opacity cursor-pointer disabled:opacity-50"
                >
                  {importing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>导入本地 3D / 2D</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void api.openAvatarsFolder().catch(() => {});
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] transition-colors cursor-pointer"
                  title="在访达中打开本地形象包目录"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>目录</span>
                </button>
                <button
                  type="button"
                  onClick={() => void loadCatalog()}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] transition-colors cursor-pointer"
                  title="刷新本地形象库"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </div>

        {/* CATEGORY TABS */}
        <div className="max-w-[1360px] mx-auto flex items-center gap-1.5 mt-3 overflow-x-auto pb-0.5">
          {tabs.map((t) => {
            const active = category === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setCategory(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] transition-all cursor-pointer shrink-0 ${
                  active
                    ? "bg-[var(--text-primary)] text-[var(--bg-main)] font-medium shadow-2xs"
                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>{t.label}</span>
                <span
                  className={`text-[10.5px] px-1.5 py-0.2 rounded-full tabular-nums ${
                    active
                      ? "bg-white/20 text-current"
                      : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                  }`}
                >
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* MAIN SPLIT WORKSPACE: GALLERY LEFT + LIVE 3D STAGE & MOTION STUDIO RIGHT */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* LEFT GALLERY */}
        <div className="flex-1 min-w-0 overflow-y-auto px-6 py-5">
          <div className="max-w-[920px] mx-auto space-y-6">
            {/* Highlight Banner when browsing All or AI Cast */}
            {(category === "all" || category === "ai_cast") && !query.trim() && (
              <div className="rounded-2xl border border-[#D97757]/25 bg-gradient-to-r from-[#FFF6EF] via-[#F7F4FF] to-[#EFF6FF] dark:from-[#261E1B] dark:via-[#201D2A] dark:to-[#1A2330] p-4 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                    <Sparkles className="w-4 h-4 text-[#D97757] shrink-0" />
                    <span>AI 大模型娘 3D 天团 · 全员实装</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#D97757] text-white text-[10px] font-semibold">
                      NEW · 8 位
                    </span>
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                    DeepSeek 鲸尾娘、Qwen 紫猫耳娘、Kimi 小恶魔角、Codex 银发呆毛、Claude 陶土星芒、GLM 白蓝渐变、文心一言青蓝龙尾、豆包红围巾——全员支持 360° 拖拽预览、视线跟随、唇形同步与 14 种全身动作。
                  </p>
                </div>
                <div className="hidden sm:flex -space-x-2 shrink-0">
                  {AI_CHARACTER_3D_AVATARS.slice(0, 5).map((c) => (
                    <img
                      key={c.id}
                      src={c.imageUrl}
                      alt={c.shortName}
                      className="w-9 h-9 rounded-full object-cover ring-2 ring-[var(--bg-main)] shadow-xs"
                    />
                  ))}
                </div>
              </div>
            )}

            {filteredItems.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-elevated)]/50 py-16 px-6 text-center">
                <div className="text-[14px] font-medium text-[var(--text-primary)]">
                  {category === "custom"
                    ? "还没有导入自定义本地形象"
                    : "没有找到匹配的形象"}
                </div>
                <p className="text-[12px] text-[var(--text-muted)] mt-1.5">
                  {category === "custom"
                    ? "支持拖入或导入 .vrm / .glb 3D 模型或 PNG/GIF 2D 精灵立绘。"
                    : "试试换个关键词，或者切换到全部分类浏览。"}
                </p>
                {category === "custom" && isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() => void handleImportAvatar()}
                    className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--text-primary)] text-[var(--bg-main)] text-[12px] font-medium cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>导入第一个本地形象</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                {filteredItems.map((item) => {
                  const selected = selectedItem.key === item.key;
                  const active = isItemActive(item);
                  const isBusy =
                    busyEquipKey === item.key ||
                    installingId === item.presetMeta?.id;
                  return (
                    <div
                      key={item.key}
                      onClick={() => handleSelectCard(item)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleSelectCard(item);
                        }
                      }}
                      className={`group relative flex flex-col rounded-2xl border overflow-hidden transition-all cursor-pointer text-left ${
                        selected
                          ? "border-[#D97757] ring-2 ring-[#D97757]/25 bg-[var(--bg-elevated)] shadow-md"
                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 hover:border-[#D97757]/45 hover:shadow-sm"
                      }`}
                    >
                      {/* Thumbnail Stage */}
                      <div
                        className="relative aspect-square w-full overflow-hidden flex items-center justify-center"
                        style={{
                          background: `radial-gradient(circle at 50% 36%, ${item.accentColor}16, ${item.bgTint} 76%)`,
                        }}
                      >
                        {item.thumbnailUrl ? (
                          <img
                            src={item.thumbnailUrl}
                            alt={item.name}
                            loading="lazy"
                            draggable={false}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                          />
                        ) : (
                          <PetAvatar
                            pet={{ ...pet, custom_avatar_id: null }}
                            speciesOverride={item.species}
                            pose="happy"
                            size={112}
                            animate={false}
                          />
                        )}

                        {/* Top-left category pill */}
                        <span
                          className="absolute top-2 left-2 px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold backdrop-blur-md shadow-2xs border border-white/50 text-white"
                          style={{
                            backgroundColor: `${item.accentColor}dd`,
                          }}
                        >
                          {item.badgeText}
                        </span>

                        {/* Top-right active badge or delete button */}
                        {active ? (
                          <span className="absolute top-2 right-2 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-emerald-600 text-white text-[9.5px] font-semibold shadow-xs">
                            <Check className="w-2.5 h-2.5" />
                            <span>使用中</span>
                          </span>
                        ) : item.deletable ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteCustom(item);
                            }}
                            disabled={deletingId === item.customMeta?.id}
                            className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/50 hover:bg-rose-600 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                            title="删除本地形象"
                          >
                            {deletingId === item.customMeta?.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                          </button>
                        ) : null}

                        {/* Quick Hover Equip Button */}
                        <div className="absolute inset-x-2 bottom-2 flex items-center justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectCard(item);
                              void handleEquip(item);
                            }}
                            disabled={isBusy}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold shadow-md backdrop-blur-md cursor-pointer transition-transform active:scale-95 ${
                              active
                                ? "bg-emerald-600/95 text-white"
                                : "bg-[#1F1C1A]/88 hover:bg-[#D97757] text-white"
                            }`}
                          >
                            {isBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : !item.installed ? (
                              <Download className="w-3 h-3" />
                            ) : active ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Play className="w-2.5 h-2.5 fill-current" />
                            )}
                            <span>
                              {!item.installed
                                ? "下载并启用"
                                : active
                                ? "已启用"
                                : "立即启用"}
                            </span>
                          </button>
                        </div>
                      </div>

                      {/* Card Meta */}
                      <div className="p-2.5 flex-1 flex flex-col justify-between gap-1.5">
                        <div>
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: item.accentColor }}
                            />
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                              {item.shortName}
                            </span>
                          </div>
                          <div className="text-[10.5px] text-[var(--text-muted)] truncate mt-0.5">
                            {item.subtitle}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 flex-wrap">
                          {item.tags.slice(0, 2).map((tag) => (
                            <span
                              key={tag}
                              className="px-1.5 py-0.2 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[9.5px] truncate max-w-[92px]"
                            >
                              {tag}
                            </span>
                          ))}
                          {item.fileSizeBytes ? (
                            <span className="ml-auto text-[9.5px] text-[var(--text-muted)] font-code">
                              {formatBytes(item.fileSizeBytes)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT STICKY LIVE 3D STAGE & MOTION STUDIO */}
        <aside className="w-[360px] xl:w-[410px] shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 flex flex-col min-h-0">
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            {/* Live Interactive 3D Stage Card */}
            <div
              className="relative rounded-2xl border border-[var(--border-subtle)] overflow-hidden flex flex-col items-center pt-3 pb-2.5 px-3"
              style={{
                background: `radial-gradient(circle at 50% 34%, ${selectedItem.accentColor}22, var(--bg-main) 78%)`,
              }}
            >
              <div className="w-full flex items-center justify-between gap-2 mb-1">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: selectedItem.accentColor }}
                    />
                    <h2 className="text-[14.5px] font-semibold text-[var(--text-primary)] truncate">
                      {selectedItem.name}
                    </h2>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                    {selectedItem.subtitle}
                    {selectedIs3D ? " · 拖拽可 360° 旋转，双击回正" : ""}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {selectedIs3D && (
                    <button
                      type="button"
                      onClick={() => {
                        if (stageZoom >= 1.32) {
                          setStageZoom(1.0);
                          setStageOffsetY(0);
                        } else {
                          setStageZoom(1.52);
                          setStageOffsetY(0.42);
                        }
                      }}
                      className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 hover:border-[#D97757]/50 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[#D97757] transition-colors cursor-pointer"
                      title="在全身手办与高清半身近景之间快速切换"
                    >
                      {stageZoom >= 1.32 ? "全身" : "近景"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowStageSliders((v) => !v)}
                    className={`p-1.5 rounded-lg border text-[11px] transition-colors cursor-pointer shrink-0 ${
                      showStageSliders
                        ? "bg-[#D97757]/15 border-[#D97757]/40 text-[#D97757]"
                        : "bg-[var(--bg-elevated)]/85 border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                    title="调节镜头缩放与高度"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* 264px Live 3D WebGL Stage */}
              <div className="relative flex items-center justify-center my-0.5">
                {selectedItem.installed ? (
                  <PetAvatar
                    pet={previewPet}
                    pose="idle"
                    size={264}
                    emotionOverride={previewEmotion}
                    accessoryOverride={previewAccessory}
                    animate={true}
                    action={previewAction}
                    actionNonce={previewActionNonce}
                    interactiveOrbit={selectedIs3D}
                    onRigReady={setRigSummary}
                    cameraZoomOverride={selectedIs3D ? stageZoom : undefined}
                    cameraOffsetYOverride={
                      selectedIs3D ? stageOffsetY : undefined
                    }
                  />
                ) : selectedItem.thumbnailUrl ? (
                  <div className="w-[240px] h-[240px] rounded-2xl overflow-hidden border border-[var(--border-subtle)] relative">
                    <img
                      src={selectedItem.thumbnailUrl}
                      alt={selectedItem.name}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-black/55 backdrop-blur-xs text-white text-[11px] py-1.5 text-center">
                      点击下方按钮下载并开启 3D 预览
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Optional Camera Framing Sliders */}
              {showStageSliders && selectedIs3D && (
                <div className="w-full mt-2 pt-2 border-t border-[var(--border-subtle)]/70 space-y-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-muted)] w-10 shrink-0">
                      缩放
                    </span>
                    <input
                      type="range"
                      min={0.7}
                      max={1.85}
                      step={0.02}
                      value={stageZoom}
                      onChange={(e) => setStageZoom(Number(e.target.value))}
                      className="flex-1 accent-[#D97757]"
                    />
                    <span className="font-code text-[10px] w-9 text-right tabular-nums text-[var(--text-secondary)]">
                      {stageZoom.toFixed(2)}×
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-muted)] w-10 shrink-0">
                      视角
                    </span>
                    <input
                      type="range"
                      min={-0.45}
                      max={0.6}
                      step={0.02}
                      value={stageOffsetY}
                      onChange={(e) => setStageOffsetY(Number(e.target.value))}
                      className="flex-1 accent-[#D97757]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setStageZoom(1.0);
                        setStageOffsetY(0);
                      }}
                      className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                      title="重置镜头"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              )}

              <p className="w-full text-[11.5px] text-[var(--text-secondary)] leading-relaxed mt-2 pt-2 border-t border-[var(--border-subtle)]/60">
                {selectedItem.description}
              </p>
            </div>

            {/* PORTABLE MULTI-PACK 3D MOTION STUDIO (MIGRATES TO EVERY 3D AVATAR) */}
            {selectedIs3D && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)] min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span className="truncate">
                      通用动作模组（{THREE_AVATAR_ACTIONS.length} 种）
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRandomShowcase}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[#D97757]/50 text-[10.5px] text-[var(--text-secondary)] hover:text-[#D97757] transition-colors cursor-pointer shrink-0"
                  >
                    <Shuffle className="w-2.5 h-2.5" />
                    <span>随机动作</span>
                  </button>
                </div>

                {rigSummary && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#D97757]/8 border border-[#D97757]/20 text-[10.5px] text-[var(--text-secondary)]">
                    <span className="truncate">
                      当前驱动：
                      <strong className="text-[#B95738] dark:text-[#F4A689] font-medium">
                        {rigSummary.label}
                      </strong>
                    </span>
                    <span className="text-[9.5px] px-1.5 py-0.2 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shrink-0">
                      全形象通用
                    </span>
                  </div>
                )}

                {/* Portable Motion Pack Filter Tabs */}
                <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                  <button
                    type="button"
                    onClick={() => setActiveMotionPack("all")}
                    className={`px-2 py-0.5 rounded-full text-[10.5px] border transition-colors cursor-pointer shrink-0 ${
                      activeMotionPack === "all"
                        ? "bg-[var(--text-primary)] text-[var(--bg-main)] border-transparent font-medium"
                        : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    全部
                  </button>
                  {MOTION_PACKS.map((pack) => {
                    const active = activeMotionPack === pack.id;
                    return (
                      <button
                        key={pack.id}
                        type="button"
                        onClick={() => setActiveMotionPack(pack.id)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] border transition-colors cursor-pointer shrink-0 ${
                          active
                            ? "bg-[#D97757] text-white border-[#D97757] font-medium"
                            : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                        title={pack.description}
                      >
                        <span>{pack.emoji}</span>
                        <span>{pack.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {THREE_AVATAR_ACTIONS.filter(
                    (act) =>
                      activeMotionPack === "all" ||
                      act.pack === activeMotionPack
                  ).map((act) => {
                    const isLast = previewAction === act.id;
                    return (
                      <button
                        key={act.id}
                        type="button"
                        onClick={() => triggerPreviewAction(act.id)}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-left text-[11.5px] transition-all cursor-pointer active:scale-[0.98] ${
                          isLast
                            ? "border-[#D97757]/60 bg-[#D97757]/12 text-[#B95738] dark:text-[#F4A689] font-medium"
                            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] hover:border-[#D97757]/40 hover:text-[var(--text-primary)]"
                        }`}
                        title={act.description}
                      >
                        <span className="text-[13px] shrink-0">{act.emoji}</span>
                        <span className="truncate">{act.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* EXPRESSION & ACCESSORY TRY-ON */}
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 space-y-3">
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  实时表情试看
                </div>
                <div className="flex flex-wrap gap-1">
                  {PREVIEW_EMOTIONS.map((em) => {
                    const active = previewEmotion === em.id;
                    return (
                      <button
                        key={em.id}
                        type="button"
                        onClick={() => setPreviewEmotion(em.id)}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] border transition-colors cursor-pointer ${
                          active
                            ? "bg-[#D97757]/15 border-[#D97757]/50 text-[#B95738] dark:text-[#F09A7B] font-medium"
                            : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span>{em.glyph}</span>
                        <span>{em.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  3D 头饰试戴
                </div>
                <div className="flex flex-wrap gap-1">
                  {PET_ACCESSORIES.filter((a) => a.id !== "auto").map((acc) => {
                    const active = previewAccessory === acc.id;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() =>
                          setPreviewAccessory(
                            acc.id as Exclude<PetAccessory, "auto">
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] border transition-colors cursor-pointer ${
                          active
                            ? "bg-[#D97757]/15 border-[#D97757]/50 text-[#B95738] dark:text-[#F09A7B] font-medium"
                            : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span>{acc.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* STICKY FOOTER ACTIONS */}
          <div className="shrink-0 p-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-2">
            <button
              type="button"
              onClick={() => void handleEquip(selectedItem)}
              disabled={
                busyEquipKey !== null ||
                installingId === selectedItem.presetMeta?.id
              }
              className={`w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-[13px] font-semibold transition-all cursor-pointer disabled:opacity-60 ${
                isItemActive(selectedItem)
                  ? "bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
                  : "bg-[#D97757] hover:bg-[#C66547] text-white shadow-sm"
              }`}
            >
              {busyEquipKey === selectedItem.key ||
              installingId === selectedItem.presetMeta?.id ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isItemActive(selectedItem) ? (
                <Check className="w-4 h-4" />
              ) : (
                <Heart className="w-4 h-4 fill-current" />
              )}
              <span>
                {!selectedItem.installed
                  ? `下载并设为桌面伴侣`
                  : isItemActive(selectedItem)
                  ? `当前正在使用 · 同步最新配饰`
                  : `设为当前桌面伴侣`}
              </span>
            </button>

            <div className="flex items-center gap-2">
              {selectedItem.aiMeta && (
                <button
                  type="button"
                  onClick={() => void handleApplyAiPersona(selectedItem.aiMeta!)}
                  disabled={applyingPersona}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-[#D97757]/35 bg-[#D97757]/10 hover:bg-[#D97757]/18 text-[#B95738] dark:text-[#F09A7B] text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                  title="同时将伴侣名称和自定义人设切换为该角色推荐设定"
                >
                  {applyingPersona ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="w-3.5 h-3.5" />
                  )}
                  <span>套用 {selectedItem.shortName} 人设</span>
                </button>
              )}

              {onOpenPersonalAgent && (
                <button
                  type="button"
                  onClick={onOpenPersonalAgent}
                  className={`${
                    selectedItem.aiMeta ? "shrink-0" : "flex-1"
                  } inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[11.5px] font-medium transition-colors cursor-pointer`}
                >
                  <MessageCircleHeart className="w-3.5 h-3.5 text-[#D97757]" />
                  <span>去聊天</span>
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
