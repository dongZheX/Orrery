<div align="center">

<img src="apps/desktop/public/agent-logo.png" width="108" height="108" alt="Orrery Logo" style="border-radius: 24px;" />

# Orrery

### 全能多模型 AI 桌面工作站 & 永恒个人伴侣

*自由接入 **Claude、OpenAI、Qwen、DeepSeek、Gemini 或本地模型**，享受旗舰级原生桌面体验；同时拥有一位懂日程、会主动关心、定时整理长期记忆、支持导入 3D 美少女形象、换新 Mac 一键带走的专属个人伴侣。*

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p>
  <img src="https://img.shields.io/badge/macOS-原生桌面应用-1A1A18?style=flat-square&logo=apple&logoColor=white" alt="macOS 原生" />
  <img src="https://img.shields.io/badge/Models-Claude%20%7C%20OpenAI%20%7C%20Qwen%20%7C%20DeepSeek%20%7C%20Gemini-D97757?style=flat-square" alt="多模型自由" />
  <img src="https://img.shields.io/badge/Personal%20Agent-永恒记忆%20%2B%203D%20伴侣-E879A0?style=flat-square" alt="Personal Agent" />
  <img src="https://img.shields.io/badge/Privacy-100%25%20本地优先-10B981?style=flat-square" alt="本地优先" />
</p>

</div>

---

## 为什么做 Orrery？

1. **官方 Claude 客户端体验很好，但接外部/第三方模型体验极差。**
   官方客户端强绑定自有订阅，难以顺畅使用第三方 API、中转网关（One-API / New-API / OpenRouter / 企业内网接口）、国产旗舰模型（`qwen4-max`、DeepSeek、Kimi、GLM）、Gemini 或本地 Ollama / vLLM；而市面上的多模型客户端大多只是简陋的纯文本聊天框，缺少实时预览、逐页 PPT、内置浏览器自检和桌面操控。
2. **普通 AI 聊天框每次新建都会失忆，不是真正的 Personal Agent。**
   你不需要在“没有生产力的桌面玩具”和“冷冰冰的开发工具”之间二选一。Orrery 把**旗舰级 AI 工作站**与**会陪伴、管日程、长记忆的永恒个人伴侣**融为一体。

| 产品体验 | 单厂商官方客户端 | 常见多模型套壳客户端 | **Orrery** |
|---|---|---|---|
| **外部 / 自定义模型** | 强绑定单厂商，外部模型体验差 | 仅基础文本对话 | **全功能 1:1 对齐**：Claude、OpenAI/兼容（`qwen4-max`/DeepSeek/Ollama）、Gemini 零阉割 |
| **速度与成本效率** | 仅限官方模型 | 每轮重复发送完整上下文 | **全链路 KV-Cache 加速**（实时显示命中率）+ 64K 长输出 |
| **Personal Agent 伴侣** | 无 | 无 | **单一永恒会话伴侣**、支持 3D VRM / Blender 美少女形象、自定义人设、每日日程与主动关怀 |
| **长期记忆与手账** | 云端黑盒 | 无或手工记笔记 | **自动上下文压缩** + **自动做梦整理记忆** + 可编辑每日**记忆手账** |
| **换一台新电脑** | 绑定厂商账号 | 手动拷文件 | **坚果云 / WebDAV 一键全量同步**（对话、记忆、伴侣人设/羁绊、今日日程完整带走） |
| **视觉创作与浏览器** | 基础网页预览 | 仅代码块 | **设计工坊**、**逐页 PPT**（四格式导出）、**Office**、**无限白板**与**内置自检浏览器** |
| **macOS 桌面操控** | 受限 | 无 | **原生窗口级桌面自动化**，带实时截图条与一键急停 |

---

## 核心产品亮点

### 1. 告别厂商绑定：让任何模型都拥有旗舰桌面体验
填入任意 API Key、第三方中转站、企业内部网关或本地模型，零妥协享受完整能力：
- **全模型体验一致**：Anthropic Claude、OpenAI / 兼容接口（`qwen4-max`、DeepSeek、Kimi、OpenRouter、One-API / New-API、Ollama、vLLM）、Google Gemini 统一支持流式 Markdown、数学公式、Mermaid 图表、实时**思考关键节点**、视觉识图、64K 长输出、实时预览与工具插件。
- **为长任务优化**：多步工具执行全程保持高 KV-Cache 命中率（对话底部实时可见 `KV缓存 XX%`），支持任务运行中**随时中途纠偏**，无需打断重来。

---

### 2. 永恒 Personal Agent 与桌面伴侣（`私人伴侣`）
在侧边栏拥有独立专属空间，与日常工作对话互不干扰，真正陪你跨越每天的日程与长期记忆：

- **可插拔 3D / 2D 伴侣形象（支持 Blender / VRoid 3D 美少女）**：
  - 内置 4 种开箱即用动态形象（二次元少女、小狗、小猫、星灵光球）。
  - **一键导入 3D 美少女（`.vrm` / Blender `.glb` / 自定义图片）**：支持直接导入 **VRoid Studio** 或 **Blender** 导出的 `.vrm` / `.glb` 3D 角色，或 PNG/WebP/GIF 立绘。自动透明背景渲染与上半身特写构图，实时响应 9 种情绪表情、自然眨眼、鼠标视线跟随与头发飘动。
  - **深度自定义人设与羁绊**：内置 7 种性格风格 + **4000 字自定义人设**与快捷模板，支持 8 种互动动作与好感度成长。
  - **好用的桌面悬浮迷你聊天**：直接在桌面任意应用旁随时对话，完整渲染 Markdown 表格与代码块，工具权限审批直接内嵌在聊天框内完成，不再打断对话。

- **今日日程 · 每日主动规划与准点提醒（`今日日程`）**：
  - **每天主动问你今天干嘛**：到达设定时间后，如果今天还没排日程，伴侣会按自身人设在对话、桌宠气泡和 macOS 通知里问你今天打算做什么（每天最多一次，不打扰）。
  - **口述即记，提前 + 准点提醒**：直接回复*“今天 4 点开周会，2 点提醒我写周报”*，伴侣自动逐条写入今日日程，到点前和准点自动提醒。
  - **日常贴心关怀与偏好学习**：自带喝水、久坐护眼拉伸、早晚安问候与自定义提醒，并在日常聊天中自动记住你的习惯与偏好。

- **永恒会话、自动做梦与可编辑「记忆手账」**：
  - **一个永不断片的专属会话**：定期自动将久远对话整理压缩为长期记忆摘要并保留近期上下文，同一个伴侣可以持续陪伴数月甚至数年。
  - **自动做梦 & 每日手账**：后台周期性整理提炼长期记忆，并自动生成每天的**伴侣记忆手账**，你随时可以翻阅、批注和编辑。

- **macOS 原生生活管家、远程指令与一键换机**：
  - **Apple 日历 & 提醒事项联动**：查看今日日程、会前约 10 分钟主动预警，并可直接添加 **Apple 提醒事项**自动同步到你的 **iPhone**。
  - **前台应用感知 & 快捷唤起**：轻量感知当前正在使用的应用（不截屏），支持 `⌘⇧L` / `⌥Space` 快捷唤起与一键读取剪贴板提问。
  - **关机友好型远程桥接**：支持 **Telegram Bot**、**飞书 / 钉钉 / 通用 Webhook** 与 **坚果云离线收件箱**——出门用手机留指令，回家打开 Mac 自动执行并回传结果。
  - **换新 Mac 一键无缝迁移**：通过**坚果云 / WebDAV** 全量双向同步全部会话、长期记忆、记忆手账、伴侣人设羁绊与今日日程；新电脑登录后自动识别空状态直接拉回云端伴侣，绝不误覆盖历史数据。

---

### 3. 全能创作与自动化工作台
对话中需要创作、浏览或操作电脑时，右侧工作台自然衔接：
- **实时作品预览 & 设计工坊**：边生成边预览网页、组件与图表；提供 5 套视觉方向、多维评审打分，支持点击页面元素精准批注修改。
- **逐页实时 PPT 工坊**：16:9 幻灯片逐页生成并自动排版质检，支持全屏演示，一键导出可编辑 **PowerPoint (`.pptx`)**、**PDF (`.pdf`)**、独立离线 **HTML (`.html`)** 与 **Markdown (`.md`)**。
- **会自检的内置浏览器**：在对话旁直接打开网页、本地前端项目或网页终端；AI 可自动查看页面结构、点击、填表、终端输入、截图标注并验证自己写的网页效果，搭配 **Serper / Tavily / Brave / DuckDuckGo** 多引擎联网搜索。
- **Office 三件套 & 无限协作白板**：读写生成 **Word (`.docx`)**、带公式的 **Excel (`.xlsx`)**，或在无限画布白板上与 AI 共同梳理思路。
- **macOS 桌面自动化**：支持独立窗口截屏、精准点击/中文输入/快捷键操作，聊天内收拢为横向截图条，顶部常驻一键急停。
- **23 个开箱即用精选技能 & MCP 插件**：覆盖设计、编码、办公、调研、自动化，特别内置 **4 个「去 AI 味」写作/UI/代码技能**，输入框敲 `/` 即可调用，同时支持扩展任意 MCP 工具。

---

## 轻松扩展你的专属伴侣形象

在伴侣面板点击 **「导入 3D / 形象」**，或直接把 `.vrm`、`.glb`、`.png`、`.webp`、`.gif` 放入 `~/Library/Application Support/claude-rust/avatars/` 即可立即使用。

如果想做带 9 种情绪差分立绘的形象包或微调 3D 镜头，只需在子目录放一个可选的 `avatar.json`：

```json
{
  "name": "小樱（3D）",
  "kind": "vrm",
  "entry_file": "sakura.vrm",
  "camera_offset_y": 0.0,
  "camera_zoom": 1.0,
  "emotion_files": {
    "happy": "happy.png",
    "sleepy": "sleepy.png"
  }
}
```

---

## 快速开始（macOS）

### 环境要求
- **macOS 13+**（Apple Silicon / Intel）
- **Rust**（stable）· **Node.js 20+** · **pnpm**
- *（可选）* 已安装 Chrome / Edge / Brave 用于导出 PDF；如需桌面操控请在系统设置授予辅助功能与录屏权限

### 编译并启动独立版（推荐日常使用）

```bash
git clone https://github.com/dongZheX/Orrery.git
cd Orrery/apps/desktop
pnpm install
pnpm build
cd ../..
cargo build -p claude-rust-desktop --features tauri/custom-protocol
./target/debug/claude-rust-desktop
```

### 打包 macOS 安装包（`.app` / `.dmg`）

```bash
cd apps/desktop
pnpm tauri build
```

---

## 常用快捷键

| 操作 | 快捷键 |
|---|---|
| 新建对话 | `⌘ N` |
| 全局检索 | `⌘ K` |
| 快捷唤起私人伴侣 | `⌘ ⇧ L` / `⌥ Space` |
| 打开设置 | `⌘ ,` |
| 展开 / 收起右侧工作台 | `⌘ \` |
| 发送消息 / 运行中途纠偏 | `Enter` *（可切为 `⌘ Enter`）* |
| 关闭弹窗 / 退出灯箱或演示 | `Esc` |

---

## 隐私与安全

- **100% 本地优先**：所有对话、长期记忆、伴侣数据与日程默认保存在本机，无埋点遥测，不强制云端账号。
- **macOS 钥匙串保护**：设置页一键将 API Key、坚果云密码与远程 Token 加密封存至系统钥匙串。
- **高危操作强审批**：破坏性终端命令、敏感凭证读取及高危桌面操控始终强制弹窗确认。

---

## 开源协议

采用 **MIT** 或 **Apache-2.0** 双许可。
