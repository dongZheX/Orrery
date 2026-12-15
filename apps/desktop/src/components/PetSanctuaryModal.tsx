import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Check,
  Code2,
  Cpu,
  Download,
  Edit3,
  FolderOpen,
  Globe,
  Heart,
  Loader2,
  Lock,
  MessageCircleHeart,
  Palette,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api, isTauriRuntime } from "../api";
import type {
  CustomAvatarDescriptor,
  PetAccessory,
  PetInteractionAction,
  PetPersonality,
  PetSkin,
  PetSpecies,
  PetState,
  Preset3DAvatar,
} from "../types";
import {
  computePetXpProgress,
  CUSTOM_PERSONA_PRESETS,
  getAvatarThumbnailUrl,
  inferSpeciesForCustomAvatar,
  PET_3D_ANIMAL_BREEDS,
  PET_ACCESSORIES,
  PET_EMOTIONS,
  PET_EVOLUTION_STAGES,
  PET_INTERACTIONS,
  PET_PERSONALITIES,
  PET_SKINS,
  PET_SPECIES,
  PetAvatar,
  petBondTier,
  petEvolutionStage,
  refreshCustomAvatars,
  resolveEffectiveAccessory,
  useCustomAvatars,
  type PetCareAction,
  type PetMoodPose,
} from "./PetAvatar";
import {
  mapPetInteractionToAction,
  nextClickReactionAction,
  type ThreeAvatarAction,
} from "../utils/avatarMotionEngine";
import { AI_CHARACTER_3D_AVATARS } from "../utils/aiCharacterAvatars";

interface PetSanctuaryModalProps {
  pet: PetState;
  livePose?: PetMoodPose;
  onPetChange: (next: PetState) => void;
  onOpenPersonalSession?: () => void | Promise<void>;
  onOpenAvatarLibrary?: () => void;
  onClose: () => void;
}

interface FloatingPop {
  id: number;
  text: string;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(Math.max(0, Math.round(n)));
}

function applyLocalFallbackAction(
  prev: PetState,
  opts: {
    action: PetInteractionAction;
    name?: string;
    species?: PetSpecies;
    personality?: PetPersonality;
    customPersonaPrompt?: string;
    customAvatarId?: string | null;
    skin?: PetSkin;
    accessory?: PetAccessory;
  }
): PetState {
  const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  const clampAff = (v: number) => Math.max(0, Math.min(1000, Math.round(v)));
  if (opts.action === "customize") {
    return {
      ...prev,
      name: opts.name !== undefined ? opts.name : prev.name,
      species: opts.species !== undefined ? opts.species : prev.species,
      personality:
        opts.personality !== undefined ? opts.personality : prev.personality,
      custom_persona_prompt:
        opts.customPersonaPrompt !== undefined
          ? opts.customPersonaPrompt
          : prev.custom_persona_prompt,
      custom_avatar_id:
        opts.customAvatarId !== undefined
          ? opts.customAvatarId && opts.customAvatarId.trim()
            ? opts.customAvatarId.trim()
            : null
          : prev.custom_avatar_id,
      skin: opts.skin !== undefined ? opts.skin : prev.skin,
      accessory:
        opts.accessory !== undefined ? opts.accessory : prev.accessory,
    };
  }
  const meta = PET_INTERACTIONS.find((i) => i.action === opts.action);
  switch (opts.action) {
    case "pet":
      return {
        ...prev,
        xp: prev.xp + 8,
        mood: clamp(prev.mood + 10),
        affection: clampAff((prev.affection ?? 0) + 10),
        emotion: "affectionate",
        total_pets: prev.total_pets + 1,
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "greet":
      return {
        ...prev,
        xp: prev.xp + 5,
        mood: clamp(prev.mood + 8),
        affection: clampAff((prev.affection ?? 0) + 6),
        emotion: "happy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "feed":
      return {
        ...prev,
        xp: prev.xp + 6,
        hunger: clamp(prev.hunger + 25),
        mood: clamp(prev.mood + 6),
        affection: clampAff((prev.affection ?? 0) + 6),
        emotion: "happy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "play":
      return {
        ...prev,
        xp: prev.xp + 12,
        mood: clamp(prev.mood + 16),
        energy: clamp(prev.energy - 10),
        hunger: clamp(prev.hunger - 6),
        affection: clampAff((prev.affection ?? 0) + 12),
        emotion: "ecstatic",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "praise":
      return {
        ...prev,
        xp: prev.xp + 10,
        mood: clamp(prev.mood + 14),
        affection: clampAff((prev.affection ?? 0) + 18),
        emotion: "shy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "poke":
      return {
        ...prev,
        xp: prev.xp + 4,
        mood: clamp(prev.mood + 3),
        affection: clampAff((prev.affection ?? 0) + 4),
        emotion: "pouty",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "gift":
      return {
        ...prev,
        xp: prev.xp + 18,
        mood: clamp(prev.mood + 20),
        affection: clampAff((prev.affection ?? 0) + 28),
        emotion: "ecstatic",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "nap":
      return {
        ...prev,
        xp: prev.xp + 4,
        energy: clamp(prev.energy + 30),
        mood: clamp(prev.mood + 6),
        emotion: "sleepy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
  }
}

export function PetSanctuaryModal({
  pet,
  livePose = "idle",
  onPetChange,
  onOpenPersonalSession,
  onOpenAvatarLibrary,
  onClose,
}: PetSanctuaryModalProps) {
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(pet.name);
  const [customPromptDraft, setCustomPromptDraft] = useState(
    pet.custom_persona_prompt ?? ""
  );
  const [customSavedToast, setCustomSavedToast] = useState(false);
  const [tempPose, setTempPose] = useState<PetMoodPose | null>(null);
  const [avatarAction, setAvatarAction] = useState<ThreeAvatarAction | null>(
    null
  );
  const [avatarActionNonce, setAvatarActionNonce] = useState(0);
  const trigger3DAction = useCallback((act: ThreeAvatarAction) => {
    setAvatarAction(act);
    setAvatarActionNonce((n) => n + 1);
  }, []);
  const [togglingFloat, setTogglingFloat] = useState(false);
  const [openingSession, setOpeningSession] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [speechLine, setSpeechLine] = useState<string>(
    pet.last_interaction_line || "点击我或下方互动按钮，和我打个招呼吧 ✨"
  );
  const [pops, setPops] = useState<FloatingPop[]>([]);
  const [eyeOffset, setEyeOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });

  const customAvatars = useCustomAvatars();
  const [presetAvatars, setPresetAvatars] = useState<Preset3DAvatar[]>([]);
  const [importingAvatar, setImportingAvatar] = useState(false);
  const [installingPresetId, setInstallingPresetId] = useState<string | null>(
    null
  );
  const [deletingAvatarId, setDeletingAvatarId] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const poseTimerRef = useRef<number | null>(null);
  const noteTimerRef = useRef<number | null>(null);
  const popIdRef = useRef(0);

  useEffect(() => {
    setNameDraft(pet.name);
  }, [pet.name]);

  useEffect(() => {
    setCustomPromptDraft(pet.custom_persona_prompt ?? "");
  }, [pet.custom_persona_prompt]);

  useEffect(() => {
    if (pet.last_interaction_line?.trim()) {
      setSpeechLine(pet.last_interaction_line.trim());
    }
  }, [pet.last_interaction_line]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingName) {
          setEditingName(false);
          setNameDraft(pet.name);
        } else {
          e.preventDefault();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingName, onClose, pet.name]);

  useEffect(() => {
    if (editingName) {
      window.setTimeout(() => {
        nameInputRef.current?.focus();
        nameInputRef.current?.select();
      }, 20);
    }
  }, [editingName]);

  useEffect(() => {
    return () => {
      if (poseTimerRef.current !== null) {
        window.clearTimeout(poseTimerRef.current);
      }
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current);
      }
    };
  }, []);

  const spawnPop = useCallback((text: string) => {
    const id = ++popIdRef.current;
    setPops((prev) => [...prev.slice(-4), { id, text }]);
    window.setTimeout(() => {
      setPops((prev) => prev.filter((p) => p.id !== id));
    }, 1350);
  }, []);

  const flashNote = useCallback((msg: string) => {
    setStatusNote(msg);
    if (noteTimerRef.current !== null) {
      window.clearTimeout(noteTimerRef.current);
    }
    noteTimerRef.current = window.setTimeout(() => {
      setStatusNote(null);
      noteTimerRef.current = null;
    }, 2800);
  }, []);

  const flashPose = useCallback((pose: PetMoodPose, durationMs = 2400) => {
    setTempPose(pose);
    if (poseTimerRef.current !== null) {
      window.clearTimeout(poseTimerRef.current);
    }
    poseTimerRef.current = window.setTimeout(() => {
      setTempPose(null);
      poseTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void refreshCustomAvatars().catch(() => {});
    api
      .listPreset3dAvatars()
      .then((list) => setPresetAvatars(list))
      .catch(() => {});
  }, [customAvatars.length]);

  const runAction = useCallback(
    async (
      opts: {
        action: PetInteractionAction;
        name?: string;
        species?: PetSpecies;
        personality?: PetPersonality;
        customPersonaPrompt?: string;
        customAvatarId?: string | null;
        skin?: PetSkin;
        accessory?: PetAccessory;
      },
      ui?: { pop?: string; pose?: PetMoodPose; note?: string; line?: string }
    ) => {
      if (ui?.pop) spawnPop(ui.pop);
      if (ui?.pose) flashPose(ui.pose);
      if (ui?.note) flashNote(ui.note);
      if (ui?.line) setSpeechLine(ui.line);
      setBusyAction(opts.action);
      try {
        if (isTauriRuntime()) {
          const updated = await api.interactPet(opts);
          onPetChange(updated);
          if (updated.last_interaction_line?.trim()) {
            setSpeechLine(updated.last_interaction_line.trim());
          }
        } else {
          const updated = applyLocalFallbackAction(pet, opts);
          onPetChange(updated);
          if (updated.last_interaction_line?.trim()) {
            setSpeechLine(updated.last_interaction_line.trim());
          }
        }
      } catch (err) {
        flashNote(`操作失败：${String(err)}`);
      } finally {
        setBusyAction(null);
      }
    },
    [flashNote, flashPose, onPetChange, pet, spawnPop]
  );

  const triggerCare = useCallback(
    (action: PetCareAction, override3DAction?: ThreeAvatarAction) => {
      const meta = PET_INTERACTIONS.find((i) => i.action === action);
      trigger3DAction(override3DAction ?? mapPetInteractionToAction(action));
      void runAction(
        { action },
        {
          pop: meta?.vfx ?? "+8 XP",
          pose: meta?.pose ?? "happy",
          note: meta ? `${meta.label} · ${meta.hint}` : undefined,
          line: meta?.fallbackLine,
        }
      );
    },
    [runAction, trigger3DAction]
  );

  const handleSaveName = useCallback(() => {
    const cleaned = nameDraft.trim();
    setEditingName(false);
    if (!cleaned || cleaned === pet.name) {
      setNameDraft(pet.name);
      return;
    }
    void runAction(
      { action: "customize", name: cleaned },
      { pop: "已改名 ✨", pose: "happy", note: `伴侣已更名为「${cleaned}」` }
    );
  }, [nameDraft, pet.name, runAction]);

  const handleSaveCustomPersona = useCallback(async () => {
    const cleaned = customPromptDraft.slice(0, 4000);
    await runAction(
      {
        action: "customize",
        personality: "custom",
        customPersonaPrompt: cleaned,
      },
      {
        pop: "人设已保存 ✨",
        pose: "happy",
        note: "自定义性格 System Prompt 已保存并同步至对话 ✨",
        line: "专属人设已生效，我会按你的设定陪你聊天 ♥",
      }
    );
    setCustomSavedToast(true);
    window.setTimeout(() => setCustomSavedToast(false), 2600);
  }, [customPromptDraft, runAction]);

  const handleImportCustomAvatar = useCallback(async () => {
    if (!isTauriRuntime() || importingAvatar) return;
    setImportingAvatar(true);
    try {
      const picked = await openDialog({
        multiple: false,
        title: "选择 3D VRM / Blender GLB 或立绘图片",
        filters: [
          {
            name: "Companion Avatars",
            extensions: [
              "vrm",
              "glb",
              "gltf",
              "png",
              "webp",
              "gif",
              "jpg",
              "jpeg",
              "svg",
            ],
          },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      const imported = await api.importCustomAvatar(picked);
      await refreshCustomAvatars();
      await runAction(
        { action: "customize", customAvatarId: imported.id },
        {
          pop: "新形象已启用 ✨",
          pose: "happy",
          note: `已导入并切换至「${imported.name}」`,
        }
      );
    } catch (err) {
      flashNote(`导入形象失败：${String(err)}`);
    } finally {
      setImportingAvatar(false);
    }
  }, [flashNote, importingAvatar, runAction]);

  const handleInstallPresetAvatar = useCallback(
    async (preset: Preset3DAvatar) => {
      if (!isTauriRuntime() || installingPresetId) return;
      setInstallingPresetId(preset.id);
      try {
        const installed = await api.installPreset3dAvatar(preset.id);
        await refreshCustomAvatars();
        const refreshed = await api.listPreset3dAvatars();
        setPresetAvatars(refreshed);
        const syncedSpecies: PetSpecies =
          preset.gender === "male" ? "anime_prince" : "anime_girl";
        await runAction(
          {
            action: "customize",
            species: syncedSpecies,
            customAvatarId: installed.id,
          },
          {
            pop: `${preset.archetype} ✨`,
            pose: "happy",
            note: `已安装并切换至「${preset.name}」`,
          }
        );
      } catch (err) {
        flashNote(`下载 3D 形象失败：${String(err)}`);
      } finally {
        setInstallingPresetId(null);
      }
    },
    [flashNote, installingPresetId, runAction]
  );

  const handleDeleteCustomAvatar = useCallback(
    async (av: Pick<CustomAvatarDescriptor, "id" | "name">) => {
      if (!isTauriRuntime() || deletingAvatarId) return;
      setDeletingAvatarId(av.id);
      try {
        await api.deleteCustomAvatar(av.id);
        await refreshCustomAvatars();
        const refreshed = await api.listPreset3dAvatars().catch(() => []);
        if (refreshed.length > 0) setPresetAvatars(refreshed);
        if (pet.custom_avatar_id === av.id) {
          await runAction(
            { action: "customize", customAvatarId: "" },
            { note: `已移除「${av.name}」，已切回内置基础形象` }
          );
        } else {
          flashNote(`已移除形象「${av.name}」`);
        }
      } catch (err) {
        flashNote(`移除形象失败：${String(err)}`);
      } finally {
        setDeletingAvatarId(null);
      }
    },
    [deletingAvatarId, flashNote, pet.custom_avatar_id, runAction]
  );

  const presetAvatarIdSet = useMemo(
    () => new Set(presetAvatars.map((p) => p.id)),
    [presetAvatars]
  );
  const userCustomAvatars = useMemo(
    () => customAvatars.filter((av) => !presetAvatarIdSet.has(av.id)),
    [customAvatars, presetAvatarIdSet]
  );

  const activeSpecies: PetSpecies = pet.species ?? "anime_girl";
  const speciesPresets = useMemo(() => {
    if (activeSpecies === "anime_girl") {
      return presetAvatars.filter((p) => p.gender === "female");
    }
    if (activeSpecies === "anime_prince") {
      return presetAvatars.filter((p) => p.gender === "male");
    }
    return [];
  }, [activeSpecies, presetAvatars]);

  const speciesAnimalBreeds = useMemo(() => {
    if (activeSpecies === "puppy" || activeSpecies === "kitten") {
      return PET_3D_ANIMAL_BREEDS.filter((b) => b.species === activeSpecies);
    }
    return [];
  }, [activeSpecies]);

  const handleOpenAvatarsFolder = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await api.openAvatarsFolder();
    } catch (err) {
      flashNote(`打开形象目录失败：${String(err)}`);
    }
  }, [flashNote]);

  const handleToggleFloating = useCallback(async () => {
    if (togglingFloat) return;
    const next = !pet.enabled;
    setTogglingFloat(true);
    try {
      if (isTauriRuntime()) {
        const updated = await api.togglePetWindow(next);
        onPetChange(updated);
        flashNote(next ? "桌面悬浮陪伴已开启 ✨" : "已收起桌面悬浮陪伴");
      } else {
        onPetChange({ ...pet, enabled: next });
        flashNote(
          next
            ? "预览模式：悬浮桌面窗口仅在 Tauri 桌面端弹出"
            : "已关闭桌面悬浮陪伴"
        );
      }
    } catch (err) {
      flashNote(`切换悬浮桌宠失败：${String(err)}`);
    } finally {
      setTogglingFloat(false);
    }
  }, [flashNote, onPetChange, pet, togglingFloat]);

  const handleEnterPersonalChat = useCallback(async () => {
    if (!onOpenPersonalSession || openingSession) return;
    setOpeningSession(true);
    try {
      await onOpenPersonalSession();
    } finally {
      setOpeningSession(false);
    }
  }, [onOpenPersonalSession, openingSession]);

  const handleStageMouseMove = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = (e.clientX - cx) / 70;
      const dy = (e.clientY - cy) / 70;
      setEyeOffset({
        x: Math.max(-3, Math.min(3, dx * 2.5)),
        y: Math.max(-2.2, Math.min(2.2, dy * 2.1)),
      });
    },
    []
  );

  const currentStage = petEvolutionStage(pet.level);
  const xpProg = computePetXpProgress(pet.xp, pet.level);
  const bond = petBondTier(pet.affection);
  const emotionMeta = PET_EMOTIONS[pet.emotion ?? "happy"] ?? PET_EMOTIONS.happy;
  const personalityMeta =
    PET_PERSONALITIES.find((p) => p.id === pet.personality) ??
    PET_PERSONALITIES[0];
  const effectivePose: PetMoodPose =
    tempPose ?? (pet.hunger < 35 && livePose === "idle" ? "hungry" : livePose);
  const resolvedAcc = resolveEffectiveAccessory(pet, effectivePose);
  const unlockedSet = new Set(pet.unlocked_accessories || []);

  const maxAffinity = Math.max(
    60,
    pet.coding_xp,
    pet.design_xp,
    pet.research_xp,
    pet.automation_xp
  );

  const affinities = [
    {
      key: "coding",
      label: "编码专长",
      xp: pet.coding_xp,
      icon: Code2,
      bar: "from-[#D97757] to-[#E89B7D]",
      text: "text-[#D97757]",
    },
    {
      key: "design",
      label: "设计造物",
      xp: pet.design_xp,
      icon: Palette,
      bar: "from-fuchsia-500 to-rose-400",
      text: "text-rose-500 dark:text-rose-400",
    },
    {
      key: "research",
      label: "调研洞察",
      xp: pet.research_xp,
      icon: Globe,
      bar: "from-sky-500 to-indigo-400",
      text: "text-sky-600 dark:text-sky-400",
    },
    {
      key: "automation",
      label: "桌面操控",
      xp: pet.automation_xp,
      icon: Cpu,
      bar: "from-emerald-500 to-teal-400",
      text: "text-emerald-600 dark:text-emerald-400",
    },
  ];

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[920px] max-h-[90vh] flex flex-col rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden text-[var(--text-primary)]"
      >
        {/* TOP HEADER */}
        <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0">
              <PetAvatar pet={pet} pose="idle" size={32} animate={false} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                {editingName ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={nameInputRef}
                      type="text"
                      maxLength={24}
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      onBlur={handleSaveName}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleSaveName();
                        if (e.key === "Escape") {
                          setEditingName(false);
                          setNameDraft(pet.name);
                        }
                      }}
                      className="px-2 py-0.5 rounded-lg bg-[var(--bg-main)] border border-[var(--accent)] text-sm font-semibold focus:outline-none w-44"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={handleSaveName}
                      className="p-1 rounded-md bg-[var(--accent)] text-white cursor-pointer"
                      title="保存名称"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingName(true)}
                    className="group flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] transition-colors cursor-pointer truncate"
                    title="点击修改伴侣名称"
                  >
                    <span className="truncate">{pet.name}</span>
                    <Edit3 className="w-3 h-3 text-[var(--text-muted)] group-hover:text-[var(--accent)] shrink-0" />
                  </button>
                )}

                <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px] font-semibold shrink-0">
                  Lv.{pet.level} · {currentStage.title}
                </span>

                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-medium shrink-0 ${emotionMeta.pillClass}`}
                >
                  <span>{emotionMeta.glyph}</span>
                  <span>{emotionMeta.label}</span>
                </span>

                <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[10.5px] font-medium shrink-0">
                  {personalityMeta.label}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                {currentStage.subtitle} · 专属持久记忆 Personal-Agent 与多形态桌宠伴侣
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Floating Desktop Pet Toggle */}
            <button
              type="button"
              role="switch"
              aria-checked={pet.enabled}
              disabled={togglingFloat}
              onClick={() => void handleToggleFloating()}
              className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-60"
            >
              <Sparkles
                className={`w-3.5 h-3.5 ${
                  pet.enabled ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                }`}
              />
              <span className="text-xs font-medium">桌面悬浮</span>
              <span
                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                  pet.enabled ? "bg-[var(--accent)]" : "bg-[var(--border-strong)]"
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                    pet.enabled ? "translate-x-3.5" : "translate-x-0.5"
                  }`}
                />
              </span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* BODY: Two-Column Sanctuary */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[332px_1fr] overflow-y-auto md:overflow-hidden">
          {/* LEFT COLUMN: Dedicated Personal-Agent CTA + Stage + Bond & Vitals + 8 Interactions */}
          <div className="flex flex-col gap-3.5 p-4 border-b md:border-b-0 md:border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50 md:overflow-y-auto">
            {/* Prominent Personal-Agent Persistent Session CTA */}
            {onOpenPersonalSession && (
              <button
                type="button"
                disabled={openingSession}
                onClick={() => void handleEnterPersonalChat()}
                className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-gradient-to-r from-[#D97757] to-[#C86445] hover:from-[#CC6B4B] hover:to-[#BA583A] text-white text-xs font-semibold shadow-sm transition-all cursor-pointer disabled:opacity-60"
              >
                <MessageCircleHeart className="w-4 h-4 shrink-0" />
                <span>进入私人伴侣对话（持久记忆 · 自动压缩）</span>
              </button>
            )}

            {/* Interactive 144px Habitat Stage + Live Speech Bubble */}
            <div
              ref={stageRef}
              onMouseMove={handleStageMouseMove}
              onMouseLeave={() => setEyeOffset({ x: 0, y: 0 })}
              className="relative rounded-2xl border border-[var(--border-subtle)] bg-gradient-to-b from-[#FAF5EE] via-[#FDF9F4] to-[#F6ECE1] dark:from-[#262320] dark:via-[#22201E] dark:to-[#1C1A18] p-4 flex flex-col items-center justify-center overflow-hidden"
            >
              <div className="pointer-events-none absolute inset-0 opacity-45">
                <span className="absolute top-4 left-6 w-1.5 h-1.5 rounded-full bg-[#E8B87D]" />
                <span className="absolute top-9 right-8 w-1 h-1 rounded-full bg-[#D97757]" />
                <span className="absolute bottom-8 left-10 w-1 h-1 rounded-full bg-[#E8B87D]" />
                <span className="absolute bottom-6 right-7 w-1.5 h-1.5 rounded-full bg-[#D97757]/70" />
              </div>

              {/* Top pills: Accessory & Emotion */}
              <div className="w-full flex items-center justify-between gap-2 mb-2 z-10">
                <span className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)]/85 border border-[var(--border-subtle)] text-[10px] text-[var(--text-secondary)] backdrop-blur-xs truncate">
                  {pet.accessory === "auto"
                    ? `自动配饰 · ${
                        PET_ACCESSORIES.find((a) => a.id === resolvedAcc)
                          ?.label ?? "无"
                      }`
                    : PET_ACCESSORIES.find((a) => a.id === pet.accessory)
                        ?.label ?? "无配饰"}
                </span>
                <span
                  className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full border text-[10px] font-medium backdrop-blur-xs shrink-0 ${emotionMeta.pillClass}`}
                >
                  <span>{emotionMeta.glyph}</span>
                  <span>{emotionMeta.label}</span>
                </span>
              </div>

              {/* Live Speech Bubble (last_interaction_line) */}
              <div className="relative z-10 max-w-full px-3 py-1.5 rounded-xl bg-[var(--bg-elevated)]/92 border border-[#D97757]/25 shadow-2xs text-[11.5px] text-[var(--text-primary)] text-center leading-snug mb-1">
                <span className="line-clamp-2">{speechLine}</span>
                <span className="absolute left-1/2 -bottom-1.5 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-[var(--bg-elevated)]/92 border-r border-b border-[#D97757]/25" />
              </div>

              {/* Clickable 144px Mascot */}
              <button
                type="button"
                onClick={() => {
                  triggerCare("pet", nextClickReactionAction());
                }}
                className="relative mt-1 mb-0.5 cursor-pointer focus:outline-none group"
                title="点击抚摸伴侣（触发随机 3D 动作）"
              >
                {pops.map((p) => (
                  <span
                    key={p.id}
                    className="pet-popup pointer-events-none absolute -top-1 left-1/2 z-20 whitespace-nowrap px-2.5 py-0.5 rounded-full bg-[#D97757] text-white text-[11px] font-semibold shadow-md"
                  >
                    {p.text}
                  </span>
                ))}
                <div className="transition-transform duration-200 group-hover:scale-[1.04] group-active:scale-[0.96]">
                  <PetAvatar
                    pet={pet}
                    pose={effectivePose}
                    size={144}
                    eyeOffset={eyeOffset}
                    action={avatarAction}
                    actionNonce={avatarActionNonce}
                  />
                </div>
              </button>

              {onOpenAvatarLibrary && (
                <button
                  type="button"
                  onClick={onOpenAvatarLibrary}
                  className="mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#D97757]/12 hover:bg-[#D97757]/20 border border-[#D97757]/30 text-[10.5px] font-medium text-[#B95738] dark:text-[#F09A7B] transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>打开完整 3D 形象库（含 8 位大模型娘）</span>
                </button>
              )}

              <div className="text-[10.5px] text-[var(--text-muted)] h-4 flex items-center">
                {statusNote ?? "点击角色或下方按钮即可实时互动"}
              </div>
            </div>

            {/* Affection Bond Progress + XP */}
            <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3 space-y-2.5">
              {/* Bond Tier */}
              <div>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-semibold flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
                    <Heart className="w-3.5 h-3.5 fill-current" />
                    <span>羁绊等级 · {bond.tier}</span>
                  </span>
                  <span className="font-code text-[11px] text-[var(--text-secondary)] tabular-nums">
                    {Math.round(pet.affection ?? 0)} / {bond.nextAt}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-pink-400 via-rose-400 to-[#D97757] transition-all duration-500"
                    style={{ width: `${bond.pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] mt-1">
                  <span>初遇 → 熟络 → 默契 → 挚友 → 灵魂搭档</span>
                  <span>{bond.pct}%</span>
                </div>
              </div>

              {/* XP Bar */}
              <div className="pt-2 border-t border-[var(--border-subtle)]/70">
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-semibold flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>成长经验</span>
                  </span>
                  <span className="font-code text-[11px] text-[var(--text-secondary)] tabular-nums">
                    {pet.xp} XP
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#E8B87D] via-[#E2926F] to-[#D97757] transition-all duration-500"
                    style={{ width: `${xpProg.percent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] mt-1">
                  <span>
                    {currentStage.title} (Lv.{pet.level})
                  </span>
                  <span>
                    {currentStage.nextLevel
                      ? `Lv.${currentStage.nextLevel} 进化`
                      : "已达终阶星穹"}
                  </span>
                </div>
              </div>
            </div>

            {/* 3 Vital Progress Bars */}
            <div className="space-y-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3">
              {[
                {
                  label: "饱食度",
                  value: pet.hunger,
                  color: "from-amber-400 to-amber-500",
                  hint: pet.hunger < 35 ? "偏饿" : "充沛",
                },
                {
                  label: "心情",
                  value: pet.mood,
                  color: "from-[#E68A69] to-[#D97757]",
                  hint: pet.mood >= 80 ? "愉悦" : "平静",
                },
                {
                  label: "精力",
                  value: pet.energy,
                  color: "from-emerald-400 to-emerald-500",
                  hint: pet.energy < 35 ? "略困" : "饱满",
                },
              ].map((bar) => (
                <div key={bar.label} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">
                      {bar.label}
                    </span>
                    <span className="tabular-nums font-medium">
                      {Math.round(bar.value)}%
                      <span className="text-[var(--text-muted)] font-normal ml-1">
                        · {bar.hint}
                      </span>
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      className={`h-full rounded-full bg-gradient-to-r ${bar.color} transition-all duration-400`}
                      style={{
                        width: `${Math.max(0, Math.min(100, bar.value))}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {/* All 8 Care & Interaction Buttons */}
            <div>
              <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
                亲密互动（8 种动作）
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {PET_INTERACTIONS.map((item) => (
                  <button
                    key={item.action}
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => triggerCare(item.action)}
                    className="flex items-center gap-2 px-2.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--accent-soft)] hover:border-[var(--accent)]/40 text-left transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <span className="text-sm leading-none shrink-0">
                      {item.glyph}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-medium leading-tight truncate">
                        {item.label}
                      </div>
                      <div className="text-[9.5px] text-[var(--text-muted)] leading-tight truncate mt-0.5">
                        {item.hint}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Species + Personalities + Skins + Accessories + Evolution Codex + Telemetry */}
          <div className="p-5 space-y-5 md:overflow-y-auto">
            {/* SECTION 1: Built-In Species Selector (5 Visual Cards; clicking clears custom_avatar_id!) */}
            <section>
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  基础形象 · 5 选 1
                </h3>
                <span className="text-[11px] text-[var(--text-muted)]">
                  点击即可实时切回内置少女、王子、小狗、小猫或星灵
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {PET_SPECIES.map((sp) => {
                  const isGroupActive = (pet.species ?? "anime_girl") === sp.id;
                  const isExactBuiltin = isGroupActive && !pet.custom_avatar_id;
                  const active = isGroupActive;
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() =>
                        void runAction(
                          {
                            action: "customize",
                            species: sp.id,
                            customAvatarId: "",
                          },
                          {
                            pop: sp.label,
                            pose: "happy",
                            note: `形态已切换为「${sp.label}」`,
                          }
                        )
                      }
                      className={`group relative flex flex-col items-center gap-1.5 p-2.5 rounded-xl border text-center transition-all cursor-pointer ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {isExactBuiltin ? (
                        <span className="absolute top-2 right-2 w-4 h-4 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shadow-xs">
                          <Check className="w-2.5 h-2.5" />
                        </span>
                      ) : isGroupActive ? (
                        <span className="absolute top-1.5 right-1.5 px-1.5 py-0.2 rounded-full bg-[var(--accent)] text-white font-code text-[8.5px] font-semibold shadow-xs">
                          3D
                        </span>
                      ) : null}
                      <PetAvatar
                        pet={{ ...pet, custom_avatar_id: null }}
                        speciesOverride={sp.id}
                        pose={active ? "happy" : "idle"}
                        size={60}
                        animate={isExactBuiltin}
                      />
                      <div>
                        <div className="text-[12px] font-semibold leading-tight">
                          {sp.label}
                        </div>
                        <div className="text-[9.5px] text-[var(--accent)] font-medium mt-0.5">
                          {sp.tag}
                        </div>
                        <div className="text-[9.5px] text-[var(--text-muted)] leading-snug mt-0.5 line-clamp-2">
                          {sp.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* SECTION 1.5: Context-Aware 3D Gallery & Custom Imports (strictly follows active base species) */}
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                    {activeSpecies === "anime_girl"
                      ? `女生 3D 伴侣图鉴（${speciesPresets.length || 8} 款）& 自定义导入`
                      : activeSpecies === "anime_prince"
                      ? `男生 3D 伴侣图鉴（${speciesPresets.length || 2} 款）& 自定义导入`
                      : activeSpecies === "puppy"
                      ? `3D 萌犬品种库（${speciesAnimalBreeds.length} 款）& 自定义导入`
                      : activeSpecies === "kitten"
                      ? `3D 萌猫品种库（${speciesAnimalBreeds.length} 款）& 自定义导入`
                      : "星轨星灵外观 & 自定义导入"}
                  </h3>
                  <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    {activeSpecies === "anime_girl"
                      ? "仅展示与「星语美少女」匹配的女生 3D 伴侣，支持一键切换/下载或导入个人模型"
                      : activeSpecies === "anime_prince"
                      ? "仅展示与「星穹王子」匹配的男生 3D 伴侣，支持一键切换/下载或导入个人模型"
                      : activeSpecies === "puppy"
                      ? "内置 4 款零下载实时 3D 萌犬一键切换（点击上方「元气小狗」切回经典插画）"
                      : activeSpecies === "kitten"
                      ? `内置 ${speciesAnimalBreeds.length} 款零下载实时 3D 萌猫（含双猫同框）一键切换，或使用下方自定义猫咪形象包`
                      : "星轨星灵使用下方 4 款星穹配色与专属配饰，也支持导入自定义 3D 模型或立绘"}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={importingAvatar}
                    onClick={() => void handleImportCustomAvatar()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--accent)] hover:opacity-90 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                  >
                    {importingAvatar ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>导入 3D / 形象</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenAvatarsFolder()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] cursor-pointer"
                    title="在访达中打开 avatars/ 目录，可直接拖入 .vrm / .glb / 情绪立绘文件夹"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>打开目录</span>
                  </button>
                </div>
              </div>

              {/* User-imported custom avatars FIRST (e.g., user's own high-fidelity cats / custom models) */}
              {userCustomAvatars.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    我的专属形象（{userCustomAvatars.length}）
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {userCustomAvatars.map((av) => {
                      const active = pet.custom_avatar_id === av.id;
                      const kindBadge =
                        av.kind === "vrm"
                          ? "3D VRM"
                          : av.kind === "glb"
                          ? "3D GLB"
                          : "专属立绘";
                      return (
                        <div
                          key={av.id}
                          className={`group relative flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border transition-all ${
                            active
                              ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                              : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const inferredSpecies =
                                inferSpeciesForCustomAvatar(av);
                              void runAction(
                                {
                                  action: "customize",
                                  ...(inferredSpecies
                                    ? { species: inferredSpecies }
                                    : {}),
                                  customAvatarId: av.id,
                                },
                                {
                                  pop: av.name,
                                  pose: "happy",
                                  note: `已切换至「${av.name}」`,
                                }
                              );
                            }}
                            className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                          >
                            {(() => {
                              const thumb = getAvatarThumbnailUrl(av.id, av);
                              return thumb ? (
                                <img
                                  src={thumb}
                                  alt={av.name}
                                  className="w-9 h-9 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)]"
                                />
                              ) : (
                                <span className="w-9 h-9 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold flex items-center justify-center shrink-0 border border-[var(--accent)]/25">
                                  3D
                                </span>
                              );
                            })()}
                            <div className="min-w-0">
                              <div className="text-[11.5px] font-semibold truncate">
                                {av.name}
                              </div>
                              <div className="text-[9.5px] text-[var(--text-muted)] flex items-center gap-1.5">
                                <span className="text-[var(--accent)] font-medium">
                                  {kindBadge}
                                </span>
                                {active && <span>· 使用中</span>}
                              </div>
                            </div>
                          </button>
                          <button
                            type="button"
                            disabled={deletingAvatarId === av.id}
                            onClick={() => void handleDeleteCustomAvatar(av)}
                            className="p-1 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer shrink-0"
                            title="删除该自定义形象"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* AI Model Girls 3D Cast inside Sanctuary */}
              {activeSpecies === "anime_girl" && (
                <div className="rounded-xl border border-[#D97757]/25 bg-gradient-to-br from-[#FFF8F2]/80 to-[var(--bg-card)]/80 dark:from-[#261E1B]/70 dark:to-[var(--bg-card)]/80 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      <Sparkles className="w-3.5 h-3.5 text-[#D97757]" />
                      <span>AI 大模型娘 3D 天团（{AI_CHARACTER_3D_AVATARS.length} 款）</span>
                    </span>
                    {onOpenAvatarLibrary && (
                      <button
                        type="button"
                        onClick={onOpenAvatarLibrary}
                        className="text-[10.5px] font-medium text-[#D97757] hover:underline cursor-pointer"
                      >
                        进入独立形象库试演动作 →
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {AI_CHARACTER_3D_AVATARS.map((c) => {
                      const isActive = pet.custom_avatar_id === c.id;
                      return (
                        <div
                          key={c.id}
                          className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border transition-colors ${
                            isActive
                              ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <img
                              src={c.imageUrl}
                              alt={c.name}
                              className="w-9 h-9 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)]"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[11.5px] font-semibold truncate">
                                  {c.shortName}
                                </span>
                                <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[9.5px]">
                                  {c.archetype}
                                </span>
                              </div>
                              <div className="text-[10px] text-[var(--text-muted)] truncate mt-0.5">
                                {c.tagline}
                              </div>
                            </div>
                          </div>
                          <div className="shrink-0">
                            {isActive ? (
                              <span className="px-2 py-1 rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] text-[10.5px] font-medium">
                                使用中
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  trigger3DAction(
                                    (c.defaultAction as ThreeAvatarAction) ||
                                      "wave"
                                  );
                                  void runAction(
                                    {
                                      action: "customize",
                                      species: "anime_girl",
                                      customAvatarId: c.id,
                                    },
                                    {
                                      pop: `${c.shortName} ✨`,
                                      pose: "happy",
                                      note: `已切换至「${c.name}」`,
                                    }
                                  );
                                }}
                                className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--accent-soft)] hover:border-[var(--accent)]/40 text-[10.5px] font-medium cursor-pointer"
                              >
                                切换
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Human 3D VRM Gallery: strictly female for anime_girl, strictly male for anime_prince */}
              {(activeSpecies === "anime_girl" ||
                activeSpecies === "anime_prince") &&
                speciesPresets.length > 0 && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/70 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {activeSpecies === "anime_girl"
                          ? `女生 3D 伴侣图鉴（${speciesPresets.length} 款）`
                          : `男生 3D 伴侣图鉴（${speciesPresets.length} 款）`}
                      </span>
                      <span className="text-[10.5px] text-[var(--text-muted)]">
                        支持实时眼动追随、自然眨眼与 5 款 3D 配饰
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {speciesPresets.map((preset) => {
                        const isInstalled =
                          preset.installed ||
                          customAvatars.some((a) => a.id === preset.id);
                        const isActive = pet.custom_avatar_id === preset.id;
                        const isInstalling = installingPresetId === preset.id;
                        const syncedSpecies: PetSpecies =
                          preset.gender === "male"
                            ? "anime_prince"
                            : "anime_girl";
                        return (
                          <div
                            key={preset.id}
                            className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border transition-colors ${
                              isActive
                                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {(() => {
                                const thumb = getAvatarThumbnailUrl(preset.id);
                                return thumb ? (
                                  <img
                                    src={thumb}
                                    alt={preset.name}
                                    className="w-9 h-9 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)]"
                                  />
                                ) : (
                                  <span
                                    className="w-2.5 h-2.5 rounded-full mt-1 shrink-0"
                                    style={{ backgroundColor: preset.accent_color }}
                                  />
                                );
                              })()}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[11.5px] font-semibold truncate">
                                    {preset.name}
                                  </span>
                                  <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[9.5px]">
                                    {preset.archetype}
                                  </span>
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)] truncate mt-0.5">
                                  {preset.description} ·{" "}
                                  {preset.size_mb.toFixed(1)} MB
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {isActive ? (
                                <span className="px-2 py-1 rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] text-[10.5px] font-medium">
                                  使用中
                                </span>
                              ) : isInstalled ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!customAvatars.some((a) => a.id === preset.id)) {
                                      void refreshCustomAvatars();
                                    }
                                    void runAction(
                                      {
                                        action: "customize",
                                        species: syncedSpecies,
                                        customAvatarId: preset.id,
                                      },
                                      {
                                        pop: preset.archetype,
                                        pose: "happy",
                                        note: `已切换至「${preset.name}」`,
                                      }
                                    );
                                  }}
                                  className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--accent-soft)] hover:border-[var(--accent)]/40 text-[10.5px] font-medium cursor-pointer"
                                >
                                  切换
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={installingPresetId !== null}
                                  onClick={() =>
                                    void handleInstallPresetAvatar(preset)
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent)] hover:opacity-90 text-white text-[10.5px] font-medium cursor-pointer disabled:opacity-50"
                                >
                                  {isInstalling ? (
                                    <>
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      <span>下载中</span>
                                    </>
                                  ) : (
                                    <>
                                      <Download className="w-3 h-3" />
                                      <span>下载启用</span>
                                    </>
                                  )}
                                </button>
                              )}
                              {isInstalled && (
                                <button
                                  type="button"
                                  disabled={deletingAvatarId === preset.id}
                                  onClick={() =>
                                    void handleDeleteCustomAvatar({
                                      id: preset.id,
                                      name: preset.name,
                                    })
                                  }
                                  className="p-1 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer disabled:opacity-50"
                                  title={`移除已下载的「${preset.name}」`}
                                >
                                  {deletingAvatarId === preset.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

              {/* Built-in Procedural 3D Dog / Cat Breeds Gallery (zero-download instant WebGL) */}
              {(activeSpecies === "puppy" || activeSpecies === "kitten") &&
                speciesAnimalBreeds.length > 0 && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/70 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {activeSpecies === "puppy"
                          ? `3D 萌犬品种库（${speciesAnimalBreeds.length} 款 · 零下载实时渲染）`
                          : `3D 萌猫品种库（${speciesAnimalBreeds.length} 款 · 零下载实时渲染）`}
                      </span>
                      <span className="text-[10.5px] text-[var(--text-muted)]">
                        点击上方「{activeSpecies === "puppy" ? "元气小狗" : "软萌小猫"}」可切回经典插画
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {speciesAnimalBreeds.map((breed) => {
                        const isActive = pet.custom_avatar_id === breed.id;
                        return (
                          <div
                            key={breed.id}
                            className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border transition-colors ${
                              isActive
                                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <img
                                src={breed.imageUrl}
                                alt={breed.name}
                                className="w-9 h-9 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)]"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[11.5px] font-semibold truncate">
                                    {breed.name}
                                  </span>
                                  <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[9.5px]">
                                    {breed.tag}
                                  </span>
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)] truncate mt-0.5">
                                  {breed.description}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {isActive ? (
                                <span className="px-2 py-1 rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] text-[10.5px] font-medium">
                                  使用中
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void runAction(
                                      {
                                        action: "customize",
                                        species: breed.species,
                                        customAvatarId: breed.id,
                                      },
                                      {
                                        pop: `${breed.name} ✨`,
                                        pose: "happy",
                                        note: `已切换至 3D「${breed.name}」`,
                                      }
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--accent-soft)] hover:border-[var(--accent)]/40 text-[10.5px] font-medium cursor-pointer"
                                >
                                  切换
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

              {/* Star Orb hint (no mismatched human 3D grid) */}
              {activeSpecies === "orb" && (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)]/60 px-3 py-2.5 text-[11px] text-[var(--text-muted)]">
                  星轨星灵采用内置星盘进化外观，请直接选择下方的「星灵配色 · 4 款主题」与「星灵衣橱 · 专属配饰」，或点击右上角导入自定义形象。
                </div>
              )}
            </section>

            {/* SECTION 2: Personality & Speaking Style (7 Cards + Custom System Prompt Editor) */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  性格与说话风格 · 7 选 1
                </h3>
                <span className="text-[11px] text-[var(--text-muted)]">
                  同步影响桌宠气泡语气与私人伴侣 System Setting
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {PET_PERSONALITIES.map((p) => {
                  const active = (pet.personality ?? "warm") === p.id;
                  const isCustom = p.id === "custom";
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        void runAction(
                          { action: "customize", personality: p.id },
                          {
                            pop: p.label,
                            pose: "happy",
                            note: `性格已切换为「${p.label}」`,
                            line: p.sampleLine.replace(/[「」]/g, ""),
                          }
                        )
                      }
                      className={`flex flex-col justify-between gap-1.5 p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        isCustom ? "sm:col-span-2 lg:col-span-3" : ""
                      } ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12px] font-semibold">
                            {p.label}
                          </span>
                          <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[9.5px] text-[var(--text-muted)]">
                            {p.tag}
                          </span>
                        </div>
                        {active && (
                          <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        )}
                      </div>
                      <p className="text-[10.5px] text-[var(--text-secondary)] leading-snug">
                        {p.summary}
                      </p>
                      <div className="text-[10px] text-[var(--text-muted)] italic line-clamp-1">
                        {p.sampleLine}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Integrated Custom Personality System Prompt Editor */}
              <div
                className={`rounded-xl border p-3 space-y-2.5 transition-colors ${
                  pet.personality === "custom"
                    ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]/35"
                    : "border-[var(--border-subtle)] bg-[var(--bg-card)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                    <Wand2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>自定义性格 System Prompt 编辑器</span>
                    {pet.personality === "custom" && (
                      <span className="px-1.5 py-0.2 rounded-full bg-[var(--accent)] text-white text-[9.5px] font-medium">
                        生效中
                      </span>
                    )}
                  </div>
                  <span className="font-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
                    {customPromptDraft.length} / 4000
                  </span>
                </div>

                {/* 4 One-Click Template Chips */}
                <div className="flex flex-wrap gap-1.5">
                  {CUSTOM_PERSONA_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setCustomPromptDraft(preset.prompt)}
                      className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      title={`一键填充「${preset.label}」提示词模板`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <textarea
                  rows={4}
                  maxLength={4000}
                  value={customPromptDraft}
                  onChange={(e) => setCustomPromptDraft(e.target.value)}
                  placeholder="编写专属 AI 女友 / 伴侣的性格、说话语气、称呼与协作偏好（点击下方「保存人设」将自动切换为自定义性格并生效）…"
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none resize-y"
                />

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] text-[var(--text-muted)]">
                    {customSavedToast ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium inline-flex items-center gap-1">
                        <Check className="w-3 h-3" />
                        <span>已保存并同步至私人伴侣对话 ✨</span>
                      </span>
                    ) : (
                      "支持随时修改，下一轮伴侣对话立即生效"
                    )}
                  </span>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleSaveCustomPersona()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>保存人设</span>
                  </button>
                </div>
              </div>
            </section>

            {/* SECTION 3: 4 Skins */}
            <section>
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  星灵配色 · 4 款主题
                </h3>
                <span className="text-[11px] text-[var(--text-muted)]">
                  即时同步至桌面悬浮窗与侧栏
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PET_SKINS.map((s) => {
                  const active = pet.skin === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() =>
                        void runAction(
                          { action: "customize", skin: s.id },
                          {
                            pop: s.label,
                            pose: "happy",
                            note: `已换上「${s.label}」外观`,
                          }
                        )
                      }
                      className={`group flex flex-col items-center gap-1.5 p-2.5 rounded-xl border transition-all cursor-pointer ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="relative">
                        <PetAvatar
                          pet={{ ...pet, custom_avatar_id: null }}
                          skinOverride={s.id}
                          pose="idle"
                          size={44}
                          animate={false}
                        />
                        {active && (
                          <span className="absolute -right-1 -bottom-0.5 w-4 h-4 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shadow-xs">
                            <Check className="w-2.5 h-2.5" />
                          </span>
                        )}
                      </div>
                      <div className="text-center">
                        <div className="text-[11.5px] font-medium leading-tight">
                          {s.label}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] leading-tight mt-0.5">
                          {s.subtitle}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* SECTION 4: Accessories Wardrobe */}
            <section>
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  星灵衣橱 · 专属配饰
                </h3>
                <span className="text-[11px] text-[var(--text-muted)]">
                  已解锁{" "}
                  {
                    PET_ACCESSORIES.filter(
                      (a) =>
                        a.id !== "auto" &&
                        a.id !== "none" &&
                        unlockedSet.has(a.id)
                    ).length
                  }
                  /5
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {PET_ACCESSORIES.map((acc) => {
                  const isUnlocked =
                    acc.id === "auto" ||
                    acc.id === "none" ||
                    unlockedSet.has(acc.id);
                  const active = pet.accessory === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      disabled={!isUnlocked}
                      onClick={() =>
                        void runAction(
                          { action: "customize", accessory: acc.id },
                          {
                            pop: acc.label,
                            pose: "happy",
                            note: `配饰切换为「${acc.label}」`,
                          }
                        )
                      }
                      className={`flex items-center gap-2.5 px-2.5 py-2 rounded-xl border text-left transition-all ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] cursor-pointer"
                          : isUnlocked
                          ? "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          : "border-[var(--border-subtle)]/70 bg-[var(--bg-card)]/45 opacity-65 cursor-not-allowed"
                      }`}
                    >
                      <div className="w-9 h-9 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]/70 flex items-center justify-center shrink-0 relative">
                        {acc.id === "auto" ? (
                          <Sparkles className="w-4 h-4 text-[var(--accent)]" />
                        ) : (
                          <PetAvatar
                            pet={{ ...pet, custom_avatar_id: null }}
                            accessoryOverride={acc.id}
                            pose="idle"
                            size={34}
                            animate={false}
                          />
                        )}
                        {!isUnlocked && (
                          <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-strong)] flex items-center justify-center">
                            <Lock className="w-2.5 h-2.5 text-[var(--text-muted)]" />
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[11.5px] font-medium truncate flex items-center gap-1">
                          <span>{acc.label}</span>
                          {active && (
                            <Check className="w-3 h-3 text-[var(--accent)] shrink-0" />
                          )}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] truncate mt-0.5">
                          {isUnlocked
                            ? acc.id === "auto"
                              ? acc.unlockHint
                              : "已解锁"
                            : acc.unlockHint}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* SECTION 5: 4-Stage Evolution Codex */}
            <section>
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  四阶进化图鉴
                </h3>
                <span className="text-[11px] text-[var(--text-muted)]">
                  当前第 {currentStage.id} / 4 阶
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PET_EVOLUTION_STAGES.map((st) => {
                  const unlocked = pet.level >= st.minLevel;
                  const isCurrent = currentStage.id === st.id;
                  return (
                    <div
                      key={st.id}
                      className={`relative rounded-xl border p-2.5 flex flex-col items-center text-center transition-colors ${
                        isCurrent
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]/70"
                          : unlocked
                          ? "border-[var(--border-subtle)] bg-[var(--bg-card)]"
                          : "border-dashed border-[var(--border-strong)]/80 bg-[var(--bg-card)]/40 opacity-70"
                      }`}
                    >
                      <span
                        className={`text-[9.5px] font-semibold px-1.5 py-0.5 rounded-full mb-1 ${
                          isCurrent
                            ? "bg-[var(--accent)] text-white"
                            : unlocked
                            ? "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                      >
                        Lv.{st.minLevel}+
                      </span>
                      <div className={unlocked ? "" : "grayscale opacity-65"}>
                        <PetAvatar
                          pet={{ ...pet, custom_avatar_id: null }}
                          levelOverride={st.minLevel}
                          accessoryOverride="none"
                          pose={isCurrent ? "happy" : "idle"}
                          size={54}
                          animate={isCurrent}
                        />
                      </div>
                      <div className="text-[11.5px] font-semibold mt-1">
                        {st.title}
                      </div>
                      <div className="text-[9.5px] text-[var(--text-muted)] leading-snug mt-0.5">
                        {st.perk}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* SECTION 6: Real Work Telemetry & 4 Affinity Bars */}
            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>真实协作遥测与专长亲和</span>
                </h3>
                <span className="text-[10.5px] text-[var(--text-muted)]">
                  每一次 Token 与工具调用都在滋养它
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  {
                    label: "累计投喂 Token",
                    val: formatCompactCount(pet.total_tokens_fed),
                  },
                  {
                    label: "围观工具调用",
                    val: formatCompactCount(pet.total_tools_watched),
                  },
                  {
                    label: "见证完成任务",
                    val: formatCompactCount(pet.total_tasks_completed),
                  },
                  {
                    label: "抚摸次数",
                    val: formatCompactCount(pet.total_pets),
                  },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]/80 px-2.5 py-2"
                  >
                    <div className="text-[10px] text-[var(--text-muted)] truncate">
                      {metric.label}
                    </div>
                    <div className="text-sm font-semibold font-code tabular-nums mt-0.5">
                      {metric.val}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 pt-0.5">
                {affinities.map((af) => {
                  const Icon = af.icon;
                  const pct = Math.min(
                    100,
                    Math.round((af.xp / maxAffinity) * 100)
                  );
                  return (
                    <div key={af.key} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                          <Icon className={`w-3 h-3 ${af.text}`} />
                          <span>{af.label}</span>
                        </span>
                        <span className="font-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
                          {af.xp} XP
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          className={`h-full rounded-full bg-gradient-to-r ${af.bar} transition-all duration-500`}
                          style={{
                            width: `${Math.max(af.xp > 0 ? 6 : 0, pct)}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
