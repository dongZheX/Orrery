pub mod input_tap;
pub mod safety;

use base64::Engine;
use cr_core::{ComputerUseMode, CoreError, Result, ToolDefinition};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
#[cfg(any(test, target_os = "macos"))]
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowInfo {
    #[serde(default)]
    pub window_id: u32,
    pub pid: i32,
    pub app_name: String,
    pub title: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub onscreen: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenInfo {
    pub logical_width: f64,
    pub logical_height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AxNodeInfo {
    pub ax_path: String,
    pub role: String,
    pub title: String,
    pub value: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AxFoundElement {
    pub ax_path: String,
    pub role: String,
    pub title: String,
    pub value: String,
    pub description: String,
    pub center_x: f64,
    pub center_y: f64,
    pub width: f64,
    pub height: f64,
    pub pressable: bool,
    pub editable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ActionTimingMs {
    #[serde(default)]
    pub observe_ms: u64,
    #[serde(default)]
    pub dispatch_ms: u64,
    #[serde(default)]
    pub verify_ms: u64,
    #[serde(default)]
    pub total_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CodeSignInfo {
    #[serde(default)]
    pub adhoc_signed: bool,
    #[serde(default)]
    pub is_app_bundle: bool,
    #[serde(default)]
    pub bundle_id: String,
    #[serde(default)]
    pub app_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PermissionRequestOutcome {
    pub accessibility: bool,
    pub screen_recording: bool,
    pub input_monitoring: bool,
    #[serde(default)]
    pub reset_services: Vec<String>,
    #[serde(default)]
    pub adhoc_signed: bool,
    #[serde(default)]
    pub bundle_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DoctorStatus {
    pub accessibility: bool,
    pub screen_recording: bool,
    pub input_monitoring: bool,
    pub event_tap_active: bool,
    pub screen: ScreenInfo,
    pub window_count: usize,
    pub hints: Vec<String>,
    #[serde(default)]
    pub adhoc_signed: bool,
    #[serde(default)]
    pub is_app_bundle: bool,
    #[serde(default)]
    pub bundle_id: String,
    #[serde(default)]
    pub app_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CursorEvent {
    pub x: f64,
    pub y: f64,
    pub action: String,
    pub label: String,
    pub visible: bool,
    #[serde(default = "default_cursor_state")]
    pub state: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
}

fn default_cursor_state() -> String {
    "working".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerActionResult {
    pub message: String,
    pub screenshot_base64: Option<String>,
    pub cursor: Option<CursorEvent>,
    #[serde(default)]
    pub via: String,
    #[serde(default)]
    pub timing: ActionTimingMs,
}

#[derive(Debug, Clone, Default)]
pub struct ComputerActionInput<'a> {
    pub action: &'a str,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub from_x: Option<f64>,
    pub from_y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub duration_ms: Option<u64>,
    pub text: Option<&'a str>,
    pub key: Option<&'a str>,
    pub query: Option<&'a str>,
    pub role: Option<&'a str>,
    pub delta_y: Option<i32>,
    pub delta_x: Option<i32>,
    pub window_id: Option<u32>,
    pub app_name: Option<&'a str>,
    pub target_pid: Option<i32>,
    pub ax_path: Option<&'a str>,
    pub prefer_non_conflicting: bool,
    pub relative: bool,
    pub execution_mode: ComputerUseMode,
}

/// macOS-native Computer-Use controller supporting non-conflicting dual-cursor execution:
/// 1. Native ScreenCaptureKit visual grounding with 1:1 coordinate rulers & click crosshair feedback.
/// 2. Optional Accessibility (`AXUIElement`) semantic lookup & background `AXPress` on native AppKit apps.
/// 3. DSH-inspired geometry tracking (`WINDOW_CHANGED` / bounds guard + `relative: 0..999` coords) and
///    AppKit `NSWindow.windowNumberAtPoint:` occlusion hit-testing.
#[derive(Clone)]
pub struct MacComputerUse {
    emergency_stopped: Arc<AtomicBool>,
    observed_frames: Arc<Mutex<HashMap<u32, (f64, f64, bool)>>>,
}

impl Default for MacComputerUse {
    fn default() -> Self {
        Self::new()
    }
}

impl MacComputerUse {
    pub fn new() -> Self {
        Self {
            emergency_stopped: Arc::new(AtomicBool::new(false)),
            observed_frames: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn record_observed_window(&self, win: &WindowInfo, has_screenshot: bool) {
        if let Ok(mut map) = self.observed_frames.lock() {
            let entry = map
                .entry(win.window_id)
                .or_insert((win.width, win.height, false));
            let resized =
                (entry.0 - win.width).abs() > 2.0 || (entry.1 - win.height).abs() > 2.0;
            if resized {
                *entry = (win.width, win.height, has_screenshot);
            } else {
                entry.2 |= has_screenshot;
            }
        }
    }

    fn validate_and_resolve_window_point(
        &self,
        raw_x: f64,
        raw_y: f64,
        relative: bool,
        target_win: Option<&WindowInfo>,
    ) -> Result<(f64, f64)> {
        if !raw_x.is_finite() || !raw_y.is_finite() {
            return Err(CoreError::Tool(
                "x and y coordinates must be finite numbers".into(),
            ));
        }
        let Some(w) = target_win else {
            if relative {
                let info = self.screen_info();
                let x = (raw_x.clamp(0.0, 999.0) / 1000.0 * info.logical_width)
                    .min((info.logical_width - 1.0).max(0.0));
                let y = (raw_y.clamp(0.0, 999.0) / 1000.0 * info.logical_height)
                    .min((info.logical_height - 1.0).max(0.0));
                return Ok((x, y));
            }
            return Ok((raw_x, raw_y));
        };

        // DSH-style WINDOW_CHANGED check: reject stale coordinates if window resized since observation
        if let Ok(map) = self.observed_frames.lock()
            && let Some(&(obs_w, obs_h, had_shot)) = map.get(&w.window_id)
            && had_shot
            && ((obs_w - w.width).abs() > 2.0 || (obs_h - w.height).abs() > 2.0)
        {
            return Err(CoreError::Tool(format!(
                "WINDOW_CHANGED: Window #{} ('{}') resized from {:.0}x{:.0} to {:.0}x{:.0} since last screenshot — call screenshot(window_id={}) before clicking.",
                w.window_id, w.app_name, obs_w, obs_h, w.width, w.height, w.window_id
            )));
        }

        if relative {
            if !(0.0..=1000.0).contains(&raw_x) || !(0.0..=1000.0).contains(&raw_y) {
                return Err(CoreError::Tool(format!(
                    "INVALID_ARGUMENT: relative coordinates ({raw_x:.0}, {raw_y:.0}) must be in 0..999."
                )));
            }
            let x = (raw_x / 1000.0 * w.width).min((w.width - 1.0).max(0.0));
            let y = (raw_y / 1000.0 * w.height).min((w.height - 1.0).max(0.0));
            return Ok((x, y));
        }

        if raw_x < 0.0 || raw_y < 0.0 || raw_x >= w.width + 2.0 || raw_y >= w.height + 2.0 {
            return Err(CoreError::Tool(format!(
                "INVALID_ARGUMENT: window-local coordinate ({raw_x:.0}, {raw_y:.0}) is outside window #{} bounds ({:.0}x{:.0}). Take a fresh screenshot and read coordinates from the ruler.",
                w.window_id, w.width, w.height
            )));
        }
        Ok((
            raw_x.clamp(0.0, (w.width - 1.0).max(0.0)),
            raw_y.clamp(0.0, (w.height - 1.0).max(0.0)),
        ))
    }

    pub fn trigger_emergency_stop(&self) {
        self.emergency_stopped.store(true, Ordering::SeqCst);
    }

    pub fn reset_emergency_stop(&self) {
        self.emergency_stopped.store(false, Ordering::SeqCst);
    }

    pub fn is_stopped(&self) -> bool {
        self.emergency_stopped.load(Ordering::SeqCst)
    }

    pub fn is_accessibility_trusted(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            macos_ax::is_trusted()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    pub fn is_screen_recording_granted(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            macos_cg::preflight_screen_recording() || macos_sck::is_verified_ok()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// Live non-cached ScreenCaptureKit probe (invoked when the user explicitly clicks "刷新").
    pub fn probe_screen_recording_live(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            macos_sck::probe_live()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    pub fn is_input_monitoring_granted(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            macos_cg::preflight_listen_event()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    pub fn codesign_info(&self) -> CodeSignInfo {
        #[cfg(target_os = "macos")]
        {
            macos_sck::codesign_info()
        }
        #[cfg(not(target_os = "macos"))]
        {
            CodeSignInfo::default()
        }
    }

    /// Resets a stale TCC entry for the given macOS service (`Accessibility`, `ScreenCapture`,
    /// `ListenEvent`) using Apple's official `/usr/bin/tccutil reset` CLI. Only called for
    /// currently-ungranted services on real `.app` bundles so valid grants are never disturbed
    /// and mismatched ad-hoc CDHash rows stop blocking new permission prompts.
    #[cfg(target_os = "macos")]
    fn reset_stale_tcc_service(service: &str, bundle_id: &str) -> bool {
        if !is_valid_bundle_id(bundle_id) {
            return false;
        }
        if !matches!(service, "Accessibility" | "ScreenCapture" | "ListenEvent") {
            return false;
        }
        Command::new("/usr/bin/tccutil")
            .args(["reset", service, bundle_id])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    /// Explicitly triggers macOS system permission prompts for missing Computer-Use permissions.
    ///
    /// Why stale `Accessibility` is cleared before prompting:
    /// `AXIsProcessTrusted()` is queried live from `tccd` (never stale-cached per process).
    /// When it returns `false` while an older ad-hoc build's CDHash row is still stored in
    /// `Privacy & Security → Accessibility`, macOS neither shows a useful prompt nor updates
    /// the stored code requirement when the user toggles the switch off/on. Resetting the
    /// ungranted `Accessibility` row via `tccutil reset` lets macOS register the current
    /// binary cleanly so checking the toggle takes effect immediately.
    ///
    /// When `reset_all_stale` is `true`, also clears ungranted `ScreenCapture` and `ListenEvent`
    /// rows before re-prompting.
    pub fn request_permissions_with_reset(&self, reset_all_stale: bool) -> PermissionRequestOutcome {
        #[cfg(target_os = "macos")]
        {
            let cs = self.codesign_info();
            let can_reset_bundle = cs.is_app_bundle && is_valid_bundle_id(&cs.bundle_id);
            let mut reset_services = Vec::new();

            let mut ax = macos_ax::is_trusted();
            if !ax {
                if can_reset_bundle
                    && Self::reset_stale_tcc_service("Accessibility", &cs.bundle_id)
                {
                    reset_services.push("Accessibility".to_string());
                    std::thread::sleep(std::time::Duration::from_millis(150));
                }
                ax = macos_sck::request_accessibility_prompt();
            }

            let mut scr = self.is_screen_recording_granted() || self.probe_screen_recording_live();
            if !scr {
                if reset_all_stale
                    && can_reset_bundle
                    && Self::reset_stale_tcc_service("ScreenCapture", &cs.bundle_id)
                {
                    reset_services.push("ScreenCapture".to_string());
                    std::thread::sleep(std::time::Duration::from_millis(150));
                }
                scr = macos_sck::request_screen_recording_prompt();
            }

            let mut inp = self.is_input_monitoring_granted();
            if !inp {
                if reset_all_stale
                    && can_reset_bundle
                    && Self::reset_stale_tcc_service("ListenEvent", &cs.bundle_id)
                {
                    reset_services.push("ListenEvent".to_string());
                    std::thread::sleep(std::time::Duration::from_millis(150));
                }
                inp = macos_sck::request_input_monitoring_prompt();
            }

            PermissionRequestOutcome {
                accessibility: ax,
                screen_recording: scr,
                input_monitoring: inp,
                reset_services,
                adhoc_signed: cs.adhoc_signed,
                bundle_id: cs.bundle_id,
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = reset_all_stale;
            PermissionRequestOutcome::default()
        }
    }

    /// Explicitly triggers macOS one-time system permission prompts for Accessibility and
    /// Screen Recording. Only call this when the user clicks the onboarding button — never
    /// inside an automated agent loop.
    pub fn request_permissions_once(&self) -> (bool, bool) {
        let out = self.request_permissions_with_reset(false);
        (out.accessibility, out.screen_recording)
    }

    /// Freefall-style local doctor: checks macOS permissions without prompting, returns plain guidance.
    pub fn doctor_status(&self, event_tap_active: bool) -> DoctorStatus {
        let accessibility = self.is_accessibility_trusted();
        let screen_recording = self.is_screen_recording_granted();
        let input_monitoring = self.is_input_monitoring_granted();
        let cs = self.codesign_info();
        let screen = self.screen_info();
        let window_count = self.list_windows().map(|w| w.len()).unwrap_or(0);
        let mut hints = Vec::new();
        if !screen_recording {
            hints.push("请开启「屏幕录制」权限，否则模型无法看到目标窗口画面（勾选后需点「重启生效」）。".into());
        }
        if !accessibility {
            hints.push("请开启「辅助功能」权限，用于模拟点击、输入与无焦点后台操控（AXPress）。".into());
        }
        if !input_monitoring {
            hints.push("建议开启「输入监控」权限，以支持全局连按两次 Esc 紧急停止与用户随时接管。".into());
        }
        if cs.adhoc_signed && (!accessibility || !screen_recording || !input_monitoring) {
            hints.push(
                "检测到当前 Orrery 为临时签名（ad-hoc）：每次重新打包都会改变签名哈希，系统设置里「直接关掉再打开开关」不会刷新旧签名记录！请点击「一键申请」（自动清理失效旧记录）或在权限列表中选中 Orrery 点「-」移除再重新添加；运行 scripts/setup-dev-cert.sh 配置本地固定证书后可永久免重授。"
                    .into(),
            );
        }
        DoctorStatus {
            accessibility,
            screen_recording,
            input_monitoring,
            event_tap_active,
            screen,
            window_count,
            hints,
            adhoc_signed: cs.adhoc_signed,
            is_app_bundle: cs.is_app_bundle,
            bundle_id: cs.bundle_id,
            app_path: cs.app_path,
        }
    }

    fn accessibility_denied_message(&self) -> String {
        let cs = self.codesign_info();
        if cs.adhoc_signed {
            let bid = if cs.bundle_id.is_empty() {
                "com.orrery.desktop"
            } else {
                cs.bundle_id.as_str()
            };
            format!(
                "未授予 macOS「辅助功能」权限（当前为临时 ad-hoc 签名，系统会静默拦截所有模拟点击与按键）。注意：若系统设置里 Orrery 已经是开启状态，直接关掉再打开开关不会刷新旧的构建签名哈希！请点击 Orrery 里的「一键申请」按钮（会自动清理失效记录），或在「系统设置 → 隐私与安全性 → 辅助功能」中选中 Orrery 点「-」移除后再点「+」重新添加（或终端执行 `tccutil reset Accessibility {bid}` 后重新勾选）。"
            )
        } else {
            "未授予 macOS「辅助功能」权限，系统会静默拦截所有模拟点击与按键。请点击 Orrery 里的「一键申请」或在「系统设置 → 隐私与安全性 → 辅助功能」中勾选 Orrery（勾选后立即生效，无需重启）。".into()
        }
    }

    fn ensure_not_stopped(&self) -> Result<()> {
        if self.is_stopped() {
            return Err(CoreError::Permission(
                "Computer-Use emergency stop is active. Resume before executing further actions."
                    .into(),
            ));
        }
        Ok(())
    }

    pub fn screen_info(&self) -> ScreenInfo {
        #[cfg(target_os = "macos")]
        {
            macos_cg::main_display_size()
        }
        #[cfg(not(target_os = "macos"))]
        {
            ScreenInfo {
                logical_width: 1440.0,
                logical_height: 900.0,
            }
        }
    }

    pub fn list_windows(&self) -> Result<Vec<WindowInfo>> {
        #[cfg(target_os = "macos")]
        {
            Ok(macos_cg::list_windows())
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(Vec::new())
        }
    }

    /// Resolve a target window by explicit `window_id`, `app_name` substring, or `target_pid`.
    /// Returns `Ok(None)` when none of the selectors were specified.
    pub fn resolve_target_window(
        &self,
        window_id: Option<u32>,
        app_name: Option<&str>,
        target_pid: Option<i32>,
    ) -> Result<Option<WindowInfo>> {
        let wid = window_id.filter(|&id| id > 0);
        let app_q = app_name.map(str::trim).filter(|s| !s.is_empty());
        let pid_q = target_pid.filter(|&p| p > 0);
        if wid.is_none() && app_q.is_none() && pid_q.is_none() {
            return Ok(None);
        }

        let wins = self.list_windows()?;
        if let Some(id) = wid {
            if let Some(found) = wins.into_iter().find(|w| w.window_id == id) {
                return Ok(Some(found));
            }
            return Err(CoreError::NotFound(format!(
                "Window id {id} was not found. Call `list_windows` to refresh active window IDs."
            )));
        }

        if let Some(query) = app_q {
            let needle = query.to_lowercase();
            let mut matched: Vec<WindowInfo> = wins
                .into_iter()
                .filter(|w| {
                    w.app_name.to_lowercase().contains(&needle)
                        || w.title.to_lowercase().contains(&needle)
                })
                .collect();
            if matched.is_empty() {
                return Err(CoreError::NotFound(format!(
                    "No window matching app_name '{query}' was found. Call `list_windows` to inspect open windows."
                )));
            }
            // Prefer exact app_name match, then onscreen, then titled, then largest area.
            matched.sort_by(|a, b| {
                let a_exact = a.app_name.eq_ignore_ascii_case(query);
                let b_exact = b.app_name.eq_ignore_ascii_case(query);
                b_exact
                    .cmp(&a_exact)
                    .then_with(|| b.onscreen.cmp(&a.onscreen))
                    .then_with(|| (!b.title.is_empty()).cmp(&!a.title.is_empty()))
                    .then_with(|| {
                        (b.width * b.height)
                            .partial_cmp(&(a.width * a.height))
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
            });
            return Ok(matched.into_iter().next());
        }

        if let Some(pid) = pid_q {
            let mut matched: Vec<WindowInfo> =
                wins.into_iter().filter(|w| w.pid == pid).collect();
            matched.sort_by(|a, b| {
                b.onscreen
                    .cmp(&a.onscreen)
                    .then_with(|| (!b.title.is_empty()).cmp(&!a.title.is_empty()))
                    .then_with(|| {
                        (b.width * b.height)
                            .partial_cmp(&(a.width * a.height))
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
            });
            return Ok(matched.into_iter().next());
        }

        Ok(None)
    }

    pub fn inspect_ui_tree(&self, pid: i32, max_nodes: usize) -> Result<Vec<AxNodeInfo>> {
        if pid <= 0 {
            return Err(CoreError::Tool(format!("invalid process pid {pid}")));
        }
        #[cfg(target_os = "macos")]
        {
            if !macos_ax::is_trusted() {
                return Err(CoreError::Permission(self.accessibility_denied_message()));
            }
            Ok(macos_ax::inspect_app_tree(pid, max_nodes.clamp(10, 200)))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = max_nodes;
            Ok(Vec::new())
        }
    }

    pub fn capture_screenshot(&self) -> Result<(String, ScreenInfo)> {
        self.capture_screenshot_annotated(100, None)
    }

    fn capture_screenshot_annotated(
        &self,
        grid_step: i32,
        click_marker: Option<(f64, f64)>,
    ) -> Result<(String, ScreenInfo)> {
        self.ensure_not_stopped()?;
        let info = self.screen_info();
        #[cfg(target_os = "macos")]
        {
            let target_w = info.logical_width.round().max(1.0) as u32;
            let target_h = info.logical_height.round().max(1.0) as u32;
            let bytes =
                macos_sck::capture_display_png(target_w, target_h, grid_step, click_marker)?;
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            return Ok((b64, info));
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (grid_step, click_marker);
            Err(CoreError::Tool("Screen capture is only supported on macOS.".into()))
        }
    }

    fn capture_window_png_bytes(&self, window: &WindowInfo) -> Result<Vec<u8>> {
        self.capture_window_png_bytes_annotated(window, 100, None)
    }

    fn capture_window_png_bytes_annotated(
        &self,
        window: &WindowInfo,
        grid_step: i32,
        click_marker: Option<(f64, f64)>,
    ) -> Result<Vec<u8>> {
        self.ensure_not_stopped()?;
        if window.window_id == 0 {
            return Err(CoreError::Tool(
                "window_id must be a positive CGWindowID".into(),
            ));
        }
        #[cfg(target_os = "macos")]
        {
            let target_w = window.width.round().max(1.0) as u32;
            let target_h = window.height.round().max(1.0) as u32;
            return macos_sck::capture_window_png(
                window.window_id,
                target_w,
                target_h,
                None,
                grid_step,
                click_marker,
            );
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (window, grid_step, click_marker);
            Err(CoreError::Tool("Window capture is only supported on macOS.".into()))
        }
    }

    pub fn capture_window_screenshot(&self, window: &WindowInfo) -> Result<(String, ScreenInfo)> {
        let bytes = self.capture_window_png_bytes_annotated(window, 100, None)?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        Ok((
            b64,
            ScreenInfo {
                logical_width: window.width.max(1.0),
                logical_height: window.height.max(1.0),
            },
        ))
    }

    pub fn capture_window_screenshot_by_id(&self, window_id: u32) -> Result<(String, WindowInfo)> {
        let win = self
            .resolve_target_window(Some(window_id), None, None)?
            .ok_or_else(|| CoreError::NotFound(format!("Window id {window_id} not found")))?;
        let (b64, _) = self.capture_window_screenshot(&win)?;
        Ok((b64, win))
    }

    /// Capture an isolated window and optionally crop to a logical sub-rectangle
    /// `(x, y, width, height)` inside that window via in-process ScreenCaptureKit.
    /// Overlays a fine 50px ruler grid labeled in ORIGINAL window-local coordinates.
    pub fn capture_window_region_screenshot(
        &self,
        window: &WindowInfo,
        crop_rect: Option<(f64, f64, f64, f64)>,
    ) -> Result<String> {
        self.ensure_not_stopped()?;
        if window.window_id == 0 {
            return Err(CoreError::Tool(
                "window_id must be a positive CGWindowID".into(),
            ));
        }
        #[cfg(target_os = "macos")]
        {
            let target_w = window.width.round().max(1.0) as u32;
            let target_h = window.height.round().max(1.0) as u32;
            let clamped = if let Some((rx, ry, rw, rh)) = crop_rect {
                let Some((cx, cy, cw, ch)) =
                    compute_clamped_crop_rect(target_w, target_h, rx, ry, rw, rh)
                else {
                    return Err(CoreError::Tool(
                        "invalid crop_rect coordinates for window region screenshot".into(),
                    ));
                };
                Some((cx as f64, cy as f64, cw as f64, ch as f64))
            } else {
                None
            };
            let grid_step = if clamped.is_some() { 50 } else { 100 };
            let bytes = macos_sck::capture_window_png(
                window.window_id,
                target_w,
                target_h,
                clamped,
                grid_step,
                None,
            )?;
            return Ok(base64::engine::general_purpose::STANDARD.encode(bytes));
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (window, crop_rect);
            Err(CoreError::Tool("Window capture is only supported on macOS.".into()))
        }
    }

    fn capture_screenshot_for_target(
        &self,
        target_window: Option<&WindowInfo>,
    ) -> Result<(String, ScreenInfo)> {
        self.capture_screenshot_for_target_annotated(target_window, 100, None)
    }

    fn capture_screenshot_for_target_annotated(
        &self,
        target_window: Option<&WindowInfo>,
        grid_step: i32,
        click_marker: Option<(f64, f64)>,
    ) -> Result<(String, ScreenInfo)> {
        if let Some(win) = target_window {
            let bytes = self.capture_window_png_bytes_annotated(win, grid_step, click_marker)?;
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            Ok((
                b64,
                ScreenInfo {
                    logical_width: win.width.max(1.0),
                    logical_height: win.height.max(1.0),
                },
            ))
        } else {
            self.capture_screenshot_annotated(grid_step, click_marker)
        }
    }

    fn capture_screenshot_for_target_with_hash(
        &self,
        target_window: Option<&WindowInfo>,
    ) -> Result<(String, ScreenInfo, Option<u64>)> {
        self.capture_screenshot_for_target_with_hash_annotated(target_window, 100, None)
    }

    fn capture_screenshot_for_target_with_hash_annotated(
        &self,
        target_window: Option<&WindowInfo>,
        grid_step: i32,
        click_marker: Option<(f64, f64)>,
    ) -> Result<(String, ScreenInfo, Option<u64>)> {
        if let Some(win) = target_window {
            let bytes = self.capture_window_png_bytes_annotated(win, grid_step, click_marker)?;
            let hash = fnv1a_hash(&bytes);
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            Ok((
                b64,
                ScreenInfo {
                    logical_width: win.width.max(1.0),
                    logical_height: win.height.max(1.0),
                },
                Some(hash),
            ))
        } else {
            let (b64, info) = self.capture_screenshot_annotated(grid_step, click_marker)?;
            Ok((b64, info, None))
        }
    }

    pub fn capture_screenshot_base64(&self) -> Result<String> {
        let (b64, _) = self.capture_screenshot()?;
        Ok(b64)
    }

    #[cfg(target_os = "macos")]
    fn activate_and_wait_unoccluded(
        &self,
        window_id: u32,
        pid: i32,
        local_x: f64,
        local_y: f64,
    ) -> Result<(f64, f64)> {
        macos_ax::bring_to_front_window(pid, Some(window_id));
        for _ in 0..10 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            if let Ok(Some(refreshed)) = self.resolve_target_window(Some(window_id), None, None) {
                let (gx, gy) = translate_point(local_x, local_y, Some(&refreshed));
                if refreshed.onscreen && !macos_cg::is_point_occluded(window_id, gx, gy) {
                    return Ok((gx, gy));
                }
            }
        }
        // Final retry via `open` / AppKit activation if System Events took longer across Spaces
        if let Ok(Some(refreshed)) = self.resolve_target_window(Some(window_id), None, None) {
            let (gx, gy) = translate_point(local_x, local_y, Some(&refreshed));
            if refreshed.onscreen && !macos_cg::is_point_occluded(window_id, gx, gy) {
                return Ok((gx, gy));
            }
            return Err(CoreError::Tool(format!(
                "Window #{} ('{}') is still occluded or on another Space after activation — refusing to send a blind HID click to the wrong window. Bring '{}' onto the current desktop or unminimize it first.",
                refreshed.window_id, refreshed.app_name, refreshed.app_name
            )));
        }
        Err(CoreError::NotFound(format!(
            "Window #{window_id} disappeared during activation."
        )))
    }

    #[cfg(target_os = "macos")]
    fn ensure_window_active_for_keyboard(&self, pid: i32, window: Option<&WindowInfo>) {
        macos_ax::bring_to_front_window(pid, window.map(|w| w.window_id));
        if let Some(w) = window {
            for _ in 0..3 {
                std::thread::sleep(std::time::Duration::from_millis(35));
                if let Ok(Some(refreshed)) =
                    self.resolve_target_window(Some(w.window_id), None, None)
                {
                    let cx = refreshed.x + refreshed.width * 0.5;
                    let cy = refreshed.y + refreshed.height * 0.5;
                    if refreshed.onscreen
                        && !macos_cg::is_point_occluded(refreshed.window_id, cx, cy)
                    {
                        std::thread::sleep(std::time::Duration::from_millis(50));
                        return;
                    }
                }
            }
        } else {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }

    pub fn execute_action(&self, input: ComputerActionInput<'_>) -> Result<ComputerActionResult> {
        self.ensure_not_stopped()?;
        let t_start = Instant::now();
        let mode = input.execution_mode;
        let is_dry_run = mode == ComputerUseMode::DryRun;
        let is_background = mode == ComputerUseMode::Background;
        let mode_str = mode.to_string();

        // Pre-check Accessibility trust before any real mutating OS input so macOS
        // never silently drops CGEventPost clicks/keys into /dev/null while returning Ok.
        #[cfg(target_os = "macos")]
        if !is_dry_run
            && matches!(
                input.action,
                "left_click"
                    | "click"
                    | "double_click"
                    | "right_click"
                    | "drag"
                    | "type_text"
                    | "key_press"
                    | "scroll"
                    | "ax_press"
                    | "ax_set_value"
            )
            && !macos_ax::is_trusted()
        {
            return Err(CoreError::Permission(self.accessibility_denied_message()));
        }

        // Resolve optional isolated target window once per action so screenshot + input
        // stay locked to that exact CGWindowID (desktop/Space independent).
        let target_win = match input.action {
            "list_windows" | "inspect_ax_tree" | "hide_cursor" => None,
            "ax_press" | "ax_set_value" | "find_element" | "send_to_back" => {
                self.resolve_target_window(input.window_id, input.app_name, input.target_pid)?
            }
            _ => self.resolve_target_window(
                input.window_id,
                input.app_name,
                if matches!(input.action, "screenshot" | "inspect_region") {
                    input.target_pid
                } else {
                    None
                },
            )?,
        };

        let effective_pid = target_win
            .as_ref()
            .map(|w| w.pid)
            .or_else(|| input.target_pid.filter(|&p| p > 0));
        let effective_wid = target_win.as_ref().map(|w| w.window_id);

        match input.action {
            "screenshot" => {
                let t_obs = Instant::now();
                let (b64, info) = self.capture_screenshot_for_target(target_win.as_ref())?;
                if let Some(ref w) = target_win {
                    self.record_observed_window(w, true);
                }
                let obs_ms = t_obs.elapsed().as_millis() as u64;
                let msg = if let Some(ref w) = target_win {
                    let vis = if w.onscreen {
                        "onscreen"
                    } else {
                        "background/other-Space"
                    };
                    format!(
                        "Captured isolated window #{} ('{}' — '{}', {}, {}x{} logical points at screen origin {},{}, {}ms). A 100px 1:1 coordinate ruler grid is overlaid directly on this image — read exact window-local (x, y) coordinates off the ruler labels (0..{}, 0..{}) and pass them with window_id={}. For tiny icons/buttons, call `inspect_region` for a zoomed 50px ruler.",
                        w.window_id,
                        w.app_name,
                        w.title,
                        vis,
                        info.logical_width as u32,
                        info.logical_height as u32,
                        w.x as i32,
                        w.y as i32,
                        obs_ms,
                        info.logical_width as u32,
                        info.logical_height as u32,
                        w.window_id
                    )
                } else {
                    format!(
                        "Captured full macOS display ({}x{} logical points, {}ms) with a 100px 1:1 coordinate ruler grid. Tip: pass `window_id` or `app_name` (from `list_windows`) to capture a single window cleanly.",
                        info.logical_width as u32, info.logical_height as u32, obs_ms
                    )
                };
                Ok(ComputerActionResult {
                    message: msg,
                    screenshot_base64: Some(b64),
                    cursor: None,
                    via: "observe".into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: 0,
                        verify_ms: 0,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "inspect_region" => {
                let rx = input
                    .x
                    .ok_or_else(|| CoreError::Tool("x coordinate required for inspect_region".into()))?;
                let ry = input
                    .y
                    .ok_or_else(|| CoreError::Tool("y coordinate required for inspect_region".into()))?;
                let rw = input.width.unwrap_or(280.0).clamp(32.0, 2400.0);
                let rh = input.height.unwrap_or(180.0).clamp(32.0, 1800.0);
                let t_obs = Instant::now();
                let b64 = if let Some(ref w) = target_win {
                    let s = self.capture_window_region_screenshot(w, Some((rx, ry, rw, rh)))?;
                    self.record_observed_window(w, true);
                    s
                } else {
                    // Fallback: capture full screenshot and return it if no target window resolved
                    let (full_b64, _) = self.capture_screenshot_for_target(None)?;
                    full_b64
                };
                let obs_ms = t_obs.elapsed().as_millis() as u64;
                let (gx, gy) = translate_point(rx + rw * 0.5, ry + rh * 0.5, target_win.as_ref());
                let show_overlay = target_win.as_ref().map(|w| w.onscreen).unwrap_or(true);
                Ok(ComputerActionResult {
                    message: format!(
                        "Zoom-inspected region ({rx:.0}, {ry:.0}, {rw:.0}x{rh:.0}) in {}ms. The overlaid 50px ruler grid is ALREADY labeled in original window-local coordinates — pass the exact (x, y) numbers shown on the ruler directly to left_click/double_click without adding any offset.",
                        obs_ms
                    ),
                    screenshot_base64: Some(b64),
                    cursor: show_overlay.then(|| CursorEvent {
                        x: gx,
                        y: gy,
                        action: "inspect".into(),
                        label: "Inspecting".into(),
                        visible: true,
                        state: "thinking".into(),
                        mode: mode_str.clone(),
                        via: Some("inspect".into()),
                        latency_ms: Some(obs_ms),
                    }),
                    via: "inspect".into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: 0,
                        verify_ms: 0,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "find_element" => {
                let pid = effective_pid.ok_or_else(|| {
                    CoreError::Tool(
                        "target_pid, window_id, or app_name required for find_element".into(),
                    )
                })?;
                let query = input.query.or(input.text).unwrap_or("").trim();
                let role_filter = input.role.map(str::trim).filter(|s| !s.is_empty());
                let t_obs = Instant::now();
                #[cfg(target_os = "macos")]
                let found = macos_ax::find_elements(
                    pid,
                    query,
                    role_filter,
                    target_win.as_ref(),
                    16,
                );
                #[cfg(not(target_os = "macos"))]
                let found: Vec<AxFoundElement> = Vec::new();
                let obs_ms = t_obs.elapsed().as_millis() as u64;
                let total_ms = t_start.elapsed().as_millis() as u64;
                let note = if found.is_empty() {
                    Some(
                        "No native macOS AX elements matched. This app is likely Electron/Flutter/Chromium/Web-based (e.g. 如流, QQMusic, WeChat, Chrome) where macOS drops pure background input. Use visual coordinates from `screenshot` with `left_click` / `type_text` / `key_press` — Orrery will automatically bring the app to front for input, and you can call `action: \"send_to_back\"` afterwards to tuck it back into the background.",
                    )
                } else {
                    None
                };
                Ok(ComputerActionResult {
                    message: serde_json::to_string_pretty(&json!({
                        "query": query,
                        "role": role_filter,
                        "pid": pid,
                        "window_id": effective_wid,
                        "elapsed_ms": obs_ms,
                        "matches": found,
                        "note": note,
                    }))?,
                    screenshot_base64: None,
                    cursor: None,
                    via: "ax-find".into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: 0,
                        verify_ms: 0,
                        total_ms,
                    },
                })
            }
            "list_windows" => {
                let t_obs = Instant::now();
                let wins = self.list_windows()?;
                let obs_ms = t_obs.elapsed().as_millis() as u64;
                Ok(ComputerActionResult {
                    message: serde_json::to_string_pretty(&wins)?,
                    screenshot_base64: None,
                    cursor: None,
                    via: "observe".into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: 0,
                        verify_ms: 0,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "inspect_ax_tree" => {
                let t_obs = Instant::now();
                let pid = effective_pid
                    .ok_or_else(|| CoreError::Tool("target_pid required for inspect_ax_tree".into()))?;
                let nodes = self.inspect_ui_tree(pid, 120)?;
                let obs_ms = t_obs.elapsed().as_millis() as u64;
                Ok(ComputerActionResult {
                    message: serde_json::to_string_pretty(&nodes)?,
                    screenshot_base64: None,
                    cursor: None,
                    via: "ax-tree".into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: 0,
                        verify_ms: 0,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "ax_press" => {
                let pid = effective_pid
                    .ok_or_else(|| CoreError::Tool("target_pid required for ax_press".into()))?;
                let path = input
                    .ax_path
                    .ok_or_else(|| CoreError::Tool("ax_path required for ax_press".into()))?;
                if is_dry_run {
                    let (b64, _) = self.capture_screenshot_for_target(target_win.as_ref())?;
                    let total_ms = t_start.elapsed().as_millis() as u64;
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would perform AXPress on PID {pid} element '{path}'. No OS input posted."
                        ),
                        screenshot_base64: Some(b64),
                        cursor: input.x.zip(input.y).map(|(cx, cy)| {
                            let (gx, gy) = translate_point(cx, cy, target_win.as_ref());
                            CursorEvent {
                                x: gx,
                                y: gy,
                                action: "left_click".into(),
                                label: "预演 · AXPress".into(),
                                visible: true,
                                state: "working".into(),
                                mode: mode_str.clone(),
                                via: Some("dry-run".into()),
                                latency_ms: Some(total_ms),
                            }
                        }),
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            observe_ms: 0,
                            dispatch_ms: 0,
                            verify_ms: total_ms,
                            total_ms,
                        },
                    });
                }
                let t_disp = Instant::now();
                #[cfg(target_os = "macos")]
                {
                    macos_ax::perform_press(pid, path)?;
                }
                let disp_ms = t_disp.elapsed().as_millis() as u64;
                std::thread::sleep(std::time::Duration::from_millis(120));
                let t_ver = Instant::now();
                let (b64, _) = self.capture_screenshot_for_target(target_win.as_ref())?;
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                let total_ms = t_start.elapsed().as_millis() as u64;
                Ok(ComputerActionResult {
                    message: format!(
                        "Performed zero-conflict AXPress on PID {pid} element '{path}' in {disp_ms}ms (user cursor untouched)."
                    ),
                    screenshot_base64: Some(b64),
                    cursor: input.x.zip(input.y).map(|(cx, cy)| {
                        let (gx, gy) = translate_point(cx, cy, target_win.as_ref());
                        CursorEvent {
                            x: gx,
                            y: gy,
                            action: "left_click".into(),
                            label: "AXPress".into(),
                            visible: true,
                            state: "working".into(),
                            mode: mode_str.clone(),
                            via: Some("ax-press".into()),
                            latency_ms: Some(disp_ms),
                        }
                    }),
                    via: "ax-press".into(),
                    timing: ActionTimingMs {
                        observe_ms: 0,
                        dispatch_ms: disp_ms,
                        verify_ms: ver_ms,
                        total_ms,
                    },
                })
            }
            "ax_set_value" => {
                let pid = effective_pid
                    .ok_or_else(|| CoreError::Tool("target_pid required for ax_set_value".into()))?;
                let path = input
                    .ax_path
                    .ok_or_else(|| CoreError::Tool("ax_path required for ax_set_value".into()))?;
                let txt = input
                    .text
                    .ok_or_else(|| CoreError::Tool("text required for ax_set_value".into()))?;
                if is_dry_run {
                    let (b64, _) = self.capture_screenshot_for_target(target_win.as_ref())?;
                    let total_ms = t_start.elapsed().as_millis() as u64;
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would set AXValue ({} chars) on PID {pid} element '{path}'. No OS input posted.",
                            txt.chars().count()
                        ),
                        screenshot_base64: Some(b64),
                        cursor: None,
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            observe_ms: 0,
                            dispatch_ms: 0,
                            verify_ms: total_ms,
                            total_ms,
                        },
                    });
                }
                let t_disp = Instant::now();
                #[cfg(target_os = "macos")]
                {
                    macos_ax::set_value(pid, path, txt)?;
                }
                let disp_ms = t_disp.elapsed().as_millis() as u64;
                std::thread::sleep(std::time::Duration::from_millis(100));
                let t_ver = Instant::now();
                let (b64, _) = self.capture_screenshot_for_target(target_win.as_ref())?;
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                Ok(ComputerActionResult {
                    message: format!(
                        "Set AXValue on PID {pid} element '{path}' in {disp_ms}ms without stealing keyboard focus."
                    ),
                    screenshot_base64: Some(b64),
                    cursor: None,
                    via: "ax-value".into(),
                    timing: ActionTimingMs {
                        observe_ms: 0,
                        dispatch_ms: disp_ms,
                        verify_ms: ver_ms,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "move_cursor" | "move" => {
                let cx = input.x.unwrap_or(0.0);
                let cy = input.y.unwrap_or(0.0);
                if !cx.is_finite() || !cy.is_finite() {
                    return Err(CoreError::Tool(
                        "x and y coordinates must be finite numbers".into(),
                    ));
                }
                let (gx, gy) = translate_point(cx, cy, target_win.as_ref());
                let show_overlay = target_win.as_ref().map(|w| w.onscreen).unwrap_or(true);
                let total_ms = t_start.elapsed().as_millis() as u64;
                Ok(ComputerActionResult {
                    message: format!("Moved virtual AI cursor to ({gx:.0}, {gy:.0})"),
                    screenshot_base64: None,
                    cursor: show_overlay.then(|| CursorEvent {
                        x: gx,
                        y: gy,
                        action: "move".into(),
                        label: if is_dry_run { "预演 · 定位" } else { "Moving" }.into(),
                        visible: true,
                        state: "working".into(),
                        mode: mode_str.clone(),
                        via: Some(if is_dry_run { "dry-run" } else { "virtual" }.into()),
                        latency_ms: Some(total_ms),
                    }),
                    via: if is_dry_run { "dry-run" } else { "virtual" }.into(),
                    timing: ActionTimingMs {
                        total_ms,
                        ..Default::default()
                    },
                })
            }
            "left_click" | "click" | "double_click" | "right_click" => {
                let raw_cx = input
                    .x
                    .ok_or_else(|| CoreError::Tool("x coordinate required".into()))?;
                let raw_cy = input
                    .y
                    .ok_or_else(|| CoreError::Tool("y coordinate required".into()))?;
                let (cx, cy) = self.validate_and_resolve_window_point(
                    raw_cx,
                    raw_cy,
                    input.relative,
                    target_win.as_ref(),
                )?;
                let canonical = if input.action == "click" {
                    "left_click"
                } else {
                    input.action
                };
                let (mut gx, mut gy) = translate_point(cx, cy, target_win.as_ref());
                let show_overlay = target_win.as_ref().map(|w| w.onscreen).unwrap_or(true);
                if is_dry_run {
                    let (b64, info) = self.capture_screenshot_for_target_annotated(
                        target_win.as_ref(),
                        100,
                        Some((cx, cy)),
                    )?;
                    let total_ms = t_start.elapsed().as_millis() as u64;
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would perform {canonical} at ({cx:.0}, {cy:.0}) ({}x{} -> screen ({gx:.0},{gy:.0})). No OS input posted.",
                            info.logical_width as u32, info.logical_height as u32
                        ),
                        screenshot_base64: Some(b64),
                        cursor: show_overlay.then(|| CursorEvent {
                            x: gx,
                            y: gy,
                            action: canonical.into(),
                            label: format!("预演 · {canonical}"),
                            visible: true,
                            state: "working".into(),
                            mode: mode_str.clone(),
                            via: Some("dry-run".into()),
                            latency_ms: Some(total_ms),
                        }),
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            observe_ms: total_ms,
                            dispatch_ms: 0,
                            verify_ms: 0,
                            total_ms,
                        },
                    });
                }

                let obs_ms = 0u64;
                let before_hash: Option<u64> = None;
                let t_disp = Instant::now();
                let mut delivery_method = "hid_click";
                let mut raised_for_non_ax = false;
                #[cfg(target_os = "macos")]
                {
                    // Tier 1: Zero-interference background AX hit-test at visual (gx, gy).
                    // Works silently behind occluding windows on native AppKit controls with
                    // ZERO focus change and ZERO mouse cursor movement.
                    let ax_handled = if canonical == "left_click"
                        && (is_background || input.prefer_non_conflicting)
                        && let Some(pid) = effective_pid
                    {
                        macos_ax::hit_click_at_position(pid, gx, gy)
                    } else {
                        None
                    };
                    if let Some(method) = ax_handled {
                        delivery_method = method;
                    } else if is_background && let Some(pid) = effective_pid {
                        // Tier 2 in Background mode (non-AX surfaces: Electron / Chrome / 如流 / QQMusic / Canvas):
                        // - If the target point is unoccluded, deliver a real HID click and immediately
                        //   restore the user's real mouse cursor (`hid_click_preserved`).
                        // - If occluded, macOS drops `CGEventPostToPid` mouse clicks on non-AX canvases,
                        //   so cleanly raise-click-restore (`hid_click_raised`) to guarantee 100% click delivery.
                        let occluded = target_win
                            .as_ref()
                            .is_some_and(|w| !w.onscreen || macos_cg::is_point_occluded(w.window_id, gx, gy));
                        if !occluded {
                            macos_cg::click(gx, gy, canonical, None, effective_wid, true);
                            delivery_method = "hid_click_preserved";
                        } else if let Some(ref w) = target_win {
                            let unoccluded = self.activate_and_wait_unoccluded(
                                w.window_id,
                                w.pid,
                                cx,
                                cy,
                            )?;
                            (gx, gy) = unoccluded;
                            macos_cg::click(gx, gy, canonical, None, effective_wid, true);
                            delivery_method = "hid_click_raised";
                            raised_for_non_ax = true;
                        } else {
                            macos_cg::click(gx, gy, canonical, Some(pid), effective_wid, true);
                            delivery_method = "pid-events";
                        }
                    } else {
                        // Drive mode (or full-desktop target): deliver a real HID click;
                        // raise target window if occluded.
                        if let Some(ref w) = target_win {
                            let occluded =
                                !w.onscreen || macos_cg::is_point_occluded(w.window_id, gx, gy);
                            if occluded {
                                let unoccluded = self.activate_and_wait_unoccluded(
                                    w.window_id,
                                    w.pid,
                                    cx,
                                    cy,
                                )?;
                                (gx, gy) = unoccluded;
                                delivery_method = "hid_click_raised";
                            }
                        }
                        macos_cg::click(
                            gx,
                            gy,
                            canonical,
                            None,
                            effective_wid,
                            mode != ComputerUseMode::Drive,
                        );
                    }
                }
                let disp_ms = t_disp.elapsed().as_millis() as u64;
                std::thread::sleep(std::time::Duration::from_millis(160));
                let t_ver = Instant::now();
                let (b64_opt, info_dims, after_hash, verify_note) =
                    match self.capture_screenshot_for_target_with_hash_annotated(
                        target_win.as_ref(),
                        100,
                        Some((cx, cy)),
                    ) {
                        Ok((b64, info, hash)) => (
                            Some(b64),
                            (info.logical_width as u32, info.logical_height as u32),
                            hash,
                            if raised_for_non_ax {
                                " (Non-AX app temporarily brought to front for reliable click; call action='send_to_back' when finished.) Red crosshair ⊕ marks the exact clicked coordinate on the screenshot — verify alignment and adjust if off-target."
                            } else {
                                " Red crosshair ⊕ marks the exact clicked coordinate on the screenshot — verify alignment and adjust if off-target."
                            },
                        ),
                        Err(_) => (
                            None,
                            target_win
                                .as_ref()
                                .map(|w| (w.width as u32, w.height as u32))
                                .unwrap_or((0, 0)),
                            None,
                            " (Verification screenshot skipped: Screen Recording permission not active in this process yet — click 重启生效 after granting.)",
                        ),
                    };
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                let changed_suffix = format_screen_changed_suffix(before_hash, after_hash);
                let target_desc = if let Some(ref w) = target_win {
                    format!(
                        " inside isolated window #{} ('{}', local ({cx:.0},{cy:.0}) -> screen ({gx:.0},{gy:.0}), PID {}, via {delivery_method}, {disp_ms}ms)",
                        w.window_id, w.app_name, w.pid
                    )
                } else if let Some(p) = effective_pid {
                    format!(" targeting PID {p} (via {delivery_method}, {disp_ms}ms)")
                } else {
                    format!(" (via {delivery_method}, {disp_ms}ms)")
                };
                Ok(ComputerActionResult {
                    message: format!(
                        "Performed {canonical} at ({cx:.0}, {cy:.0}) ({}x{}){target_desc}.{changed_suffix}{verify_note}",
                        info_dims.0,
                        info_dims.1,
                    ),
                    screenshot_base64: b64_opt,
                    cursor: show_overlay.then(|| CursorEvent {
                        x: gx,
                        y: gy,
                        action: canonical.into(),
                        label: match canonical {
                            "double_click" => "Double Click",
                            "right_click" => "Right Click",
                            _ => "Click",
                        }
                        .into(),
                        visible: true,
                        state: "working".into(),
                        mode: mode_str.clone(),
                        via: Some(delivery_method.into()),
                        latency_ms: Some(disp_ms),
                    }),
                    via: delivery_method.into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: disp_ms,
                        verify_ms: ver_ms,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "drag" => {
                let raw_fx = input
                    .from_x
                    .ok_or_else(|| CoreError::Tool("from_x coordinate required for drag".into()))?;
                let raw_fy = input
                    .from_y
                    .ok_or_else(|| CoreError::Tool("from_y coordinate required for drag".into()))?;
                let raw_tx = input
                    .x
                    .ok_or_else(|| CoreError::Tool("x coordinate required for drag".into()))?;
                let raw_ty = input
                    .y
                    .ok_or_else(|| CoreError::Tool("y coordinate required for drag".into()))?;
                let (fx, fy) = self.validate_and_resolve_window_point(
                    raw_fx,
                    raw_fy,
                    input.relative,
                    target_win.as_ref(),
                )?;
                let (tx, ty) = self.validate_and_resolve_window_point(
                    raw_tx,
                    raw_ty,
                    input.relative,
                    target_win.as_ref(),
                )?;
                let (mut gfx, mut gfy) = translate_point(fx, fy, target_win.as_ref());
                let (mut gtx, mut gty) = translate_point(tx, ty, target_win.as_ref());
                let show_overlay = target_win.as_ref().map(|w| w.onscreen).unwrap_or(true);
                if is_dry_run {
                    let (b64, info) = self.capture_screenshot_for_target_annotated(
                        target_win.as_ref(),
                        100,
                        Some((tx, ty)),
                    )?;
                    let total_ms = t_start.elapsed().as_millis() as u64;
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would drag from ({fx:.0}, {fy:.0}) to ({tx:.0}, {ty:.0}) ({}x{}). No OS input posted.",
                            info.logical_width as u32, info.logical_height as u32
                        ),
                        screenshot_base64: Some(b64),
                        cursor: show_overlay.then(|| CursorEvent {
                            x: gtx,
                            y: gty,
                            action: "drag".into(),
                            label: "预演 · Drag".into(),
                            visible: true,
                            state: "working".into(),
                            mode: mode_str.clone(),
                            via: Some("dry-run".into()),
                            latency_ms: Some(total_ms),
                        }),
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            observe_ms: total_ms,
                            total_ms,
                            ..Default::default()
                        },
                    });
                }
                let t_obs = Instant::now();
                let before_hash = target_win
                    .as_ref()
                    .and_then(|w| self.capture_window_png_bytes(w).ok())
                    .map(|b| fnv1a_hash(&b));
                let obs_ms = t_obs.elapsed().as_millis() as u64;
                let t_disp = Instant::now();
                #[cfg(target_os = "macos")]
                {
                    if let Some(ref w) = target_win
                        && (!w.onscreen || macos_cg::is_point_occluded(w.window_id, gfx, gfy))
                    {
                        (gfx, gfy) =
                            self.activate_and_wait_unoccluded(w.window_id, w.pid, fx, fy)?;
                        if let Ok(Some(refreshed)) =
                            self.resolve_target_window(Some(w.window_id), None, None)
                        {
                            (gtx, gty) = translate_point(tx, ty, Some(&refreshed));
                        }
                    }
                    macos_cg::drag(
                        gfx,
                        gfy,
                        gtx,
                        gty,
                        None,
                        effective_wid,
                        mode != ComputerUseMode::Drive,
                    );
                }
                let disp_ms = t_disp.elapsed().as_millis() as u64;
                std::thread::sleep(std::time::Duration::from_millis(160));
                let t_ver = Instant::now();
                let (b64, info, after_hash) =
                    self.capture_screenshot_for_target_with_hash(target_win.as_ref())?;
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                let changed_suffix = format_screen_changed_suffix(before_hash, after_hash);
                Ok(ComputerActionResult {
                    message: format!(
                        "Dragged from ({fx:.0}, {fy:.0}) to ({tx:.0}, {ty:.0}) ({}x{}){}.{changed_suffix} Visually verify the returned screenshot.",
                        info.logical_width as u32,
                        info.logical_height as u32,
                        target_win
                            .as_ref()
                            .map(|w| format!(" in window #{} ('{}')", w.window_id, w.app_name))
                            .unwrap_or_default()
                    ),
                    screenshot_base64: Some(b64),
                    cursor: show_overlay.then(|| CursorEvent {
                        x: gtx,
                        y: gty,
                        action: "drag".into(),
                        label: "Drag".into(),
                        visible: true,
                        state: "working".into(),
                        mode: mode_str.clone(),
                        via: Some("hid-events".into()),
                        latency_ms: Some(disp_ms),
                    }),
                    via: "hid-events".into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: disp_ms,
                        verify_ms: ver_ms,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "wait" => {
                let ms = input.duration_ms.unwrap_or(800).clamp(100, 5000);
                std::thread::sleep(std::time::Duration::from_millis(ms));
                let t_ver = Instant::now();
                let (b64, info) = self.capture_screenshot_for_target(target_win.as_ref())?;
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                Ok(ComputerActionResult {
                    message: format!(
                        "Waited {ms}ms and captured fresh verification screenshot ({}x{} logical points{}).",
                        info.logical_width as u32,
                        info.logical_height as u32,
                        target_win
                            .as_ref()
                            .map(|w| format!(", window #{}", w.window_id))
                            .unwrap_or_default()
                    ),
                    screenshot_base64: Some(b64),
                    cursor: None,
                    via: "wait".into(),
                    timing: ActionTimingMs {
                        observe_ms: 0,
                        dispatch_ms: ms,
                        verify_ms: ver_ms,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "type_text" => {
                let txt = input
                    .text
                    .ok_or_else(|| CoreError::Tool("text required".into()))?;
                let show_overlay = target_win.as_ref().map(|w| w.onscreen).unwrap_or(true);
                if is_dry_run {
                    let (b64, _) = self.capture_screenshot_for_target(target_win.as_ref())?;
                    let total_ms = t_start.elapsed().as_millis() as u64;
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would type {} characters. No OS input posted.",
                            txt.chars().count()
                        ),
                        screenshot_base64: Some(b64),
                        cursor: show_overlay
                            .then(|| {
                                input
                                    .x
                                    .zip(input.y)
                                    .filter(|(cx, cy)| cx.is_finite() && cy.is_finite())
                                    .map(|(cx, cy)| {
                                        let (gx, gy) =
                                            translate_point(cx, cy, target_win.as_ref());
                                        CursorEvent {
                                            x: gx,
                                            y: gy,
                                            action: "type".into(),
                                            label: "预演 · 输入".into(),
                                            visible: true,
                                            state: "working".into(),
                                            mode: mode_str.clone(),
                                            via: Some("dry-run".into()),
                                            latency_ms: Some(total_ms),
                                        }
                                    })
                            })
                            .flatten(),
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            observe_ms: total_ms,
                            total_ms,
                            ..Default::default()
                        },
                    });
                }
                let obs_ms = 0u64;
                let before_hash: Option<u64> = None;
                let t_disp = Instant::now();
                let mut via = "hid-events";
                let mut bg_note = "";
                #[cfg(target_os = "macos")]
                {
                    let already_front = effective_pid
                        .is_some_and(|pid| macos_sck::frontmost_pid() == Some(pid));
                    // Native AppKit text fields accept silent background `pid-events` for ASCII
                    // without stealing focus; Electron/Chromium/如流/CJK clipboard paste require
                    // real HID delivery to the active foreground window.
                    let can_use_silent_pid = is_background
                        && !already_front
                        && txt.is_ascii()
                        && txt.chars().count() <= 16
                        && effective_pid.is_some_and(macos_ax::has_native_focused_text_input);
                    if can_use_silent_pid && let Some(pid) = effective_pid {
                        if let (Some(cx), Some(cy)) = (
                            input.x.filter(|v| v.is_finite()),
                            input.y.filter(|v| v.is_finite()),
                        ) {
                            let (gx, gy) = translate_point(cx, cy, target_win.as_ref());
                            macos_ax::hit_focus_text_at_position(pid, gx, gy);
                        }
                        macos_cg::type_unicode(txt, Some(pid));
                        via = "pid-events";
                    } else {
                        if let Some(pid) = effective_pid
                            && !already_front
                        {
                            self.ensure_window_active_for_keyboard(pid, target_win.as_ref());
                            if is_background {
                                bg_note = " (Raised non-AX/CJK target to front for reliable typing; call action='send_to_back' when finished to put it back into background.)";
                            }
                        }
                        if input.prefer_non_conflicting
                            && let (Some(pid), Some(cx), Some(cy)) = (
                                effective_pid,
                                input.x.filter(|v| v.is_finite()),
                                input.y.filter(|v| v.is_finite()),
                            )
                        {
                            let (gx, gy) = translate_point(cx, cy, target_win.as_ref());
                            macos_ax::hit_focus_text_at_position(pid, gx, gy);
                        }
                        macos_cg::type_unicode(txt, None);
                    }
                }
                let disp_ms = t_disp.elapsed().as_millis() as u64;
                std::thread::sleep(std::time::Duration::from_millis(100));
                let t_ver = Instant::now();
                let (b64_opt, after_hash) =
                    match self.capture_screenshot_for_target_with_hash(target_win.as_ref()) {
                        Ok((b64, _, hash)) => (Some(b64), hash),
                        Err(_) => (None, None),
                    };
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                let changed_suffix = format_screen_changed_suffix(before_hash, after_hash);
                Ok(ComputerActionResult {
                    message: format!(
                        "Typed {} characters{} (via {via}, {disp_ms}ms){changed_suffix}{bg_note}",
                        txt.chars().count(),
                        target_win
                            .as_ref()
                            .map(|w| format!(" into window #{} ('{}')", w.window_id, w.app_name))
                            .unwrap_or_default()
                    ),
                    screenshot_base64: b64_opt,
                    cursor: show_overlay
                        .then(|| {
                            input
                                .x
                                .zip(input.y)
                                .filter(|(cx, cy)| cx.is_finite() && cy.is_finite())
                                .map(|(cx, cy)| {
                                    let (gx, gy) = translate_point(cx, cy, target_win.as_ref());
                                    CursorEvent {
                                        x: gx,
                                        y: gy,
                                        action: "type".into(),
                                        label: "Typing".into(),
                                        visible: true,
                                        state: "working".into(),
                                        mode: mode_str.clone(),
                                        via: Some(via.into()),
                                        latency_ms: Some(disp_ms),
                                    }
                                })
                        })
                        .flatten(),
                    via: via.into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: disp_ms,
                        verify_ms: ver_ms,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "key_press" => {
                let k = input
                    .key
                    .ok_or_else(|| CoreError::Tool("key required".into()))?;
                let _ = parse_key_spec(k)?;
                if is_dry_run {
                    let (b64, _) = self.capture_screenshot_for_target(target_win.as_ref())?;
                    let total_ms = t_start.elapsed().as_millis() as u64;
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would press key '{k}'. No OS input posted."
                        ),
                        screenshot_base64: Some(b64),
                        cursor: None,
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            observe_ms: total_ms,
                            total_ms,
                            ..Default::default()
                        },
                    });
                }
                let obs_ms = 0u64;
                let before_hash: Option<u64> = None;
                let t_disp = Instant::now();
                let mut via = "hid-events";
                let mut bg_note = "";
                #[cfg(target_os = "macos")]
                {
                    let already_front = effective_pid
                        .is_some_and(|pid| macos_sck::frontmost_pid() == Some(pid));
                    let has_cmd_or_ctrl = k.to_ascii_lowercase().contains("cmd")
                        || k.to_ascii_lowercase().contains("command")
                        || k.to_ascii_lowercase().contains("ctrl")
                        || k.to_ascii_lowercase().contains("control");
                    let can_use_silent_pid = is_background
                        && !already_front
                        && !has_cmd_or_ctrl
                        && effective_pid.is_some_and(macos_ax::has_native_focused_text_input);
                    if can_use_silent_pid && let Some(pid) = effective_pid {
                        macos_cg::press_key(k, Some(pid))?;
                        via = "pid-events";
                    } else {
                        if let Some(pid) = effective_pid
                            && !already_front
                        {
                            self.ensure_window_active_for_keyboard(pid, target_win.as_ref());
                            if is_background {
                                bg_note = " (Raised target app to front for reliable key shortcut; call action='send_to_back' when finished to return it to background.)";
                            }
                        }
                        macos_cg::press_key(k, None)?;
                    }
                }
                let disp_ms = t_disp.elapsed().as_millis() as u64;
                std::thread::sleep(std::time::Duration::from_millis(100));
                let t_ver = Instant::now();
                let (b64_opt, after_hash) =
                    match self.capture_screenshot_for_target_with_hash(target_win.as_ref()) {
                        Ok((b64, _, hash)) => (Some(b64), hash),
                        Err(_) => (None, None),
                    };
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                let changed_suffix = format_screen_changed_suffix(before_hash, after_hash);
                Ok(ComputerActionResult {
                    message: format!(
                        "Pressed key '{k}'{} (via {via}, {disp_ms}ms){changed_suffix}{bg_note}",
                        target_win
                            .as_ref()
                            .map(|w| format!(" in window #{} ('{}')", w.window_id, w.app_name))
                            .unwrap_or_default()
                    ),
                    screenshot_base64: b64_opt,
                    cursor: None,
                    via: via.into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: disp_ms,
                        verify_ms: ver_ms,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "scroll" => {
                if let Some(cx) = input.x
                    && !cx.is_finite()
                {
                    return Err(CoreError::Tool("x coordinate must be finite".into()));
                }
                if let Some(cy) = input.y
                    && !cy.is_finite()
                {
                    return Err(CoreError::Tool("y coordinate must be finite".into()));
                }
                let dx = input.delta_x.unwrap_or(0);
                let dy = match (input.delta_y, input.delta_x) {
                    (Some(y), _) => y,
                    (None, Some(_)) => 0,
                    (None, None) => -3,
                };
                let mut translated_xy = input
                    .x
                    .zip(input.y)
                    .map(|(cx, cy)| translate_point(cx, cy, target_win.as_ref()));
                let show_overlay = target_win.as_ref().map(|w| w.onscreen).unwrap_or(true);
                if is_dry_run {
                    let (b64, _) = self.capture_screenshot_for_target(target_win.as_ref())?;
                    let total_ms = t_start.elapsed().as_millis() as u64;
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would scroll by (dx={dx}, dy={dy}). No OS input posted."
                        ),
                        screenshot_base64: Some(b64),
                        cursor: show_overlay
                            .then(|| {
                                translated_xy.map(|(gx, gy)| CursorEvent {
                                    x: gx,
                                    y: gy,
                                    action: "scroll".into(),
                                    label: "预演 · Scroll".into(),
                                    visible: true,
                                    state: "working".into(),
                                    mode: mode_str.clone(),
                                    via: Some("dry-run".into()),
                                    latency_ms: Some(total_ms),
                                })
                            })
                            .flatten(),
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            observe_ms: total_ms,
                            total_ms,
                            ..Default::default()
                        },
                    });
                }
                let t_obs = Instant::now();
                let before_hash = target_win
                    .as_ref()
                    .and_then(|w| self.capture_window_png_bytes(w).ok())
                    .map(|b| fnv1a_hash(&b));
                let obs_ms = t_obs.elapsed().as_millis() as u64;
                let t_disp = Instant::now();
                let mut via = "hid-events";
                #[cfg(target_os = "macos")]
                {
                    if is_background && let Some(pid) = effective_pid {
                        macos_cg::scroll(
                            translated_xy.map(|(gx, _)| gx),
                            translated_xy.map(|(_, gy)| gy),
                            dy,
                            dx,
                            Some(pid),
                            effective_wid,
                            true,
                        );
                        via = "pid-events";
                    } else {
                        if let Some(ref w) = target_win {
                            let (local_x, local_y) = input
                                .x
                                .zip(input.y)
                                .unwrap_or((w.width * 0.5, w.height * 0.5));
                            let (sx, sy) = translate_point(local_x, local_y, Some(w));
                            if !w.onscreen || macos_cg::is_point_occluded(w.window_id, sx, sy) {
                                let (gx, gy) = self.activate_and_wait_unoccluded(
                                    w.window_id,
                                    w.pid,
                                    local_x,
                                    local_y,
                                )?;
                                translated_xy = Some((gx, gy));
                            } else if translated_xy.is_none() {
                                translated_xy = Some((sx, sy));
                            }
                        }
                        macos_cg::scroll(
                            translated_xy.map(|(gx, _)| gx),
                            translated_xy.map(|(_, gy)| gy),
                            dy,
                            dx,
                            None,
                            effective_wid,
                            mode != ComputerUseMode::Drive,
                        );
                    }
                }
                let disp_ms = t_disp.elapsed().as_millis() as u64;
                std::thread::sleep(std::time::Duration::from_millis(100));
                let t_ver = Instant::now();
                let (b64, _, after_hash) =
                    self.capture_screenshot_for_target_with_hash(target_win.as_ref())?;
                let ver_ms = t_ver.elapsed().as_millis() as u64;
                let changed_suffix = format_screen_changed_suffix(before_hash, after_hash);
                let scroll_desc = if dx != 0 {
                    format!("Scrolled by (dx={dx}, dy={dy})")
                } else {
                    format!("Scrolled vertically by {dy}")
                };
                Ok(ComputerActionResult {
                    message: format!(
                        "{scroll_desc}{} (via {via}, {disp_ms}ms){changed_suffix}",
                        target_win
                            .as_ref()
                            .map(|w| format!(" in window #{} ('{}')", w.window_id, w.app_name))
                            .unwrap_or_default()
                    ),
                    screenshot_base64: Some(b64),
                    cursor: show_overlay
                        .then(|| {
                            translated_xy.map(|(gx, gy)| CursorEvent {
                                x: gx,
                                y: gy,
                                action: "scroll".into(),
                                label: "Scrolling".into(),
                                visible: true,
                                state: "working".into(),
                                mode: mode_str.clone(),
                                via: Some(via.into()),
                                latency_ms: Some(disp_ms),
                            })
                        })
                        .flatten(),
                    via: via.into(),
                    timing: ActionTimingMs {
                        observe_ms: obs_ms,
                        dispatch_ms: disp_ms,
                        verify_ms: ver_ms,
                        total_ms: t_start.elapsed().as_millis() as u64,
                    },
                })
            }
            "send_to_back" => {
                let pid = effective_pid.ok_or_else(|| {
                    CoreError::Tool(
                        "window_id, app_name, or target_pid required for send_to_back".into(),
                    )
                })?;
                let app_label = target_win
                    .as_ref()
                    .map(|w| w.app_name.clone())
                    .unwrap_or_else(|| format!("PID {pid}"));
                if is_dry_run {
                    return Ok(ComputerActionResult {
                        message: format!(
                            "[Dry-run] Would hide/send '{app_label}' (PID {pid}) to background. No OS action performed."
                        ),
                        screenshot_base64: None,
                        cursor: None,
                        via: "dry-run".into(),
                        timing: ActionTimingMs {
                            total_ms: t_start.elapsed().as_millis() as u64,
                            ..Default::default()
                        },
                    });
                }
                #[cfg(target_os = "macos")]
                let hidden = macos_sck::hide_pid(pid);
                #[cfg(not(target_os = "macos"))]
                let hidden = false;
                let total_ms = t_start.elapsed().as_millis() as u64;
                Ok(ComputerActionResult {
                    message: if hidden {
                        format!("Sent '{app_label}' (PID {pid}) back into the background cleanly ({total_ms}ms).")
                    } else {
                        format!("Requested hiding '{app_label}' (PID {pid}) ({total_ms}ms).")
                    },
                    screenshot_base64: None,
                    cursor: None,
                    via: "appkit-hide".into(),
                    timing: ActionTimingMs {
                        dispatch_ms: total_ms,
                        total_ms,
                        ..Default::default()
                    },
                })
            }
            "hide_cursor" => Ok(ComputerActionResult {
                message: "Hid virtual AI cursor overlay.".into(),
                screenshot_base64: None,
                cursor: Some(CursorEvent {
                    x: 0.0,
                    y: 0.0,
                    action: "idle".into(),
                    label: String::new(),
                    visible: false,
                    state: "idle".into(),
                    mode: mode_str,
                    via: None,
                    latency_ms: None,
                }),
                via: "virtual".into(),
                timing: ActionTimingMs {
                    total_ms: t_start.elapsed().as_millis() as u64,
                    ..Default::default()
                },
            }),
            other => Err(CoreError::Tool(format!(
                "Unsupported computer_use action '{other}'"
            ))),
        }
    }
}

fn translate_point(x: f64, y: f64, target_window: Option<&WindowInfo>) -> (f64, f64) {
    if let Some(win) = target_window {
        (win.x + x, win.y + y)
    } else {
        (x, y)
    }
}

fn fnv1a_hash(bytes: &[u8]) -> u64 {
    const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const FNV_PRIME: u64 = 0x0100_0000_01b3;
    let mut hash = FNV_OFFSET;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

fn format_screen_changed_suffix(before_hash: Option<u64>, after_hash: Option<u64>) -> String {
    match (before_hash, after_hash) {
        (Some(before), Some(after)) => format!(" [screen_changed={}]", before != after),
        _ => String::new(),
    }
}

#[allow(dead_code)]
fn read_png_dimensions(path: &std::path::Path) -> Option<(u32, u32)> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut header = [0u8; 24];
    file.read_exact(&mut header).ok()?;
    if header[..8] != [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]
        || &header[12..16] != b"IHDR"
    {
        return None;
    }
    let w = u32::from_be_bytes([header[16], header[17], header[18], header[19]]);
    let h = u32::from_be_bytes([header[20], header[21], header[22], header[23]]);
    (w > 0 && h > 0).then_some((w, h))
}

pub(crate) fn compute_clamped_crop_rect(
    target_w: u32,
    target_h: u32,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Option<(u32, u32, u32, u32)> {
    if target_w == 0
        || target_h == 0
        || !x.is_finite()
        || !y.is_finite()
        || !w.is_finite()
        || !h.is_finite()
    {
        return None;
    }
    let max_x = target_w.saturating_sub(1);
    let max_y = target_h.saturating_sub(1);
    let cx = (x.round().max(0.0) as u32).min(max_x);
    let cy = (y.round().max(0.0) as u32).min(max_y);
    let cw = (w.round().max(1.0) as u32).min(target_w - cx);
    let ch = (h.round().max(1.0) as u32).min(target_h - cy);
    Some((cx, cy, cw, ch))
}

pub(crate) fn is_native_pressable_ax_role(role: &str) -> bool {
    matches!(
        role,
        "AXButton"
            | "AXLink"
            | "AXMenuItem"
            | "AXCheckBox"
            | "AXRadioButton"
            | "AXPopUpButton"
            | "AXDisclosureTriangle"
            | "AXTab"
    )
}

pub(crate) fn is_self_pid(pid: i32) -> bool {
    pid > 0 && pid as u32 == std::process::id()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TextInputOp {
    Text(String),
    Return,
    Tab,
}

pub(crate) fn plan_text_segments(text: &str) -> Vec<TextInputOp> {
    let mut ops = Vec::new();
    let mut buf = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    let _ = chars.next();
                }
                if !buf.is_empty() {
                    ops.push(TextInputOp::Text(std::mem::take(&mut buf)));
                }
                ops.push(TextInputOp::Return);
            }
            '\n' => {
                if !buf.is_empty() {
                    ops.push(TextInputOp::Text(std::mem::take(&mut buf)));
                }
                ops.push(TextInputOp::Return);
            }
            '\t' => {
                if !buf.is_empty() {
                    ops.push(TextInputOp::Text(std::mem::take(&mut buf)));
                }
                ops.push(TextInputOp::Tab);
            }
            other => buf.push(other),
        }
    }
    if !buf.is_empty() {
        ops.push(TextInputOp::Text(buf));
    }
    ops
}

const FLAG_MASK_SHIFT: u64 = 0x0002_0000;
const FLAG_MASK_CONTROL: u64 = 0x0004_0000;
const FLAG_MASK_ALTERNATE: u64 = 0x0008_0000;
const FLAG_MASK_COMMAND: u64 = 0x0010_0000;

pub(crate) fn parse_key_spec(key_spec: &str) -> Result<(u16, u64)> {
    let trimmed = key_spec.trim();
    if trimmed.is_empty() {
        return Err(CoreError::Tool("key specification cannot be empty".into()));
    }
    let mut parts: Vec<String> = Vec::new();
    if trimmed == "+" {
        parts.push("+".to_string());
    } else if let Some(prefix) = trimmed.strip_suffix("++") {
        for p in prefix.split('+') {
            let t = p.trim().to_lowercase();
            if !t.is_empty() {
                parts.push(t);
            }
        }
        parts.push("+".to_string());
    } else {
        for p in trimmed.split('+') {
            let t = p.trim().to_lowercase();
            if !t.is_empty() {
                parts.push(t);
            }
        }
    }
    if parts.is_empty() {
        return Err(CoreError::Tool(format!("invalid key spec '{key_spec}'")));
    }
    let mut flags: u64 = 0;
    for modifier in &parts[..parts.len() - 1] {
        match modifier.as_str() {
            "cmd" | "command" | "meta" | "super" => flags |= FLAG_MASK_COMMAND,
            "shift" => flags |= FLAG_MASK_SHIFT,
            "ctrl" | "control" => flags |= FLAG_MASK_CONTROL,
            "alt" | "opt" | "option" => flags |= FLAG_MASK_ALTERNATE,
            other => {
                return Err(CoreError::Tool(format!(
                    "unsupported key modifier '{other}' in '{key_spec}'"
                )));
            }
        }
    }
    let base = parts.last().map(String::as_str).unwrap_or("");
    let keycode: u16 = match base {
        "a" => 0,
        "s" => 1,
        "d" => 2,
        "f" => 3,
        "h" => 4,
        "g" => 5,
        "z" => 6,
        "x" => 7,
        "c" => 8,
        "v" => 9,
        "b" => 11,
        "q" => 12,
        "w" => 13,
        "e" => 14,
        "r" => 15,
        "y" => 16,
        "t" => 17,
        "1" => 18,
        "!" => {
            flags |= FLAG_MASK_SHIFT;
            18
        }
        "2" => 19,
        "@" => {
            flags |= FLAG_MASK_SHIFT;
            19
        }
        "3" => 20,
        "#" => {
            flags |= FLAG_MASK_SHIFT;
            20
        }
        "4" => 21,
        "$" => {
            flags |= FLAG_MASK_SHIFT;
            21
        }
        "6" => 22,
        "^" => {
            flags |= FLAG_MASK_SHIFT;
            22
        }
        "5" => 23,
        "%" => {
            flags |= FLAG_MASK_SHIFT;
            23
        }
        "=" | "equal" => 24,
        "+" | "plus" => {
            flags |= FLAG_MASK_SHIFT;
            24
        }
        "9" => 25,
        "(" => {
            flags |= FLAG_MASK_SHIFT;
            25
        }
        "7" => 26,
        "&" => {
            flags |= FLAG_MASK_SHIFT;
            26
        }
        "-" | "minus" => 27,
        "_" => {
            flags |= FLAG_MASK_SHIFT;
            27
        }
        "8" => 28,
        "*" => {
            flags |= FLAG_MASK_SHIFT;
            28
        }
        "0" => 29,
        ")" => {
            flags |= FLAG_MASK_SHIFT;
            29
        }
        "]" => 30,
        "}" => {
            flags |= FLAG_MASK_SHIFT;
            30
        }
        "o" => 31,
        "u" => 32,
        "[" => 33,
        "{" => {
            flags |= FLAG_MASK_SHIFT;
            33
        }
        "i" => 34,
        "p" => 35,
        "return" | "enter" | "kp_enter" => 36,
        "l" => 37,
        "j" => 38,
        "'" => 39,
        "\"" => {
            flags |= FLAG_MASK_SHIFT;
            39
        }
        "k" => 40,
        ";" => 41,
        ":" => {
            flags |= FLAG_MASK_SHIFT;
            41
        }
        "\\" => 42,
        "|" => {
            flags |= FLAG_MASK_SHIFT;
            42
        }
        "," => 43,
        "<" => {
            flags |= FLAG_MASK_SHIFT;
            43
        }
        "/" => 44,
        "?" => {
            flags |= FLAG_MASK_SHIFT;
            44
        }
        "n" => 45,
        "m" => 46,
        "." => 47,
        ">" => {
            flags |= FLAG_MASK_SHIFT;
            47
        }
        "tab" => 48,
        "space" => 49,
        "`" => 50,
        "~" => {
            flags |= FLAG_MASK_SHIFT;
            50
        }
        "backspace" | "back_space" | "del" | "delete" => 51,
        "escape" | "esc" => 53,
        "cmd" | "command" | "meta" | "super" => 55,
        "shift" => 56,
        "alt" | "opt" | "option" => 58,
        "ctrl" | "control" => 59,
        "f5" => 96,
        "f6" => 97,
        "f7" => 98,
        "f3" => 99,
        "f8" => 100,
        "f9" => 101,
        "f11" => 103,
        "f10" => 109,
        "f12" => 111,
        "home" => 115,
        "pageup" | "page_up" => 116,
        "forwarddelete" | "forward_delete" => 117,
        "f4" => 118,
        "end" => 119,
        "f2" => 120,
        "pagedown" | "page_down" => 121,
        "f1" => 122,
        "left" | "arrowleft" => 123,
        "right" | "arrowright" => 124,
        "down" | "arrowdown" => 125,
        "up" | "arrowup" => 126,
        other => {
            return Err(CoreError::Tool(format!(
                "unsupported key '{other}' in '{key_spec}'"
            )));
        }
    };
    Ok((keycode, flags))
}

#[cfg(test)]
fn parse_windows_output(stdout: &str) -> Vec<WindowInfo> {
    let mut wins = Vec::new();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.split("||").collect();
        if parts.len() >= 7 {
            let n = parts.len();
            wins.push(WindowInfo {
                window_id: 0,
                pid: parts[0].trim().parse().unwrap_or(0),
                app_name: parts[1].trim().to_string(),
                title: parts[2..n - 4].join("||").trim().to_string(),
                x: parts[n - 4].trim().parse().unwrap_or(0.0),
                y: parts[n - 3].trim().parse().unwrap_or(0.0),
                width: parts[n - 2].trim().parse().unwrap_or(0.0),
                height: parts[n - 1].trim().parse().unwrap_or(0.0),
                onscreen: true,
            });
        }
    }
    wins
}

pub fn computer_use_tool_definitions() -> Vec<ToolDefinition> {
    vec![ToolDefinition {
        name: "computer_use".into(),
        description: "Observe and control macOS applications using VISUAL-FIRST grounding via native ScreenCaptureKit with overlaid 1:1 coordinate rulers & post-click crosshair feedback (Observe → Zoom Inspect if tiny → Act → Visual Verify). ALWAYS start with `list_windows` → `screenshot(window_id)`: every screenshot automatically includes a crisp 100px 1:1 coordinate ruler grid (`0, 100, 200...`) so you can read exact window-local (x, y) coordinates visually on ANY app (QQ音乐, 如流, 微信, Chrome, Electron, Qt, games) WITHOUT relying on AX trees. For small icons or dense rows, call `inspect_region(window_id, x, y, width, height)` to get a zoomed 50px ruler ALREADY labeled in window-local coordinates. Every `left_click`/`double_click`/`right_click` returns a verification screenshot with a bright red crosshair `⊕` at the exact clicked pixel so you can visually verify and correct any offset. (`find_element` is strictly optional for native macOS Finder/Notes/System Settings only — do NOT rely on AX trees for QQ音乐/如流/Electron/Qt/Web apps.) For non-AX apps that require foreground focus, Orrery automatically activates them for input; call `action: \"send_to_back\"` afterwards to tuck them back into background. Esc×2 stops immediately in every mode.".into(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["list_windows", "screenshot", "inspect_region", "find_element", "left_click", "double_click", "right_click", "drag", "type_text", "key_press", "scroll", "wait", "move_cursor", "hide_cursor", "send_to_back"]
                },
                "window_id": { "type": "integer", "description": "Preferred: CGWindowID from `list_windows` for desktop-independent isolated window capture & background input delivery. When set, x/y/from_x/from_y are window-local (0..width, 0..height)." },
                "app_name": { "type": "string", "description": "Optional app name or window title substring (e.g. 'Safari', 'Chrome', 'Notes') to auto-resolve a target window for isolated capture & background input." },
                "query": { "type": "string", "description": "Case-insensitive text/label query for `find_element` (e.g. 'Search', 'Send', '搜索') to obtain exact center_x/center_y." },
                "role": { "type": "string", "description": "Optional Accessibility role filter for `find_element` (e.g. 'AXButton', 'AXTextField', 'AXLink')." },
                "x": { "type": "number", "description": "Target X coordinate: window-local logical pixels (0..width) from the screenshot ruler by default, or normalized 0..999 when `relative: true`." },
                "y": { "type": "number", "description": "Target Y coordinate: window-local logical pixels (0..height) from the screenshot ruler by default, or normalized 0..999 when `relative: true`." },
                "relative": { "type": "boolean", "description": "Optional DSH-style normalized coordinate mode: when true, x/y (and from_x/from_y) are 0..999 thousandths of the target window width/height." },
                "width": { "type": "number", "description": "Crop width in logical points for `inspect_region` (default 280)" },
                "height": { "type": "number", "description": "Crop height in logical points for `inspect_region` (default 180)" },
                "from_x": { "type": "number", "description": "Starting logical X coordinate for `drag`" },
                "from_y": { "type": "number", "description": "Starting logical Y coordinate for `drag`" },
                "duration_ms": { "type": "integer", "description": "Wait duration in milliseconds for `wait` (100-5000)" },
                "text": { "type": "string", "description": "Unicode text to type via `type_text`" },
                "key": { "type": "string", "description": "Key combo e.g. Return, Escape, Tab, Backspace, Space, Cmd+C, Cmd+V, Cmd+L" },
                "delta_y": { "type": "integer", "description": "Vertical scroll wheel lines (negative = scroll down)" },
                "delta_x": { "type": "integer", "description": "Horizontal scroll wheel lines (positive = scroll left, negative = scroll right)" },
                "target_pid": { "type": "integer", "description": "Optional target app PID (auto-derived when window_id/app_name is provided)" }
            },
            "required": ["action"]
        }),
    }]
}

#[cfg(any(test, target_os = "macos"))]
fn is_valid_bundle_id(bundle_id: &str) -> bool {
    let trimmed = bundle_id.trim();
    !trimmed.is_empty()
        && trimmed.contains('.')
        && !trimmed.starts_with('.')
        && !trimmed.ends_with('.')
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

#[cfg(target_os = "macos")]
mod macos_sck {
    use super::CodeSignInfo;
    use cr_core::{CoreError, Result};
    use std::ffi::{c_char, CStr};

    unsafe extern "C" {
        fn orrery_frontmost_pid() -> i32;
        fn orrery_activate_pid(pid: i32) -> i32;
        fn orrery_hide_pid(pid: i32) -> i32;
        fn orrery_window_number_at_point(quartz_x: f64, quartz_y: f64) -> i64;
        fn orrery_sck_request_permission() -> i32;
        fn orrery_request_input_monitoring_prompt() -> i32;
        fn orrery_sck_is_verified_ok() -> i32;
        fn orrery_sck_probe_live() -> i32;
        fn orrery_request_accessibility_prompt() -> i32;
        fn orrery_codesign_info(
            out_is_adhoc: *mut i32,
            out_is_app_bundle: *mut i32,
            bundle_id_buf: *mut c_char,
            bundle_id_len: usize,
            app_path_buf: *mut c_char,
            app_path_len: usize,
        );
        fn orrery_sck_free_buf(ptr: *mut u8);
        fn orrery_sck_capture_display(
            target_w: u32,
            target_h: u32,
            grid_step: i32,
            click_x: f64,
            click_y: f64,
            out_ptr: *mut *mut u8,
            out_len: *mut usize,
            err_buf: *mut c_char,
            err_len: usize,
        ) -> i32;
        fn orrery_sck_capture_window(
            window_id: u32,
            target_w: u32,
            target_h: u32,
            crop_x: f64,
            crop_y: f64,
            crop_w: f64,
            crop_h: f64,
            grid_step: i32,
            click_x: f64,
            click_y: f64,
            out_ptr: *mut *mut u8,
            out_len: *mut usize,
            err_buf: *mut c_char,
            err_len: usize,
        ) -> i32;
    }

    pub fn frontmost_pid() -> Option<i32> {
        let p = unsafe { orrery_frontmost_pid() };
        (p > 0).then_some(p)
    }

    pub fn activate_pid(pid: i32) -> bool {
        pid > 0 && unsafe { orrery_activate_pid(pid) } == 0
    }

    pub fn hide_pid(pid: i32) -> bool {
        pid > 0 && unsafe { orrery_hide_pid(pid) } == 0
    }

    pub fn window_number_at_point(quartz_x: f64, quartz_y: f64) -> Option<u32> {
        let wn = unsafe { orrery_window_number_at_point(quartz_x, quartz_y) };
        (wn > 0).then_some(wn as u32)
    }

    pub fn request_screen_recording_prompt() -> bool {
        unsafe { orrery_sck_request_permission() != 0 }
    }

    pub fn request_input_monitoring_prompt() -> bool {
        unsafe { orrery_request_input_monitoring_prompt() != 0 }
    }

    pub fn is_verified_ok() -> bool {
        unsafe { orrery_sck_is_verified_ok() != 0 }
    }

    pub fn probe_live() -> bool {
        unsafe { orrery_sck_probe_live() != 0 }
    }

    pub fn request_accessibility_prompt() -> bool {
        unsafe { orrery_request_accessibility_prompt() != 0 }
    }

    pub fn codesign_info() -> CodeSignInfo {
        let mut is_adhoc: i32 = 1;
        let mut is_app_bundle: i32 = 0;
        let mut bid_buf = vec![0u8; 256];
        let mut path_buf = vec![0u8; 1024];
        unsafe {
            orrery_codesign_info(
                &mut is_adhoc,
                &mut is_app_bundle,
                bid_buf.as_mut_ptr().cast::<c_char>(),
                bid_buf.len(),
                path_buf.as_mut_ptr().cast::<c_char>(),
                path_buf.len(),
            );
        }
        CodeSignInfo {
            adhoc_signed: is_adhoc != 0,
            is_app_bundle: is_app_bundle != 0,
            bundle_id: read_c_err(&bid_buf),
            app_path: read_c_err(&path_buf),
        }
    }

    fn read_c_err(buf: &[u8]) -> String {
        unsafe { CStr::from_ptr(buf.as_ptr().cast::<c_char>()) }
            .to_string_lossy()
            .trim()
            .to_string()
    }

    pub fn capture_display_png(
        target_w: u32,
        target_h: u32,
        grid_step: i32,
        click_marker: Option<(f64, f64)>,
    ) -> Result<Vec<u8>> {
        let (mk_x, mk_y) = click_marker.unwrap_or((-1.0, -1.0));
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let mut err_buf = vec![0u8; 512];
        let rc = unsafe {
            orrery_sck_capture_display(
                target_w,
                target_h,
                grid_step,
                mk_x,
                mk_y,
                &mut ptr,
                &mut len,
                err_buf.as_mut_ptr().cast::<c_char>(),
                err_buf.len(),
            )
        };
        if rc != 0 || ptr.is_null() || len == 0 {
            if !ptr.is_null() {
                unsafe { orrery_sck_free_buf(ptr) };
            }
            let msg = read_c_err(&err_buf);
            return if rc == -2 {
                Err(CoreError::Permission(if msg.is_empty() {
                    "macOS Screen Recording permission is required.".into()
                } else {
                    msg
                }))
            } else {
                Err(CoreError::Tool(if msg.is_empty() {
                    format!("ScreenCaptureKit display capture failed (code={rc})")
                } else {
                    msg
                }))
            };
        }
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
        unsafe { orrery_sck_free_buf(ptr) };
        Ok(bytes)
    }

    pub fn capture_window_png(
        window_id: u32,
        target_w: u32,
        target_h: u32,
        crop: Option<(f64, f64, f64, f64)>,
        grid_step: i32,
        click_marker: Option<(f64, f64)>,
    ) -> Result<Vec<u8>> {
        let (cx, cy, cw, ch) = crop.unwrap_or((0.0, 0.0, 0.0, 0.0));
        let (mk_x, mk_y) = click_marker.unwrap_or((-1.0, -1.0));
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let mut err_buf = vec![0u8; 512];
        let rc = unsafe {
            orrery_sck_capture_window(
                window_id,
                target_w,
                target_h,
                cx,
                cy,
                cw,
                ch,
                grid_step,
                mk_x,
                mk_y,
                &mut ptr,
                &mut len,
                err_buf.as_mut_ptr().cast::<c_char>(),
                err_buf.len(),
            )
        };
        if rc != 0 || ptr.is_null() || len == 0 {
            if !ptr.is_null() {
                unsafe { orrery_sck_free_buf(ptr) };
            }
            let msg = read_c_err(&err_buf);
            return if rc == -2 {
                Err(CoreError::Permission(if msg.is_empty() {
                    "macOS Screen Recording permission is required.".into()
                } else {
                    msg
                }))
            } else {
                Err(CoreError::Tool(if msg.is_empty() {
                    format!("ScreenCaptureKit window #{window_id} capture failed (code={rc})")
                } else {
                    msg
                }))
            };
        }
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
        unsafe { orrery_sck_free_buf(ptr) };
        Ok(bytes)
    }
}

#[cfg(target_os = "macos")]
mod macos_ax {
    use super::AxNodeInfo;
    use cr_core::{CoreError, Result};
    use std::ffi::{c_char, c_void, CString};

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFArrayRef = *const c_void;
    type AXUIElementRef = *const c_void;
    type AXValueRef = *const c_void;
    type AXValueType = u32;
    type AXError = i32;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CFRange {
        location: isize,
        length: isize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AxCgPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AxCgSize {
        width: f64,
        height: f64,
    }

    const K_AX_ERROR_SUCCESS: AXError = 0;
    const K_AX_VALUE_TYPE_CG_POINT: AXValueType = 1;
    const K_AX_VALUE_TYPE_CG_SIZE: AXValueType = 2;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
        fn AXUIElementCopyElementAtPosition(
            application: AXUIElementRef,
            x: f32,
            y: f32,
            element: *mut AXUIElementRef,
        ) -> AXError;
        fn AXUIElementCopyAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: *mut CFTypeRef,
        ) -> AXError;
        fn AXUIElementCopyActionNames(
            element: AXUIElementRef,
            names: *mut CFArrayRef,
        ) -> AXError;
        fn AXUIElementPerformAction(element: AXUIElementRef, action: CFStringRef) -> AXError;
        fn AXUIElementSetAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: CFTypeRef,
        ) -> AXError;
        fn AXValueGetTypeID() -> usize;
        fn AXValueGetValue(
            value: AXValueRef,
            value_type: AXValueType,
            value_ptr: *mut c_void,
        ) -> bool;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFBooleanTrue: CFTypeRef;
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFStringGetLength(the_string: CFStringRef) -> isize;
        fn CFStringGetBytes(
            the_string: CFStringRef,
            range: CFRange,
            encoding: u32,
            loss_byte: u8,
            is_external_representation: bool,
            buffer: *mut u8,
            max_buf_len: isize,
            used_buf_len: *mut isize,
        ) -> isize;
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFArrayGetTypeID() -> usize;
        fn CFArrayGetCount(the_array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: isize) -> CFTypeRef;
        fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
        fn CFRelease(cf: CFTypeRef);
    }

    /// RAII wrapper for owned CoreFoundation references.
    /// Guarantees `CFRelease` is never called on NULL and never leaked on early returns or breaks.
    struct CfGuard(CFTypeRef);

    impl CfGuard {
        fn from_owned(ptr: CFTypeRef) -> Option<Self> {
            if ptr.is_null() {
                None
            } else {
                Some(Self(ptr))
            }
        }

        fn as_ptr(&self) -> CFTypeRef {
            self.0
        }
    }

    impl Drop for CfGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    pub fn is_trusted() -> bool {
        unsafe { AXIsProcessTrusted() }
    }

    fn make_cf_string(s: &str) -> Option<CfGuard> {
        let sanitized = if s.contains('\0') {
            std::borrow::Cow::Owned(s.replace('\0', ""))
        } else {
            std::borrow::Cow::Borrowed(s)
        };
        let c = CString::new(sanitized.as_ref()).ok()?;
        let ptr = unsafe {
            CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), K_CF_STRING_ENCODING_UTF8)
        };
        CfGuard::from_owned(ptr)
    }

    unsafe fn cf_to_string(val: CFTypeRef) -> String {
        if val.is_null() {
            return String::new();
        }
        unsafe {
            if CFGetTypeID(val) != CFStringGetTypeID() {
                return String::new();
            }
            let len = CFStringGetLength(val);
            if len <= 0 {
                return String::new();
            }
            let capped = len.min(2048);
            let mut buf = vec![0u8; 8192];
            let mut used: isize = 0;
            let converted = CFStringGetBytes(
                val,
                CFRange {
                    location: 0,
                    length: capped,
                },
                K_CF_STRING_ENCODING_UTF8,
                0,
                false,
                buf.as_mut_ptr(),
                buf.len() as isize,
                &mut used,
            );
            if converted > 0 && used > 0 && (used as usize) <= buf.len() {
                String::from_utf8_lossy(&buf[..used as usize]).into_owned()
            } else {
                String::new()
            }
        }
    }

    unsafe fn get_str_attr(el: AXUIElementRef, attr: &str) -> String {
        if el.is_null() {
            return String::new();
        }
        let Some(key) = make_cf_string(attr) else {
            return String::new();
        };
        let mut out: CFTypeRef = std::ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValue(el, key.as_ptr(), &mut out) };
        if err != K_AX_ERROR_SUCCESS {
            return String::new();
        }
        let Some(val) = CfGuard::from_owned(out) else {
            return String::new();
        };
        unsafe { cf_to_string(val.as_ptr()) }
    }

    unsafe fn get_element_attr(el: AXUIElementRef, attr: &str) -> Option<CfGuard> {
        if el.is_null() {
            return None;
        }
        let key = make_cf_string(attr)?;
        let mut out: CFTypeRef = std::ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValue(el, key.as_ptr(), &mut out) };
        if err != K_AX_ERROR_SUCCESS {
            return None;
        }
        CfGuard::from_owned(out)
    }

    unsafe fn get_ax_point(el: AXUIElementRef, attr: &str) -> Option<(f64, f64)> {
        let val = unsafe { get_element_attr(el, attr) }?;
        if unsafe { CFGetTypeID(val.as_ptr()) != AXValueGetTypeID() } {
            return None;
        }
        let mut pt = AxCgPoint { x: 0.0, y: 0.0 };
        let ok = unsafe {
            AXValueGetValue(
                val.as_ptr(),
                K_AX_VALUE_TYPE_CG_POINT,
                (&mut pt as *mut AxCgPoint).cast::<c_void>(),
            )
        };
        ok.then_some((pt.x, pt.y))
    }

    unsafe fn get_ax_size(el: AXUIElementRef, attr: &str) -> Option<(f64, f64)> {
        let val = unsafe { get_element_attr(el, attr) }?;
        if unsafe { CFGetTypeID(val.as_ptr()) != AXValueGetTypeID() } {
            return None;
        }
        let mut sz = AxCgSize {
            width: 0.0,
            height: 0.0,
        };
        let ok = unsafe {
            AXValueGetValue(
                val.as_ptr(),
                K_AX_VALUE_TYPE_CG_SIZE,
                (&mut sz as *mut AxCgSize).cast::<c_void>(),
            )
        };
        ok.then_some((sz.width, sz.height))
    }

    unsafe fn has_web_area_ancestor(el: AXUIElementRef) -> bool {
        let mut current = unsafe { get_element_attr(el, "AXParent") };
        for _ in 0..10 {
            let Some(parent) = current else {
                break;
            };
            let role = unsafe { get_str_attr(parent.as_ptr(), "AXRole") };
            if role == "AXWebArea" {
                return true;
            }
            current = unsafe { get_element_attr(parent.as_ptr(), "AXParent") };
        }
        false
    }

    unsafe fn element_supports_action(el: AXUIElementRef, expected: &str) -> bool {
        if el.is_null() {
            return false;
        }
        let mut out: CFArrayRef = std::ptr::null();
        let err = unsafe { AXUIElementCopyActionNames(el, &mut out) };
        if err != K_AX_ERROR_SUCCESS {
            return false;
        }
        let Some(arr) = CfGuard::from_owned(out) else {
            return false;
        };
        unsafe {
            if CFGetTypeID(arr.as_ptr()) != CFArrayGetTypeID() {
                return false;
            }
            let count = CFArrayGetCount(arr.as_ptr());
            for i in 0..count.max(0) {
                let item = CFArrayGetValueAtIndex(arr.as_ptr(), i);
                if cf_to_string(item) == expected {
                    return true;
                }
            }
        }
        false
    }

    unsafe fn get_children(el: AXUIElementRef, attr: &str) -> Vec<CfGuard> {
        if el.is_null() {
            return Vec::new();
        }
        let Some(key) = make_cf_string(attr) else {
            return Vec::new();
        };
        let mut out: CFTypeRef = std::ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValue(el, key.as_ptr(), &mut out) };
        if err != K_AX_ERROR_SUCCESS {
            return Vec::new();
        }
        let Some(arr) = CfGuard::from_owned(out) else {
            return Vec::new();
        };
        let mut res = Vec::new();
        unsafe {
            if CFGetTypeID(arr.as_ptr()) == CFArrayGetTypeID() {
                let count = CFArrayGetCount(arr.as_ptr());
                if count > 0 {
                    for i in 0..count.min(40) {
                        let item = CFArrayGetValueAtIndex(arr.as_ptr(), i);
                        if !item.is_null() {
                            CFRetain(item);
                            if let Some(guard) = CfGuard::from_owned(item) {
                                res.push(guard);
                            }
                        }
                    }
                }
            }
        }
        res
    }

    fn walk(
        el: AXUIElementRef,
        path: String,
        depth: usize,
        max_nodes: usize,
        out: &mut Vec<AxNodeInfo>,
    ) {
        if out.len() >= max_nodes || depth > 7 || el.is_null() {
            return;
        }
        let role = unsafe { get_str_attr(el, "AXRole") };
        let subrole = unsafe { get_str_attr(el, "AXSubrole") };
        let is_secure = role == "AXSecureTextField" || subrole == "AXSecureTextField";
        let title = unsafe { get_str_attr(el, "AXTitle") };
        // Privacy guard (aligned with Freefall): NEVER read values from password / secure fields!
        let value = if is_secure {
            String::new()
        } else {
            unsafe { get_str_attr(el, "AXValue") }
        };
        let description = unsafe { get_str_attr(el, "AXDescription") };

        let interesting = !title.is_empty()
            || !description.is_empty()
            || matches!(
                role.as_str(),
                "AXButton"
                    | "AXTextField"
                    | "AXTextArea"
                    | "AXLink"
                    | "AXMenuItem"
                    | "AXCheckBox"
                    | "AXPopUpButton"
            );

        if interesting && !path.is_empty() {
            out.push(AxNodeInfo {
                ax_path: path.clone(),
                role,
                title: title.chars().take(120).collect(),
                value: value.chars().take(120).collect(),
                description: description.chars().take(120).collect(),
            });
        }

        let children = unsafe { get_children(el, "AXChildren") };
        for (idx, child) in children.iter().enumerate() {
            if out.len() >= max_nodes {
                break;
            }
            let child_path = if path.is_empty() {
                format!("{idx}")
            } else {
                format!("{path}.{idx}")
            };
            walk(child.as_ptr(), child_path, depth + 1, max_nodes, out);
        }
    }

    pub fn inspect_app_tree(pid: i32, max_nodes: usize) -> Vec<AxNodeInfo> {
        if pid <= 0 || super::is_self_pid(pid) {
            return Vec::new();
        }
        let Some(app) = CfGuard::from_owned(unsafe { AXUIElementCreateApplication(pid) }) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let windows = unsafe { get_children(app.as_ptr(), "AXWindows") };
        for (wi, win) in windows.iter().enumerate() {
            if out.len() >= max_nodes {
                break;
            }
            walk(win.as_ptr(), format!("{wi}"), 0, max_nodes, &mut out);
        }
        out
    }

    fn walk_find(
        el: AXUIElementRef,
        path: String,
        depth: usize,
        query_lower: &str,
        role_lower: Option<&str>,
        target_win: Option<&super::WindowInfo>,
        visited: &mut usize,
        out: &mut Vec<(i32, super::AxFoundElement)>,
    ) {
        if *visited >= 650 || depth > 8 || el.is_null() {
            return;
        }
        *visited += 1;

        let role = unsafe { get_str_attr(el, "AXRole") };
        let subrole = unsafe { get_str_attr(el, "AXSubrole") };
        let is_secure = role == "AXSecureTextField" || subrole == "AXSecureTextField";
        let title = unsafe { get_str_attr(el, "AXTitle") };
        let description = unsafe { get_str_attr(el, "AXDescription") };
        let placeholder = unsafe { get_str_attr(el, "AXPlaceholderValue") };
        let value = if is_secure {
            String::new()
        } else {
            unsafe { get_str_attr(el, "AXValue") }
        };

        let role_ok = role_lower
            .map(|rf| role.to_ascii_lowercase().contains(rf))
            .unwrap_or(true);

        if role_ok && !path.is_empty() {
            let t_l = title.to_ascii_lowercase();
            let d_l = description.to_ascii_lowercase();
            let p_l = placeholder.to_ascii_lowercase();
            let v_l = value.to_ascii_lowercase();

            let mut score = 0i32;
            if query_lower.is_empty() {
                if matches!(
                    role.as_str(),
                    "AXButton"
                        | "AXTextField"
                        | "AXSearchField"
                        | "AXTextArea"
                        | "AXLink"
                        | "AXCheckBox"
                        | "AXPopUpButton"
                        | "AXMenuItem"
                ) {
                    score = 10;
                }
            } else if t_l == query_lower || d_l == query_lower || p_l == query_lower {
                score = 100;
            } else if t_l.contains(query_lower)
                || d_l.contains(query_lower)
                || p_l.contains(query_lower)
            {
                score = 70;
            } else if !v_l.is_empty() && v_l.contains(query_lower) {
                score = 45;
            }

            if score > 0 {
                let pos = unsafe { get_ax_point(el, "AXPosition") };
                let sz = unsafe { get_ax_size(el, "AXSize") };
                let (cx, cy, w, h) = match (pos, sz) {
                    (Some((px, py)), Some((sw, sh))) if sw > 0.0 && sh > 0.0 => {
                        let gx = px + sw * 0.5;
                        let gy = py + sh * 0.5;
                        if let Some(tw) = target_win {
                            (gx - tw.x, gy - tw.y, sw, sh)
                        } else {
                            (gx, gy, sw, sh)
                        }
                    }
                    _ => (0.0, 0.0, 0.0, 0.0),
                };
                let pressable = unsafe { element_supports_action(el, "AXPress") };
                let editable = matches!(
                    role.as_str(),
                    "AXTextField" | "AXSearchField" | "AXTextArea" | "AXComboBox"
                );
                if pressable || editable {
                    score += 15;
                }
                if w > 0.0 && h > 0.0 {
                    score += 10;
                }
                let best_desc = if !description.is_empty() {
                    description
                } else {
                    placeholder
                };
                out.push((
                    score,
                    super::AxFoundElement {
                        ax_path: path.clone(),
                        role,
                        title: title.chars().take(120).collect(),
                        value: value.chars().take(120).collect(),
                        description: best_desc.chars().take(120).collect(),
                        center_x: (cx * 10.0).round() / 10.0,
                        center_y: (cy * 10.0).round() / 10.0,
                        width: (w * 10.0).round() / 10.0,
                        height: (h * 10.0).round() / 10.0,
                        pressable,
                        editable,
                    },
                ));
            }
        }

        let children = unsafe { get_children(el, "AXChildren") };
        for (idx, child) in children.iter().enumerate() {
            if *visited >= 650 {
                break;
            }
            let child_path = if path.is_empty() {
                format!("{idx}")
            } else {
                format!("{path}.{idx}")
            };
            walk_find(
                child.as_ptr(),
                child_path,
                depth + 1,
                query_lower,
                role_lower,
                target_win,
                visited,
                out,
            );
        }
    }

    pub fn find_elements(
        pid: i32,
        query: &str,
        role_filter: Option<&str>,
        target_win: Option<&super::WindowInfo>,
        max_results: usize,
    ) -> Vec<super::AxFoundElement> {
        if pid <= 0 || super::is_self_pid(pid) || !is_trusted() {
            return Vec::new();
        }
        let Some(app) = CfGuard::from_owned(unsafe { AXUIElementCreateApplication(pid) }) else {
            return Vec::new();
        };
        let query_lower = query.trim().to_ascii_lowercase();
        let role_lower = role_filter.map(|r| r.trim().to_ascii_lowercase());
        let mut visited = 0usize;
        let mut scored: Vec<(i32, super::AxFoundElement)> = Vec::new();
        let windows = unsafe { get_children(app.as_ptr(), "AXWindows") };
        for (wi, win) in windows.iter().enumerate() {
            if visited >= 650 {
                break;
            }
            walk_find(
                win.as_ptr(),
                format!("{wi}"),
                0,
                &query_lower,
                role_lower.as_deref(),
                target_win,
                &mut visited,
                &mut scored,
            );
        }
        scored.sort_by(|a, b| b.0.cmp(&a.0));
        scored
            .into_iter()
            .take(max_results)
            .map(|(_, el)| el)
            .collect()
    }

    pub(super) fn parse_ax_path(ax_path: &str) -> Result<Vec<usize>> {
        let trimmed = ax_path.trim();
        if trimmed.is_empty() {
            return Err(CoreError::Tool(format!("invalid ax_path '{ax_path}'")));
        }
        let mut indices = Vec::new();
        for seg in trimmed.split('.') {
            let idx = seg
                .parse::<usize>()
                .map_err(|_| CoreError::Tool(format!("invalid ax_path '{ax_path}'")))?;
            indices.push(idx);
        }
        Ok(indices)
    }

    fn resolve_element(pid: i32, ax_path: &str) -> Result<CfGuard> {
        if pid <= 0 {
            return Err(CoreError::Tool(format!("invalid process pid {pid}")));
        }
        if super::is_self_pid(pid) {
            return Err(CoreError::Tool(
                "AXUIElement cannot be invoked in-process from a background thread; use browser_interact or HID coordinates instead".into(),
            ));
        }
        if !is_trusted() {
            return Err(CoreError::Permission(
                "macOS Accessibility permission is required for AXUIElement actions. Grant it in System Settings > Privacy & Security > Accessibility.".into(),
            ));
        }
        let indices = parse_ax_path(ax_path)?;

        let app = CfGuard::from_owned(unsafe { AXUIElementCreateApplication(pid) })
            .ok_or_else(|| CoreError::Tool(format!("failed to create AX app for pid {pid}")))?;

        let mut windows = unsafe { get_children(app.as_ptr(), "AXWindows") };
        let win_idx = indices[0];
        if win_idx >= windows.len() {
            return Err(CoreError::NotFound(format!(
                "window index {win_idx} not found"
            )));
        }
        let mut current = windows.swap_remove(win_idx);

        for &child_idx in &indices[1..] {
            let mut children = unsafe { get_children(current.as_ptr(), "AXChildren") };
            if child_idx >= children.len() {
                return Err(CoreError::NotFound(format!(
                    "child index {child_idx} missing in '{ax_path}'"
                )));
            }
            current = children.swap_remove(child_idx);
        }

        Ok(current)
    }

    pub fn perform_press(pid: i32, ax_path: &str) -> Result<()> {
        let el = resolve_element(pid, ax_path)?;
        let action = make_cf_string("AXPress")
            .ok_or_else(|| CoreError::Tool("failed to allocate CFString for AXPress".into()))?;
        let err = unsafe { AXUIElementPerformAction(el.as_ptr(), action.as_ptr()) };
        if err != K_AX_ERROR_SUCCESS {
            return Err(CoreError::Tool(format!(
                "AXPress failed on '{ax_path}' with AXError {err}"
            )));
        }
        Ok(())
    }

    pub fn set_value(pid: i32, ax_path: &str, text: &str) -> Result<()> {
        let el = resolve_element(pid, ax_path)?;
        let attr = make_cf_string("AXValue")
            .ok_or_else(|| CoreError::Tool("failed to allocate CFString for AXValue".into()))?;
        let val = make_cf_string(text)
            .ok_or_else(|| CoreError::Tool("failed to allocate CFString for text value".into()))?;
        let err = unsafe { AXUIElementSetAttributeValue(el.as_ptr(), attr.as_ptr(), val.as_ptr()) };
        if err != K_AX_ERROR_SUCCESS {
            return Err(CoreError::Tool(format!(
                "AXSetValue failed on '{ax_path}' with AXError {err}"
            )));
        }
        Ok(())
    }

    /// Hit-test a background app at global logical screen coordinates `(x, y)` without
    /// bringing it to the foreground or moving the user's physical mouse cursor.
    /// Restricts `AXPress` strictly to genuine native pressable controls outside `AXWebArea`
    /// that advertise `AXPress`; text inputs and web/Electron nodes return `None` so callers
    /// fall through to Tier-2 HID clicks.
    pub fn hit_click_at_position(pid: i32, x: f64, y: f64) -> Option<&'static str> {
        if pid <= 0 || super::is_self_pid(pid) || !is_trusted() {
            return None;
        }
        let app = CfGuard::from_owned(unsafe { AXUIElementCreateApplication(pid) })?;
        let mut hit: AXUIElementRef = std::ptr::null();
        let err = unsafe {
            AXUIElementCopyElementAtPosition(app.as_ptr(), x as f32, y as f32, &mut hit)
        };
        if err != K_AX_ERROR_SUCCESS {
            return None;
        }
        let el = CfGuard::from_owned(hit)?;
        let role = unsafe { get_str_attr(el.as_ptr(), "AXRole") };
        if !super::is_native_pressable_ax_role(&role) {
            return None;
        }
        if unsafe { has_web_area_ancestor(el.as_ptr()) } {
            return None;
        }
        if !unsafe { element_supports_action(el.as_ptr(), "AXPress") } {
            return None;
        }
        let press_action = make_cf_string("AXPress")?;
        let press_err = unsafe { AXUIElementPerformAction(el.as_ptr(), press_action.as_ptr()) };
        if press_err == K_AX_ERROR_SUCCESS {
            Some("ax_press")
        } else {
            None
        }
    }

    /// Silently focus a text input element at global `(x, y)` before Unicode typing.
    pub fn hit_focus_text_at_position(pid: i32, x: f64, y: f64) {
        if pid <= 0 || super::is_self_pid(pid) || !is_trusted() {
            return;
        }
        let Some(app) = CfGuard::from_owned(unsafe { AXUIElementCreateApplication(pid) }) else {
            return;
        };
        let mut hit: AXUIElementRef = std::ptr::null();
        if unsafe { AXUIElementCopyElementAtPosition(app.as_ptr(), x as f32, y as f32, &mut hit) }
            != K_AX_ERROR_SUCCESS
        {
            return;
        }
        let Some(el) = CfGuard::from_owned(hit) else {
            return;
        };
        if let Some(attr) = make_cf_string("AXFocused") {
            let _ = unsafe {
                AXUIElementSetAttributeValue(el.as_ptr(), attr.as_ptr(), kCFBooleanTrue)
            };
        }
    }

    /// Bring a target application and (when specified) its exact target window to front.
    /// Guards against `is_self_pid(pid)` so in-process AXUIElement calls never execute.
    /// Returns true when the process currently exposes a native AppKit focused text input
    /// (`AXTextField` / `AXTextArea` / `AXSearchField` / `AXComboBox` outside `AXWebArea`),
    /// indicating that silent background `CGEventPostToPid` ASCII typing will be accepted.
    pub fn has_native_focused_text_input(pid: i32) -> bool {
        if pid <= 0 || super::is_self_pid(pid) || !is_trusted() {
            return false;
        }
        let Some(app) = CfGuard::from_owned(unsafe { AXUIElementCreateApplication(pid) }) else {
            return false;
        };
        let Some(attr) = make_cf_string("AXFocusedUIElement") else {
            return false;
        };
        let mut val: CFTypeRef = std::ptr::null();
        if unsafe { AXUIElementCopyAttributeValue(app.as_ptr(), attr.as_ptr(), &mut val) }
            != K_AX_ERROR_SUCCESS
        {
            return false;
        }
        let Some(el) = CfGuard::from_owned(val) else {
            return false;
        };
        if unsafe { has_web_area_ancestor(el.as_ptr()) } {
            return false;
        }
        let role = unsafe { get_str_attr(el.as_ptr(), "AXRole") };
        matches!(
            role.as_str(),
            "AXTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox"
        )
    }

    pub fn bring_to_front_window(pid: i32, target_window_id: Option<u32>) {
        if pid <= 0 {
            return;
        }
        // Primary: native in-process AppKit NSRunningApplication activation (<1ms,
        // requires ZERO System Events / AppleEvents Automation permission and works
        // cleanly on Electron / 如流 / Flutter / Chromium / QQMusic).
        let _ = super::macos_sck::activate_pid(pid);

        if !is_trusted() || super::is_self_pid(pid) {
            return;
        }
        let Some(app) = CfGuard::from_owned(unsafe { AXUIElementCreateApplication(pid) }) else {
            return;
        };
        if let Some(front_attr) = make_cf_string("AXFrontmost") {
            let _ = unsafe {
                AXUIElementSetAttributeValue(app.as_ptr(), front_attr.as_ptr(), kCFBooleanTrue)
            };
        }
        let windows = unsafe { get_children(app.as_ptr(), "AXWindows") };
        let selected = if let Some(wid) = target_window_id.filter(|&id| id > 0)
            && let Some(target_info) = super::macos_cg::list_windows()
                .into_iter()
                .find(|w| w.window_id == wid)
        {
            let mut best_win = windows.first();
            let mut best_score = 0i32;
            for win in &windows {
                let mut score = 0i32;
                if let (Some((wx, wy)), Some((ww, wh))) = (
                    unsafe { get_ax_point(win.as_ptr(), "AXPosition") },
                    unsafe { get_ax_size(win.as_ptr(), "AXSize") },
                ) {
                    let dx = (wx - target_info.x).abs();
                    let dy = (wy - target_info.y).abs();
                    let dw = (ww - target_info.width).abs();
                    let dh = (wh - target_info.height).abs();
                    if dx <= 4.0 && dy <= 4.0 && dw <= 4.0 && dh <= 4.0 {
                        score += 100;
                    } else if dw <= 4.0 && dh <= 4.0 {
                        score += 20;
                    }
                }
                if !target_info.title.is_empty() {
                    let title = unsafe { get_str_attr(win.as_ptr(), "AXTitle") };
                    if title == target_info.title {
                        score += 50;
                    }
                }
                if score > best_score {
                    best_score = score;
                    best_win = Some(win);
                }
            }
            best_win
        } else {
            windows.first()
        };

        if let Some(win) = selected {
            if let Some(main_attr) = make_cf_string("AXMain") {
                let _ = unsafe {
                    AXUIElementSetAttributeValue(win.as_ptr(), main_attr.as_ptr(), kCFBooleanTrue)
                };
            }
            if let Some(raise_action) = make_cf_string("AXRaise") {
                let _ = unsafe { AXUIElementPerformAction(win.as_ptr(), raise_action.as_ptr()) };
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod macos_cg {
    use super::{
        plan_text_segments, ScreenInfo, TextInputOp, WindowInfo, FLAG_MASK_ALTERNATE,
        FLAG_MASK_COMMAND, FLAG_MASK_CONTROL, FLAG_MASK_SHIFT,
    };
    use cr_core::Result;
    use std::ffi::{c_char, c_void, CString};

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CFRange {
        location: isize,
        length: isize,
    }

    type CGEventRef = *mut c_void;
    type CGEventSourceRef = *mut c_void;
    type CGDirectDisplayID = u32;
    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFArrayRef = *const c_void;
    type CFDictionaryRef = *const c_void;

    const K_CG_HID_EVENT_TAP: u32 = 0;
    const K_CG_EVENT_SOURCE_STATE_PRIVATE: i32 = -1;
    const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
    const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;
    const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
    const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
    const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
    const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
    const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
    const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
    const K_CG_SCROLL_EVENT_UNIT_LINE: u32 = 1;
    const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;
    const K_CG_MOUSE_EVENT_WINDOW_UNDER_MOUSE_POINTER: u32 = 91;
    const K_CG_MOUSE_EVENT_WINDOW_UNDER_MOUSE_POINTER_THAT_CAN_HANDLE: u32 = 92;
    const K_VK_ANSI_V: u16 = 9;
    const K_VK_RETURN: u16 = 36;
    const K_VK_TAB: u16 = 48;
    const K_VK_COMMAND: u16 = 55;
    const K_VK_SHIFT: u16 = 56;
    const K_VK_OPTION: u16 = 58;
    const K_VK_CONTROL: u16 = 59;
    const K_CG_WINDOW_LIST_OPTION_ALL: u32 = 0;
    const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ABOVE_WINDOW: u32 = 1 << 1;
    const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
    const K_CG_NULL_WINDOW_ID: u32 = 0;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_CF_NUMBER_SINT64_TYPE: isize = 4;
    const K_CF_NUMBER_FLOAT64_TYPE: isize = 6;

    const K_CG_EVENT_SOURCE_USER_DATA: u32 = 42;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGMainDisplayID() -> CGDirectDisplayID;
        fn CGDisplayPixelsWide(display: CGDirectDisplayID) -> usize;
        fn CGDisplayPixelsHigh(display: CGDirectDisplayID) -> usize;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGPreflightListenEventAccess() -> bool;
        fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> CFArrayRef;
        fn CGRectMakeWithDictionaryRepresentation(
            dict: CFDictionaryRef,
            rect: *mut CGRect,
        ) -> bool;
        fn CGEventSourceCreate(state_id: i32) -> CGEventSourceRef;
        fn CGEventCreate(source: CGEventSourceRef) -> CGEventRef;
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
        fn CGEventCreateMouseEvent(
            source: CGEventSourceRef,
            mouse_type: u32,
            mouse_cursor_position: CGPoint,
            mouse_button: u32,
        ) -> CGEventRef;
        fn CGEventCreateKeyboardEvent(
            source: CGEventSourceRef,
            virtual_key: u16,
            key_down: bool,
        ) -> CGEventRef;
        fn CGEventKeyboardSetUnicodeString(
            event: CGEventRef,
            string_length: usize,
            unicode_string: *const u16,
        );
        fn CGEventSetFlags(event: CGEventRef, flags: u64);
        fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
        fn CGEventCreateScrollWheelEvent2(
            source: CGEventSourceRef,
            units: u32,
            wheel_count: u32,
            wheel1: i32,
            wheel2: i32,
            wheel3: i32,
        ) -> CGEventRef;
        fn CGEventPost(tap: u32, event: CGEventRef);
        fn CGEventPostToPid(pid: i32, event: CGEventRef);
        fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFStringGetLength(the_string: CFStringRef) -> isize;
        fn CFStringGetBytes(
            the_string: CFStringRef,
            range: CFRange,
            encoding: u32,
            loss_byte: u8,
            is_external_representation: bool,
            buffer: *mut u8,
            max_buf_len: isize,
            used_buf_len: *mut isize,
        ) -> isize;
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFDictionaryGetTypeID() -> usize;
        fn CFNumberGetTypeID() -> usize;
        fn CFBooleanGetTypeID() -> usize;
        fn CFArrayGetCount(the_array: CFArrayRef) -> isize;
        fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: isize) -> CFTypeRef;
        fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: CFTypeRef) -> CFTypeRef;
        fn CFNumberGetValue(number: CFTypeRef, the_type: isize, value_ptr: *mut c_void) -> bool;
        fn CFBooleanGetValue(boolean: CFTypeRef) -> bool;
        fn CFRelease(cf: CFTypeRef);
    }

    struct CfOwned(CFTypeRef);

    impl CfOwned {
        fn new(ptr: CFTypeRef) -> Option<Self> {
            if ptr.is_null() {
                None
            } else {
                Some(Self(ptr))
            }
        }
        fn as_ptr(&self) -> CFTypeRef {
            self.0
        }
    }

    impl Drop for CfOwned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    fn cf_str(s: &str) -> Option<CfOwned> {
        let c = CString::new(s).ok()?;
        let ptr = unsafe {
            CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), K_CF_STRING_ENCODING_UTF8)
        };
        CfOwned::new(ptr)
    }

    unsafe fn cf_to_string(val: CFTypeRef) -> String {
        if val.is_null() {
            return String::new();
        }
        unsafe {
            if CFGetTypeID(val) != CFStringGetTypeID() {
                return String::new();
            }
            let len = CFStringGetLength(val);
            if len <= 0 {
                return String::new();
            }
            let capped = len.min(1024);
            let mut buf = vec![0u8; 4096];
            let mut used: isize = 0;
            let converted = CFStringGetBytes(
                val,
                CFRange {
                    location: 0,
                    length: capped,
                },
                K_CF_STRING_ENCODING_UTF8,
                0,
                false,
                buf.as_mut_ptr(),
                buf.len() as isize,
                &mut used,
            );
            if converted > 0 && used > 0 && (used as usize) <= buf.len() {
                String::from_utf8_lossy(&buf[..used as usize]).into_owned()
            } else {
                String::new()
            }
        }
    }

    unsafe fn dict_get_i64(dict: CFDictionaryRef, key: CFStringRef) -> Option<i64> {
        let val = unsafe { CFDictionaryGetValue(dict, key) };
        if val.is_null() || unsafe { CFGetTypeID(val) != CFNumberGetTypeID() } {
            return None;
        }
        let mut out: i64 = 0;
        let ok = unsafe {
            CFNumberGetValue(
                val,
                K_CF_NUMBER_SINT64_TYPE,
                (&mut out as *mut i64).cast::<c_void>(),
            )
        };
        ok.then_some(out)
    }

    unsafe fn dict_get_f64(dict: CFDictionaryRef, key: CFStringRef) -> Option<f64> {
        let val = unsafe { CFDictionaryGetValue(dict, key) };
        if val.is_null() || unsafe { CFGetTypeID(val) != CFNumberGetTypeID() } {
            return None;
        }
        let mut out: f64 = 0.0;
        let ok = unsafe {
            CFNumberGetValue(
                val,
                K_CF_NUMBER_FLOAT64_TYPE,
                (&mut out as *mut f64).cast::<c_void>(),
            )
        };
        ok.then_some(out)
    }

    unsafe fn dict_get_bool(dict: CFDictionaryRef, key: CFStringRef) -> bool {
        let val = unsafe { CFDictionaryGetValue(dict, key) };
        if val.is_null() {
            return false;
        }
        unsafe {
            if CFGetTypeID(val) == CFBooleanGetTypeID() {
                CFBooleanGetValue(val)
            } else if CFGetTypeID(val) == CFNumberGetTypeID() {
                let mut out: i64 = 0;
                CFNumberGetValue(
                    val,
                    K_CF_NUMBER_SINT64_TYPE,
                    (&mut out as *mut i64).cast::<c_void>(),
                ) && out != 0
            } else {
                false
            }
        }
    }

    pub fn list_windows() -> Vec<WindowInfo> {
        let Some(arr) = CfOwned::new(unsafe {
            CGWindowListCopyWindowInfo(
                K_CG_WINDOW_LIST_OPTION_ALL | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
                K_CG_NULL_WINDOW_ID,
            )
        }) else {
            return Vec::new();
        };

        let (
            Some(k_num),
            Some(k_pid),
            Some(k_owner),
            Some(k_name),
            Some(k_bounds),
            Some(k_layer),
            Some(k_alpha),
            Some(k_onscreen),
        ) = (
            cf_str("kCGWindowNumber"),
            cf_str("kCGWindowOwnerPID"),
            cf_str("kCGWindowOwnerName"),
            cf_str("kCGWindowName"),
            cf_str("kCGWindowBounds"),
            cf_str("kCGWindowLayer"),
            cf_str("kCGWindowAlpha"),
            cf_str("kCGWindowIsOnscreen"),
        )
        else {
            return Vec::new();
        };

        let mut out = Vec::new();
        let count = unsafe { CFArrayGetCount(arr.as_ptr()) };
        for i in 0..count.max(0) {
            let item = unsafe { CFArrayGetValueAtIndex(arr.as_ptr(), i) };
            if item.is_null() || unsafe { CFGetTypeID(item) != CFDictionaryGetTypeID() } {
                continue;
            }
            let layer = unsafe { dict_get_i64(item, k_layer.as_ptr()) }.unwrap_or(-1);
            let alpha = unsafe { dict_get_f64(item, k_alpha.as_ptr()) }.unwrap_or(0.0);
            if layer != 0 || alpha <= 0.01 {
                continue;
            }
            let bounds_val = unsafe { CFDictionaryGetValue(item, k_bounds.as_ptr()) };
            if bounds_val.is_null()
                || unsafe { CFGetTypeID(bounds_val) != CFDictionaryGetTypeID() }
            {
                continue;
            }
            let mut rect = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: 0.0,
                    height: 0.0,
                },
            };
            if !unsafe { CGRectMakeWithDictionaryRepresentation(bounds_val, &mut rect) } {
                continue;
            }
            if rect.size.width < 80.0 || rect.size.height < 60.0 {
                continue;
            }

            let wid = unsafe { dict_get_i64(item, k_num.as_ptr()) }.unwrap_or(0);
            let pid = unsafe { dict_get_i64(item, k_pid.as_ptr()) }.unwrap_or(0);
            if wid <= 0 || pid <= 0 {
                continue;
            }
            let app_name = unsafe {
                cf_to_string(CFDictionaryGetValue(item, k_owner.as_ptr()))
            };
            let title = unsafe { cf_to_string(CFDictionaryGetValue(item, k_name.as_ptr())) };
            let onscreen = unsafe { dict_get_bool(item, k_onscreen.as_ptr()) };

            // Skip hidden unnamed helper containers (e.g. macOS 500x500 offscreen backing hosts)
            if !onscreen && title.trim().is_empty() && rect.size.width <= 520.0 && rect.size.height <= 520.0 {
                continue;
            }
            if app_name.is_empty() {
                continue;
            }

            out.push(WindowInfo {
                window_id: wid as u32,
                pid: pid as i32,
                app_name,
                title,
                x: rect.origin.x,
                y: rect.origin.y,
                width: rect.size.width,
                height: rect.size.height,
                onscreen,
            });
            if out.len() >= 80 {
                break;
            }
        }
        out
    }

    /// Returns `true` if any visible blocking window (layers `0..=25`, including floating
    /// panels, Spotlight, Raycast, and PiP) stacked above `window_id` covers `(gx, gy)`,
    /// while excluding click-through/tiny overlays and system chrome.
    pub fn is_point_occluded(window_id: u32, gx: f64, gy: f64) -> bool {
        if window_id == 0 {
            return false;
        }
        // DSH-style primary hit-test: AppKit's NSWindow.windowNumber(at:belowWindowWithWindowNumber:0)
        // natively ignores click-through overlays (AI Cursor), transparent regions, and Dock/Control Center
        // across every macOS locale. Falls back to CGWindowList in headless CLI tests where NSApp isn't running.
        if let Some(hit_wid) = super::macos_sck::window_number_at_point(gx, gy) {
            return hit_wid != window_id;
        }
        let Some(arr) = CfOwned::new(unsafe {
            CGWindowListCopyWindowInfo(
                K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ABOVE_WINDOW
                    | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
                window_id,
            )
        }) else {
            return false;
        };
        let (Some(k_bounds), Some(k_layer), Some(k_alpha), Some(k_owner), Some(k_name)) = (
            cf_str("kCGWindowBounds"),
            cf_str("kCGWindowLayer"),
            cf_str("kCGWindowAlpha"),
            cf_str("kCGWindowOwnerName"),
            cf_str("kCGWindowName"),
        ) else {
            return false;
        };
        let count = unsafe { CFArrayGetCount(arr.as_ptr()) };
        for i in 0..count.max(0) {
            let item = unsafe { CFArrayGetValueAtIndex(arr.as_ptr(), i) };
            if item.is_null() || unsafe { CFGetTypeID(item) != CFDictionaryGetTypeID() } {
                continue;
            }
            let layer = unsafe { dict_get_i64(item, k_layer.as_ptr()) }.unwrap_or(-1);
            let alpha = unsafe { dict_get_f64(item, k_alpha.as_ptr()) }.unwrap_or(0.0);
            // Normal interactive windows sit at layer 0 (kCGNormalWindowLevel) and floating
            // panels/dialogs at layers 3..=10. Layer 20 is the full-screen invisible Dock
            // overlay (owner localized as "Dock" / "程序坞" etc.) and layer 25 is Menu Bar
            // status items ("Control Center" / "控制中心") — neither should ever count as
            // occluding a normal application window.
            if !(0..=10).contains(&layer) || alpha < 0.05 {
                continue;
            }
            let owner = unsafe { cf_to_string(CFDictionaryGetValue(item, k_owner.as_ptr())) };
            if matches!(
                owner.as_str(),
                "Window Server"
                    | "Dock"
                    | "程序坞"
                    | "Control Center"
                    | "控制中心"
                    | "Notification Center"
                    | "通知中心"
            ) {
                continue;
            }
            let name = unsafe { cf_to_string(CFDictionaryGetValue(item, k_name.as_ptr())) };
            let name_lower = name.to_lowercase();
            if name == "Dock"
                || name == "AI Cursor"
                || name_lower.contains("cursor-overlay")
            {
                continue;
            }
            let bounds_val = unsafe { CFDictionaryGetValue(item, k_bounds.as_ptr()) };
            if bounds_val.is_null()
                || unsafe { CFGetTypeID(bounds_val) != CFDictionaryGetTypeID() }
            {
                continue;
            }
            let mut rect = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: 0.0,
                    height: 0.0,
                },
            };
            if unsafe { CGRectMakeWithDictionaryRepresentation(bounds_val, &mut rect) }
                && rect.size.width >= 20.0
                && rect.size.height >= 20.0
                && gx >= rect.origin.x
                && gx <= rect.origin.x + rect.size.width
                && gy >= rect.origin.y
                && gy <= rect.origin.y + rect.size.height
            {
                return true;
            }
        }
        false
    }

    pub fn main_display_size() -> ScreenInfo {
        unsafe {
            let id = CGMainDisplayID();
            let w = CGDisplayPixelsWide(id) as f64;
            let h = CGDisplayPixelsHigh(id) as f64;
            ScreenInfo {
                logical_width: if w > 0.0 { w } else { 1440.0 },
                logical_height: if h > 0.0 { h } else { 900.0 },
            }
        }
    }

    #[cfg(test)]
    pub(super) unsafe fn current_hardware_cursor_pub() -> (f64, f64) {
        let pt = unsafe { current_hardware_cursor() };
        (pt.x, pt.y)
    }

    unsafe fn current_hardware_cursor() -> CGPoint {
        let ev = unsafe { CGEventCreate(std::ptr::null_mut()) };
        if ev.is_null() {
            return CGPoint { x: 0.0, y: 0.0 };
        }
        let pt = unsafe { CGEventGetLocation(ev) };
        unsafe { CFRelease(ev) };
        pt
    }

    unsafe fn tag_target_window(event: CGEventRef, target_window_id: Option<u32>) {
        if event.is_null() {
            return;
        }
        if let Some(wid) = target_window_id.filter(|&w| w > 0) {
            unsafe {
                CGEventSetIntegerValueField(
                    event,
                    K_CG_MOUSE_EVENT_WINDOW_UNDER_MOUSE_POINTER,
                    wid as i64,
                );
                CGEventSetIntegerValueField(
                    event,
                    K_CG_MOUSE_EVENT_WINDOW_UNDER_MOUSE_POINTER_THAT_CAN_HANDLE,
                    wid as i64,
                );
            }
        }
    }

    /// Private CGEventSource isolated from the user's live HID modifier keys (Cmd/Shift/Ctrl).
    fn private_event_source() -> Option<CfOwned> {
        let ptr = unsafe { CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE) };
        CfOwned::new(ptr.cast::<c_void>())
    }

    fn source_ptr(src: &Option<CfOwned>) -> CGEventSourceRef {
        src.as_ref()
            .map(|s| s.as_ptr().cast_mut())
            .unwrap_or(std::ptr::null_mut())
    }

    pub fn preflight_screen_recording() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    pub fn preflight_listen_event() -> bool {
        unsafe { CGPreflightListenEventAccess() }
    }

    unsafe fn dispatch(event: CGEventRef, target_pid: Option<i32>) {
        if event.is_null() {
            return;
        }
        // Tag every posted event with ORRERY_EVENT_TAG so our listen-only CGEventTap
        // ignores Orrery's own actions and only reacts to real user input.
        unsafe {
            CGEventSetIntegerValueField(
                event,
                K_CG_EVENT_SOURCE_USER_DATA,
                crate::safety::ORRERY_EVENT_TAG,
            );
        }
        if let Some(pid) = target_pid.filter(|&p| p > 0) {
            unsafe { CGEventPostToPid(pid, event) };
        } else {
            unsafe { CGEventPost(K_CG_HID_EVENT_TAP, event) };
        }
        unsafe { CFRelease(event) };
    }

    pub fn click(
        x: f64,
        y: f64,
        action: &str,
        target_pid: Option<i32>,
        target_window_id: Option<u32>,
        preserve_user_cursor: bool,
    ) {
        let valid_pid = target_pid.filter(|&p| p > 0);
        let src_guard = private_event_source();
        let src = source_ptr(&src_guard);
        unsafe {
            let saved = if preserve_user_cursor && valid_pid.is_none() {
                Some(current_hardware_cursor())
            } else {
                None
            };

            let pt = CGPoint { x, y };
            let (down_type, up_type, btn, clicks) = match action {
                "right_click" => (
                    K_CG_EVENT_RIGHT_MOUSE_DOWN,
                    K_CG_EVENT_RIGHT_MOUSE_UP,
                    K_CG_MOUSE_BUTTON_RIGHT,
                    1,
                ),
                "double_click" => (
                    K_CG_EVENT_LEFT_MOUSE_DOWN,
                    K_CG_EVENT_LEFT_MOUSE_UP,
                    K_CG_MOUSE_BUTTON_LEFT,
                    2,
                ),
                _ => (
                    K_CG_EVENT_LEFT_MOUSE_DOWN,
                    K_CG_EVENT_LEFT_MOUSE_UP,
                    K_CG_MOUSE_BUTTON_LEFT,
                    1,
                ),
            };

            if valid_pid.is_none() {
                // Warp real cursor directly to target before HID events so Electron / Chromium /
                // 如流 / QQMusic hover & hit-test layers register the exact target coordinates.
                let _ = CGWarpMouseCursorPosition(pt);
            }
            let move_ev = CGEventCreateMouseEvent(src, K_CG_EVENT_MOUSE_MOVED, pt, btn);
            if valid_pid.is_some() {
                tag_target_window(move_ev, target_window_id);
            }
            dispatch(move_ev, valid_pid);
            std::thread::sleep(std::time::Duration::from_millis(16));

            for click_idx in 1..=clicks {
                let down = CGEventCreateMouseEvent(src, down_type, pt, btn);
                if valid_pid.is_some() {
                    tag_target_window(down, target_window_id);
                }
                if !down.is_null() {
                    // Always populate clickState >= 1 so Chromium/Electron widgets never drop single clicks.
                    CGEventSetIntegerValueField(down, K_CG_MOUSE_EVENT_CLICK_STATE, click_idx);
                }
                dispatch(down, valid_pid);
                std::thread::sleep(std::time::Duration::from_millis(18));

                let up = CGEventCreateMouseEvent(src, up_type, pt, btn);
                if valid_pid.is_some() {
                    tag_target_window(up, target_window_id);
                }
                if !up.is_null() {
                    CGEventSetIntegerValueField(up, K_CG_MOUSE_EVENT_CLICK_STATE, click_idx);
                }
                dispatch(up, valid_pid);
                if click_idx < clicks {
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            }

            if let Some(orig) = saved {
                std::thread::sleep(std::time::Duration::from_millis(25));
                let _ = CGWarpMouseCursorPosition(orig);
            }
        }
    }

    pub fn drag(
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
        target_pid: Option<i32>,
        target_window_id: Option<u32>,
        preserve_user_cursor: bool,
    ) {
        let valid_pid = target_pid.filter(|&p| p > 0);
        let src_guard = private_event_source();
        let src = source_ptr(&src_guard);
        unsafe {
            let saved = if preserve_user_cursor && valid_pid.is_none() {
                Some(current_hardware_cursor())
            } else {
                None
            };
            let start = CGPoint {
                x: from_x,
                y: from_y,
            };
            let end = CGPoint { x: to_x, y: to_y };
            let move_ev = CGEventCreateMouseEvent(
                src,
                K_CG_EVENT_MOUSE_MOVED,
                start,
                K_CG_MOUSE_BUTTON_LEFT,
            );
            tag_target_window(move_ev, target_window_id);
            dispatch(move_ev, valid_pid);
            let down = CGEventCreateMouseEvent(
                src,
                K_CG_EVENT_LEFT_MOUSE_DOWN,
                start,
                K_CG_MOUSE_BUTTON_LEFT,
            );
            tag_target_window(down, target_window_id);
            dispatch(down, valid_pid);
            let steps = 10;
            for i in 1..=steps {
                let t = i as f64 / steps as f64;
                let cur = CGPoint {
                    x: from_x + (to_x - from_x) * t,
                    y: from_y + (to_y - from_y) * t,
                };
                let drag_ev = CGEventCreateMouseEvent(
                    src,
                    K_CG_EVENT_LEFT_MOUSE_DRAGGED,
                    cur,
                    K_CG_MOUSE_BUTTON_LEFT,
                );
                tag_target_window(drag_ev, target_window_id);
                dispatch(drag_ev, valid_pid);
                std::thread::sleep(std::time::Duration::from_millis(12));
            }
            let up = CGEventCreateMouseEvent(
                src,
                K_CG_EVENT_LEFT_MOUSE_UP,
                end,
                K_CG_MOUSE_BUTTON_LEFT,
            );
            tag_target_window(up, target_window_id);
            dispatch(up, valid_pid);
            if let Some(orig) = saved {
                std::thread::sleep(std::time::Duration::from_millis(25));
                let _ = CGWarpMouseCursorPosition(orig);
            }
        }
    }

    #[cfg(test)]
    pub(super) fn split_utf16_chunks(utf16: &[u16], max_chunk: usize) -> Vec<&[u16]> {
        let limit = max_chunk.max(2);
        let mut chunks = Vec::new();
        let mut start = 0;
        while start < utf16.len() {
            let mut end = (start + limit).min(utf16.len());
            if end < utf16.len()
                && end > start + 1
                && (0xD800..=0xDBFF).contains(&utf16[end - 1])
                && (0xDC00..=0xDFFF).contains(&utf16[end])
            {
                end -= 1;
            }
            chunks.push(&utf16[start..end]);
            start = end;
        }
        chunks
    }

    fn emit_key_combo(src: CGEventSourceRef, keycode: u16, flags: u64, valid_pid: Option<i32>) {
        const MODIFIER_KEYS: [(u64, u16); 4] = [
            (FLAG_MASK_COMMAND, K_VK_COMMAND),
            (FLAG_MASK_CONTROL, K_VK_CONTROL),
            (FLAG_MASK_ALTERNATE, K_VK_OPTION),
            (FLAG_MASK_SHIFT, K_VK_SHIFT),
        ];

        let mut pressed_mods: Vec<(u64, u16)> = Vec::new();
        let mut active_flags: u64 = 0;
        unsafe {
            for &(mask, mod_vk) in &MODIFIER_KEYS {
                if flags & mask != 0 {
                    active_flags |= mask;
                    let mod_down = CGEventCreateKeyboardEvent(src, mod_vk, true);
                    if !mod_down.is_null() {
                        CGEventSetFlags(mod_down, active_flags);
                        dispatch(mod_down, valid_pid);
                    }
                    pressed_mods.push((mask, mod_vk));
                }
            }

            let down = CGEventCreateKeyboardEvent(src, keycode, true);
            if !down.is_null() {
                CGEventSetFlags(down, flags);
                dispatch(down, valid_pid);
            }
            std::thread::sleep(std::time::Duration::from_millis(15));

            let up = CGEventCreateKeyboardEvent(src, keycode, false);
            if !up.is_null() {
                CGEventSetFlags(up, 0);
                dispatch(up, valid_pid);
            }

            for &(mask, mod_vk) in pressed_mods.iter().rev() {
                active_flags &= !mask;
                let mod_up = CGEventCreateKeyboardEvent(src, mod_vk, false);
                if !mod_up.is_null() {
                    CGEventSetFlags(mod_up, active_flags);
                    dispatch(mod_up, valid_pid);
                }
            }
        }
    }

    fn emit_virtual_key(src: CGEventSourceRef, keycode: u16, dwell_ms: u64, valid_pid: Option<i32>) {
        unsafe {
            let down = CGEventCreateKeyboardEvent(src, keycode, true);
            if !down.is_null() {
                CGEventSetFlags(down, 0);
                dispatch(down, valid_pid);
            }
            std::thread::sleep(std::time::Duration::from_millis(dwell_ms));
            let up = CGEventCreateKeyboardEvent(src, keycode, false);
            if !up.is_null() {
                CGEventSetFlags(up, 0);
                dispatch(up, valid_pid);
            }
        }
    }

    fn paste_via_clipboard(src: CGEventSourceRef, text: &str, valid_pid: Option<i32>) -> bool {
        use std::io::Write;
        use std::process::{Command, Stdio};

        let saved = Command::new("pbpaste")
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| out.stdout);

        let write_ok = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()
            .and_then(|mut child| {
                let write_res = child
                    .stdin
                    .as_mut()
                    .map(|stdin| stdin.write_all(text.as_bytes()));
                drop(child.stdin.take());
                let status = child.wait().ok()?;
                Some(matches!(write_res, Some(Ok(()))) && status.success())
            })
            .unwrap_or(false);

        if !write_ok {
            return false;
        }

        emit_key_combo(src, K_VK_ANSI_V, FLAG_MASK_COMMAND, valid_pid);
        std::thread::sleep(std::time::Duration::from_millis(55));

        if let Some(prev) = saved
            && let Ok(mut child) = Command::new("pbcopy")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(&prev);
            }
            let _ = child.wait();
        }
        true
    }

    fn type_chars_unicode(src: CGEventSourceRef, text: &str, valid_pid: Option<i32>) {
        for ch in text.chars() {
            let mut utf16_buf = [0u16; 2];
            let slice = ch.encode_utf16(&mut utf16_buf);
            unsafe {
                let down = CGEventCreateKeyboardEvent(src, 0, true);
                if !down.is_null() {
                    CGEventSetFlags(down, 0);
                    CGEventKeyboardSetUnicodeString(down, slice.len(), slice.as_ptr());
                    dispatch(down, valid_pid);
                }
                let up = CGEventCreateKeyboardEvent(src, 0, false);
                if !up.is_null() {
                    CGEventSetFlags(up, 0);
                    dispatch(up, valid_pid);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
    }

    pub fn type_unicode(text: &str, target_pid: Option<i32>) {
        let valid_pid = target_pid.filter(|&p| p > 0);
        let src_guard = private_event_source();
        let src = source_ptr(&src_guard);
        for op in plan_text_segments(text) {
            match op {
                TextInputOp::Return => emit_virtual_key(src, K_VK_RETURN, 12, valid_pid),
                TextInputOp::Tab => emit_virtual_key(src, K_VK_TAB, 12, valid_pid),
                TextInputOp::Text(seg) => {
                    let use_pasteboard = !seg.is_ascii() || seg.chars().count() > 16;
                    if !use_pasteboard || !paste_via_clipboard(src, &seg, valid_pid) {
                        type_chars_unicode(src, &seg, valid_pid);
                    }
                }
            }
        }
    }

    #[cfg(test)]
    pub(super) fn parse_key_spec(key_spec: &str) -> Result<(u16, u64)> {
        super::parse_key_spec(key_spec)
    }

    pub fn press_key(key_spec: &str, target_pid: Option<i32>) -> Result<()> {
        let (keycode, flags) = super::parse_key_spec(key_spec)?;
        let valid_pid = target_pid.filter(|&p| p > 0);
        let src_guard = private_event_source();
        let src = source_ptr(&src_guard);
        emit_key_combo(src, keycode, flags, valid_pid);
        Ok(())
    }

    pub fn scroll(
        x: Option<f64>,
        y: Option<f64>,
        delta_y: i32,
        delta_x: i32,
        target_pid: Option<i32>,
        target_window_id: Option<u32>,
        preserve_user_cursor: bool,
    ) {
        let valid_pid = target_pid.filter(|&p| p > 0);
        let src_guard = private_event_source();
        let src = source_ptr(&src_guard);
        unsafe {
            let saved = if preserve_user_cursor && valid_pid.is_none() {
                Some(current_hardware_cursor())
            } else {
                None
            };
            if let (Some(cx), Some(cy)) = (x, y) {
                let move_ev = CGEventCreateMouseEvent(
                    src,
                    K_CG_EVENT_MOUSE_MOVED,
                    CGPoint { x: cx, y: cy },
                    K_CG_MOUSE_BUTTON_LEFT,
                );
                tag_target_window(move_ev, target_window_id);
                dispatch(move_ev, valid_pid);
            }
            let scroll_ev = CGEventCreateScrollWheelEvent2(
                src,
                K_CG_SCROLL_EVENT_UNIT_LINE,
                2,
                delta_y,
                delta_x,
                0,
            );
            tag_target_window(scroll_ev, target_window_id);
            dispatch(scroll_ev, valid_pid);
            if let Some(orig) = saved {
                std::thread::sleep(std::time::Duration::from_millis(25));
                let _ = CGWarpMouseCursorPosition(orig);
            }
        }
    }
}

/// Evaluates an async JavaScript function body directly inside a macOS `WKWebView`
/// via `callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:`
/// in `WKContentWorld.pageWorld`, bypassing CSP (`connect-src`, `unsafe-eval`),
/// CORS, and mixed-content restrictions.
///
/// Must be called on the macOS main thread (e.g. inside Tauri's `Webview::with_webview`).
#[cfg(target_os = "macos")]
pub fn eval_wkwebview_async(
    raw_wkwebview_ptr: *mut std::ffi::c_void,
    async_fn_body: &str,
    on_done: impl FnOnce(std::result::Result<String, String>) + Send + 'static,
) {
    use objc2::runtime::AnyObject;
    use objc2::MainThreadMarker;
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::{WKContentWorld, WKWebView};

    let cb_cell = Arc::new(std::sync::Mutex::new(Some(on_done)));
    let finish = |res: std::result::Result<String, String>| {
        if let Ok(mut guard) = cb_cell.lock()
            && let Some(cb) = guard.take()
        {
            cb(res);
        }
    };

    if raw_wkwebview_ptr.is_null() {
        finish(Err("Native WKWebView pointer is null.".to_string()));
        return;
    }
    let Some(mtm) = MainThreadMarker::new() else {
        finish(Err(
            "WKWebView evaluation must execute on the macOS main thread.".to_string(),
        ));
        return;
    };

    let cb_block = cb_cell.clone();
    let handler = block2::RcBlock::new(move |val: *mut AnyObject, err: *mut NSError| {
        let outcome = if !err.is_null() {
            let err_ref = unsafe { &*err };
            let js_msg = err_ref
                .userInfo()
                .objectForKey(&NSString::from_str("WKJavaScriptExceptionMessage"))
                .and_then(|obj| obj.downcast_ref::<NSString>().map(|s| s.to_string()));
            let desc = match js_msg {
                Some(msg) if !msg.trim().is_empty() => msg,
                _ => err_ref.localizedDescription().to_string(),
            };
            Err(desc)
        } else if !val.is_null() {
            let obj_ref = unsafe { &*val };
            if let Some(ns_str) = obj_ref.downcast_ref::<NSString>() {
                Ok(ns_str.to_string())
            } else {
                Ok(format!(
                    "{{\"ok\":true,\"value\":{}}}",
                    serde_json::to_string(&format!("{obj_ref:?}"))
                        .unwrap_or_else(|_| "\"\"".to_string())
                ))
            }
        } else {
            Ok("{\"ok\":true,\"value\":null}".to_string())
        };
        if let Ok(mut guard) = cb_block.lock()
            && let Some(cb) = guard.take()
        {
            cb(outcome);
        }
    });

    unsafe {
        let wk: &WKWebView = &*(raw_wkwebview_ptr as *const WKWebView);
        let world = WKContentWorld::pageWorld(mtm);
        let js_ns = NSString::from_str(async_fn_body);
        wk.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &js_ns,
            None,
            None,
            &world,
            Some(&handler),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Live macOS GUI probe; run with --ignored --nocapture"]
    fn real_macos_background_cua_e2e() {
        use std::io::Read;
        use std::process::Stdio;

        let swift_src = r#"
import Cocoa
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let win = NSWindow(
    contentRect: NSRect(x: 220, y: 220, width: 420, height: 280),
    styleMask: [.titled, .closable],
    backing: .buffered,
    defer: false
)
win.title = "ORRERY_BG_E2E_TARGET"
let view = NSView(frame: NSRect(x: 0, y: 0, width: 420, height: 280))
view.wantsLayer = true
view.layer?.backgroundColor = NSColor(red: 0.12, green: 0.72, blue: 0.36, alpha: 1.0).cgColor
var clicks = 0
class H: NSObject {
    var f: () -> Void
    init(_ f: @escaping () -> Void) { self.f = f }
    @objc func go(_ s: Any?) { f() }
}
let h = H {
    clicks += 1
    print("EVENT:CLICK=\(clicks)")
    fflush(stdout)
}
let btn = NSButton(title: "BG_BTN", target: h, action: #selector(H.go(_:)))
btn.frame = NSRect(x: 110, y: 120, width: 200, height: 48)
view.addSubview(btn)
let field = NSTextField(frame: NSRect(x: 60, y: 48, width: 300, height: 32))
view.addSubview(field)
win.contentView = view
win.orderBack(nil)
win.makeFirstResponder(field)
DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
    print("READY wid=\(win.windowNumber)")
    fflush(stdout)
}
var lastText = ""
Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
    if field.stringValue != lastText {
        lastText = field.stringValue
        print("EVENT:TEXT=\(lastText)")
        fflush(stdout)
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 8.0) { NSApp.terminate(nil) }
app.run()
"#;
        let script_path =
            std::env::temp_dir().join(format!("orrery_bg_e2e_{}.swift", uuid::Uuid::new_v4()));
        std::fs::write(&script_path, swift_src).unwrap();

        let front_before = String::from_utf8_lossy(
            &Command::new("osascript")
                .args([
                    "-e",
                    "tell application \"System Events\" to get name of first application process whose frontmost is true",
                ])
                .output()
                .unwrap()
                .stdout,
        )
        .trim()
        .to_string();

        let mouse_before = unsafe {
            let ev = macos_cg::current_hardware_cursor_pub();
            (ev.0.round() as i32, ev.1.round() as i32)
        };

        let mut child = Command::new("swift")
            .arg(&script_path)
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn swift background host");

        // Wait until target window appears in MacComputerUse::list_windows()
        let cu = MacComputerUse::new();
        let mut target_win: Option<WindowInfo> = None;
        for _ in 0..40 {
            if let Ok(wins) = cu.list_windows()
                && let Some(w) = wins.into_iter().find(|w| w.title == "ORRERY_BG_E2E_TARGET")
            {
                target_win = Some(w);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(120));
        }
        let target = target_win.expect("MacComputerUse::list_windows must find background target");
        println!(
            "FOUND target window: wid={} pid={} onscreen={} bounds=({},{},{}x{})",
            target.window_id, target.pid, target.onscreen, target.x, target.y, target.width, target.height
        );

        // 1. Isolated screenshot via MacComputerUse::execute_action
        let shot = cu
            .execute_action(ComputerActionInput {
                action: "screenshot",
                window_id: Some(target.window_id),
                prefer_non_conflicting: true,
                ..Default::default()
            })
            .expect("isolated window screenshot must succeed");
        let b64 = shot.screenshot_base64.expect("must return base64 PNG");
        let png = base64::engine::general_purpose::STANDARD
            .decode(&b64)
            .expect("valid base64");
        assert!(png.len() > 1000 && png[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        println!("1. ISOLATED SCREENSHOT OK: {} bytes PNG ({})", png.len(), shot.message);

        // 2. Background click on button in window-local coordinates (210, height - 144)
        let btn_local_y = target.height - 144.0;
        let click_res = cu
            .execute_action(ComputerActionInput {
                action: "left_click",
                window_id: Some(target.window_id),
                x: Some(210.0),
                y: Some(btn_local_y),
                prefer_non_conflicting: true,
                ..Default::default()
            })
            .expect("background left_click must succeed");
        println!("2. BG CLICK RESULT: {}", click_res.message);

        // 3. Background type_text into text field in window-local coordinates (210, height - 64)
        let field_local_y = target.height - 64.0;
        let type_res = cu
            .execute_action(ComputerActionInput {
                action: "type_text",
                window_id: Some(target.window_id),
                x: Some(210.0),
                y: Some(field_local_y),
                text: Some("OrreryBG"),
                prefer_non_conflicting: true,
                ..Default::default()
            })
            .expect("background type_text must succeed");
        println!("3. BG TYPE RESULT: {}", type_res.message);

        std::thread::sleep(std::time::Duration::from_millis(300));

        let front_after = String::from_utf8_lossy(
            &Command::new("osascript")
                .args([
                    "-e",
                    "tell application \"System Events\" to get name of first application process whose frontmost is true",
                ])
                .output()
                .unwrap()
                .stdout,
        )
        .trim()
        .to_string();
        let mouse_after = unsafe {
            let ev = macos_cg::current_hardware_cursor_pub();
            (ev.0.round() as i32, ev.1.round() as i32)
        };

        let _ = child.kill();
        let mut child_out = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            let _ = stdout.read_to_string(&mut child_out);
        }
        let _ = child.wait();
        let _ = std::fs::remove_file(&script_path);

        println!("4. FOREGROUND before='{front_before}' after='{front_after}'");
        println!("5. MOUSE before={mouse_before:?} after={mouse_after:?}");
        println!("6. CHILD EVENTS:\n{child_out}");

        assert_eq!(front_before, front_after, "User foreground app must NOT change");
        assert_eq!(mouse_before, mouse_after, "User physical mouse must NOT move");
        assert!(
            child_out.contains("EVENT:CLICK=1"),
            "Buried background window must receive button click: {child_out}"
        );
        assert!(
            child_out.contains("EVENT:TEXT=OrreryBG"),
            "Buried background window must receive typed text: {child_out}"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Live macOS non-AX canvas probe; run with --ignored --nocapture"]
    fn real_macos_non_ax_canvas_cua_e2e() {
        use std::io::Read;
        use std::process::Stdio;

        // Custom NSView with ZERO AXButtons (simulates Flutter / Electron / Canvas apps like 如流)
        let swift_src = r#"
import Cocoa
let app = NSApplication.shared
app.setActivationPolicy(.regular)
class CanvasView: NSView {
    override func mouseDown(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        let yTop = bounds.height - p.y
        print("CANVAS_CLICK local=(\(Int(p.x.rounded())),\(Int(yTop.rounded())))")
        fflush(stdout)
    }
}
let win = NSWindow(
    contentRect: NSRect(x: 240, y: 240, width: 420, height: 280),
    styleMask: [.titled, .closable],
    backing: .buffered,
    defer: false
)
win.title = "ORRERY_CANVAS_E2E"
let view = CanvasView(frame: NSRect(x: 0, y: 0, width: 420, height: 280))
view.wantsLayer = true
view.layer?.backgroundColor = NSColor(red: 0.2, green: 0.45, blue: 0.85, alpha: 1.0).cgColor
win.contentView = view
win.orderBack(nil)
DispatchQueue.main.asyncAfter(deadline: .now() + 8.0) { NSApp.terminate(nil) }
app.run()
"#;
        let script_path = std::env::temp_dir().join(format!(
            "orrery_canvas_e2e_{}.swift",
            uuid::Uuid::new_v4()
        ));
        std::fs::write(&script_path, swift_src).unwrap();

        let mouse_before = unsafe {
            let ev = macos_cg::current_hardware_cursor_pub();
            (ev.0.round() as i32, ev.1.round() as i32)
        };

        let mut child = Command::new("swift")
            .arg(&script_path)
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn canvas host");

        let cu = MacComputerUse::new();
        let mut target_win: Option<WindowInfo> = None;
        for _ in 0..40 {
            if let Ok(wins) = cu.list_windows()
                && let Some(w) = wins.into_iter().find(|w| w.title == "ORRERY_CANVAS_E2E")
            {
                target_win = Some(w);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(120));
        }
        let target = target_win.expect("must discover non-AX canvas window");
        println!(
            "FOUND canvas wid={} pid={} onscreen={} bounds=({},{},{}x{})",
            target.window_id, target.pid, target.onscreen, target.x, target.y, target.width, target.height
        );

        // Click at window-local (180, 150) — note titlebar is ~28px so content-local yTop ~122
        let res = cu
            .execute_action(ComputerActionInput {
                action: "left_click",
                window_id: Some(target.window_id),
                x: Some(180.0),
                y: Some(150.0),
                prefer_non_conflicting: true,
                ..Default::default()
            })
            .expect("Tier-2 HID click on occluded non-AX canvas must succeed");
        println!("CLICK RESULT: {}", res.message);

        std::thread::sleep(std::time::Duration::from_millis(200));
        let mouse_after = unsafe {
            let ev = macos_cg::current_hardware_cursor_pub();
            (ev.0.round() as i32, ev.1.round() as i32)
        };

        let _ = child.kill();
        let mut child_out = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            let _ = stdout.read_to_string(&mut child_out);
        }
        let _ = child.wait();
        let _ = std::fs::remove_file(&script_path);

        println!("MOUSE before={mouse_before:?} after={mouse_after:?}");
        println!("CANVAS EVENTS:\n{child_out}");

        assert!(
            (mouse_before.0 - mouse_after.0).abs() <= 2
                && (mouse_before.1 - mouse_after.1).abs() <= 2,
            "Physical mouse cursor must snap back to original position: before={mouse_before:?} after={mouse_after:?}"
        );
        assert!(
            child_out.contains("CANVAS_CLICK local=(180,"),
            "Non-AX canvas window must receive exact click at x=180: {child_out}"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Live macOS 3-mode (DryRun + Background + Drive) + Doctor + CGEventTap E2E probe"]
    fn real_macos_freefall_three_modes_e2e() {
        use crate::input_tap::UserInputMonitor;
        use std::io::Read;
        use std::process::Stdio;
        use std::sync::Arc;

        let cu = MacComputerUse::new();

        // 0. Permissions Doctor + real listen-only CGEventTap startup check
        let monitor = Arc::new(UserInputMonitor::new());
        monitor.set_callback(|_evt| {});
        let tap_started = monitor.ensure_started();
        std::thread::sleep(std::time::Duration::from_millis(80));
        let tap_active = monitor.is_active();
        let doc = cu.doctor_status(tap_active);
        println!(
            "DOCTOR: accessibility={} screen_recording={} input_monitoring={} tap_started={} tap_active={} windows={} hints={:?}",
            doc.accessibility,
            doc.screen_recording,
            doc.input_monitoring,
            tap_started,
            doc.event_tap_active,
            doc.window_count,
            doc.hints
        );
        assert!(doc.accessibility, "Accessibility must be enabled for live E2E");
        assert!(doc.screen_recording, "Screen Recording must be enabled for live E2E");
        if doc.input_monitoring {
            assert!(tap_active, "Listen-only CGEventTap must be active when Input Monitoring is granted");
        }
        monitor.stop();

        // Spawn a real macOS AppKit window with a button ("TapMe") and text field, initially behind current app
        let swift_src = r#"
import Cocoa
let app = NSApplication.shared
app.setActivationPolicy(.regular)
class Handler: NSObject, NSTextFieldDelegate {
    var clicks = 0
    @objc func clicked(_ sender: Any?) {
        clicks += 1
        print("EVENT:CLICK=\(clicks)")
        fflush(stdout)
    }
    func controlTextDidChange(_ obj: Notification) {
        if let tf = obj.object as? NSTextField {
            print("EVENT:TEXT=\(tf.stringValue)")
            fflush(stdout)
        }
    }
}
let handler = Handler()
let win = NSWindow(
    contentRect: NSRect(x: 200, y: 260, width: 420, height: 260),
    styleMask: [.titled, .closable],
    backing: .buffered,
    defer: false
)
win.title = "ORRERY_3MODE_E2E"
let btn = NSButton(frame: NSRect(x: 40, y: 150, width: 180, height: 48))
btn.title = "TapMe"
btn.bezelStyle = .rounded
btn.target = handler
btn.action = #selector(Handler.clicked(_:))
let tf = NSTextField(frame: NSRect(x: 40, y: 70, width: 320, height: 32))
tf.placeholderString = "BackgroundInput"
tf.delegate = handler
win.contentView?.addSubview(btn)
win.contentView?.addSubview(tf)
win.makeFirstResponder(tf)
win.orderBack(nil)
DispatchQueue.main.asyncAfter(deadline: .now() + 12.0) { NSApp.terminate(nil) }
app.run()
"#;
        let script_path = std::env::temp_dir().join(format!(
            "orrery_3mode_e2e_{}.swift",
            uuid::Uuid::new_v4()
        ));
        std::fs::write(&script_path, swift_src).unwrap();

        let front_before = String::from_utf8_lossy(
            &Command::new("osascript")
                .args([
                    "-e",
                    "tell application \"System Events\" to get name of first process whose frontmost is true",
                ])
                .output()
                .map(|o| o.stdout)
                .unwrap_or_default(),
        )
        .trim()
        .to_string();

        let mut child = Command::new("swift")
            .arg(&script_path)
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn 3-mode test app");

        let mut target_win: Option<WindowInfo> = None;
        for _ in 0..45 {
            if let Ok(wins) = cu.list_windows()
                && let Some(w) = wins.into_iter().find(|w| w.title == "ORRERY_3MODE_E2E")
            {
                target_win = Some(w);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(120));
        }
        let target = target_win.expect("must discover 3-mode AppKit window");
        println!(
            "TARGET wid={} pid={} bounds=({},{},{}x{})",
            target.window_id, target.pid, target.x, target.y, target.width, target.height
        );

        // 1. find_element + inspect_region (retry briefly while freshly spawned AppKit registers AX tree)
        let mut found_res = None;
        let mut first_match = None;
        for _ in 0..8 {
            let res = cu
                .execute_action(ComputerActionInput {
                    action: "find_element",
                    window_id: Some(target.window_id),
                    target_pid: Some(target.pid),
                    query: Some("TapMe"),
                    execution_mode: ComputerUseMode::Background,
                    ..Default::default()
                })
                .expect("find_element must succeed");
            let found_json: serde_json::Value =
                serde_json::from_str(&res.message).expect("find_element JSON");
            if let Some(m) = found_json["matches"]
                .as_array()
                .and_then(|arr| arr.first())
                .cloned()
            {
                found_res = Some(res);
                first_match = Some(m);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(120));
        }
        let found_res = found_res.expect("find_element must locate TapMe button");
        let first_match = first_match.expect("TapMe match");
        let bx = first_match["center_x"].as_f64().unwrap();
        let by = first_match["center_y"].as_f64().unwrap();
        println!(
            "FIND_ELEMENT OK: via={} ms={} match=({bx:.0},{by:.0}) path={}",
            found_res.via, found_res.timing.observe_ms, first_match["ax_path"]
        );

        let inspect_res = cu
            .execute_action(ComputerActionInput {
                action: "inspect_region",
                window_id: Some(target.window_id),
                x: Some((bx - 60.0).max(0.0)),
                y: Some((by - 30.0).max(0.0)),
                width: Some(160.0),
                height: Some(80.0),
                execution_mode: ComputerUseMode::Background,
                ..Default::default()
            })
            .expect("inspect_region must succeed");
        let crop_bytes = base64::engine::general_purpose::STANDARD
            .decode(inspect_res.screenshot_base64.as_ref().expect("crop png"))
            .expect("crop base64");
        assert!(crop_bytes.starts_with(&[0x89, b'P', b'N', b'G']));
        println!("INSPECT_REGION OK: {} bytes in {}ms", crop_bytes.len(), inspect_res.timing.observe_ms);

        // 2. MODE 1: DRY-RUN (预演) — MUST NOT POST ANY OS INPUT
        let dry_res = cu
            .execute_action(ComputerActionInput {
                action: "left_click",
                window_id: Some(target.window_id),
                target_pid: Some(target.pid),
                x: Some(bx),
                y: Some(by),
                execution_mode: ComputerUseMode::DryRun,
                ..Default::default()
            })
            .expect("DryRun click must succeed");
        assert_eq!(dry_res.via, "dry-run");
        assert!(dry_res.message.contains("[Dry-run]"));
        assert!(dry_res.screenshot_base64.is_some());
        println!("MODE 1 (DRY-RUN) OK: {}", dry_res.message);

        // 3. MODE 2: BACKGROUND (后台) — AXPress click + PID keyboard WITHOUT stealing foreground
        let bg_click = cu
            .execute_action(ComputerActionInput {
                action: "left_click",
                window_id: Some(target.window_id),
                target_pid: Some(target.pid),
                x: Some(bx),
                y: Some(by),
                prefer_non_conflicting: true,
                execution_mode: ComputerUseMode::Background,
                ..Default::default()
            })
            .expect("Background click must succeed");
        println!("MODE 2 (BACKGROUND CLICK) OK: via={} {}", bg_click.via, bg_click.message);
        assert_eq!(bg_click.via, "ax_press");

        let bg_type = cu
            .execute_action(ComputerActionInput {
                action: "type_text",
                window_id: Some(target.window_id),
                target_pid: Some(target.pid),
                text: Some("Orrery3Modes"),
                prefer_non_conflicting: true,
                execution_mode: ComputerUseMode::Background,
                ..Default::default()
            })
            .expect("Background type_text must succeed");
        println!("MODE 2 (BACKGROUND TYPE) OK: via={} {}", bg_type.via, bg_type.message);

        let front_after_bg = String::from_utf8_lossy(
            &Command::new("osascript")
                .args([
                    "-e",
                    "tell application \"System Events\" to get name of first process whose frontmost is true",
                ])
                .output()
                .map(|o| o.stdout)
                .unwrap_or_default(),
        )
        .trim()
        .to_string();
        println!("FOREGROUND before='{front_before}' after_bg='{front_after_bg}'");

        // 4. MODE 3: DRIVE (接管) — Real HID click raises target window and delivers click #2
        let drive_click = cu
            .execute_action(ComputerActionInput {
                action: "left_click",
                window_id: Some(target.window_id),
                target_pid: Some(target.pid),
                x: Some(bx),
                y: Some(by),
                prefer_non_conflicting: false,
                execution_mode: ComputerUseMode::Drive,
                ..Default::default()
            })
            .expect("Drive click must succeed");
        println!("MODE 3 (DRIVE CLICK) OK: via={} {}", drive_click.via, drive_click.message);
        assert!(
            drive_click.via == "hid_click" || drive_click.via == "hid_click_raised",
            "Drive mode must use real HID delivery, got {}",
            drive_click.via
        );

        // 5. send_to_back — cleanly hides/returns the raised app to background
        let back_res = cu
            .execute_action(ComputerActionInput {
                action: "send_to_back",
                window_id: Some(target.window_id),
                target_pid: Some(target.pid),
                execution_mode: ComputerUseMode::Background,
                ..Default::default()
            })
            .expect("send_to_back must succeed");
        println!("SEND_TO_BACK OK: via={} {}", back_res.via, back_res.message);
        assert_eq!(back_res.via, "appkit-hide");

        std::thread::sleep(std::time::Duration::from_millis(200));
        let _ = child.kill();
        let mut child_out = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            let _ = stdout.read_to_string(&mut child_out);
        }
        let _ = child.wait();
        let _ = std::fs::remove_file(&script_path);

        println!("CHILD EVENTS:\n{child_out}");
        assert!(
            child_out.contains("EVENT:CLICK=1") && child_out.contains("EVENT:CLICK=2"),
            "Expected exactly 2 real clicks (Background #1 + Drive #2; DryRun must produce 0): {child_out}"
        );
        assert!(
            !child_out.contains("EVENT:CLICK=3"),
            "DryRun must NOT post any OS click! Got 3 clicks: {child_out}"
        );
        assert!(
            child_out.contains("EVENT:TEXT=Orrery3Modes"),
            "Background type_text must deliver exact text to unfocused field: {child_out}"
        );
        if !front_before.is_empty() && !front_after_bg.is_empty() {
            assert_eq!(
                front_before, front_after_bg,
                "Background mode must not steal foreground focus"
            );
        }
    }

    #[test]
    fn screen_info_returns_positive_finite_dimensions() {
        let cu = MacComputerUse::new();
        let info = cu.screen_info();
        assert!(info.logical_width.is_finite() && info.logical_width > 0.0);
        assert!(info.logical_height.is_finite() && info.logical_height > 0.0);
    }

    #[test]
    fn list_windows_and_isolated_window_capture_work_without_desktop_interference() {
        let cu = MacComputerUse::new();
        let wins = cu.list_windows().expect("list_windows should not error");
        for w in &wins {
            assert!(w.window_id > 0, "native CGWindowInfo must provide window_id");
            assert!(w.pid > 0);
            assert!(w.width.is_finite() && w.width >= 80.0);
            assert!(w.height.is_finite() && w.height >= 60.0);
        }

        // Verify coordinate translation between window-local and global coordinates
        let sample = WindowInfo {
            window_id: 42,
            pid: 100,
            app_name: "Demo".into(),
            title: "Main".into(),
            x: 120.0,
            y: 45.0,
            width: 800.0,
            height: 600.0,
            onscreen: false,
        };
        assert_eq!(translate_point(50.0, 80.0, Some(&sample)), (170.0, 125.0));
        assert_eq!(translate_point(50.0, 80.0, None), (50.0, 80.0));

        // Prefer testing an offscreen/background window if present to verify desktop-independent capture
        if let Some(target) = wins
            .iter()
            .find(|w| !w.onscreen && !w.title.is_empty())
            .or_else(|| wins.first())
        {
            match cu.capture_window_screenshot(target) {
                Ok((b64, info)) => {
                    assert_eq!(info.logical_width, target.width);
                    assert_eq!(info.logical_height, target.height);
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(&b64)
                        .expect("window screenshot must be valid base64");
                    assert!(
                        bytes.len() >= 8
                            && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
                        "window screenshot must be a valid PNG"
                    );
                }
                Err(e) => {
                    assert!(
                        matches!(e, CoreError::Permission(_) | CoreError::Tool(_) | CoreError::Io(_)),
                        "unexpected capture error: {e:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn list_windows_succeeds_gracefully() {
        let cu = MacComputerUse::new();
        let wins = cu.list_windows().expect("list_windows should not error");
        for w in &wins {
            assert!(w.width.is_finite());
            assert!(w.height.is_finite());
        }
    }

    #[test]
    fn accessibility_status_and_inspect_ui_tree_handle_permissions_gracefully() {
        let cu = MacComputerUse::new();
        let trusted = cu.is_accessibility_trusted();

        // Invalid PID always returns clean error
        assert!(cu.inspect_ui_tree(0, 50).is_err());
        assert!(cu.inspect_ui_tree(-1, 50).is_err());

        // Inspecting current process works gracefully whether or not AX permission is granted
        let self_pid = std::process::id() as i32;
        let res = cu.inspect_ui_tree(self_pid, 20);
        if trusted {
            assert!(res.is_ok(), "trusted process should inspect cleanly: {res:?}");
        } else {
            assert!(
                matches!(res, Err(CoreError::Permission(_))),
                "untrusted process should return Permission error, got: {res:?}"
            );
        }
    }

    #[test]
    fn capture_screenshot_base64_returns_valid_png_or_clean_error() {
        let cu = MacComputerUse::new();
        match cu.capture_screenshot_base64() {
            Ok(b64) => {
                assert!(!b64.is_empty(), "base64 screenshot must not be empty");
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(&b64)
                    .expect("screenshot must be valid base64");
                assert!(
                    bytes.len() >= 8 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
                    "decoded screenshot must have valid PNG magic header"
                );
            }
            Err(e) => {
                assert!(
                    matches!(e, CoreError::Permission(_) | CoreError::Tool(_) | CoreError::Io(_)),
                    "unexpected error type: {e:?}"
                );
            }
        }
    }

    #[test]
    fn emergency_stop_blocks_every_action_and_reset_restores() {
        let cu = MacComputerUse::new();
        let clone = cu.clone();

        cu.trigger_emergency_stop();
        assert!(cu.is_stopped());
        assert!(clone.is_stopped(), "cloned controller must share stop flag");

        let blocked_actions = [
            ComputerActionInput {
                action: "click",
                x: Some(10.0),
                y: Some(10.0),
                ..Default::default()
            },
            ComputerActionInput {
                action: "left_click",
                x: Some(10.0),
                y: Some(10.0),
                ..Default::default()
            },
            ComputerActionInput {
                action: "double_click",
                x: Some(10.0),
                y: Some(10.0),
                ..Default::default()
            },
            ComputerActionInput {
                action: "right_click",
                x: Some(10.0),
                y: Some(10.0),
                ..Default::default()
            },
            ComputerActionInput {
                action: "move",
                x: Some(50.0),
                y: Some(50.0),
                ..Default::default()
            },
            ComputerActionInput {
                action: "move_cursor",
                x: Some(50.0),
                y: Some(50.0),
                ..Default::default()
            },
            ComputerActionInput {
                action: "type_text",
                text: Some("hello"),
                ..Default::default()
            },
            ComputerActionInput {
                action: "key_press",
                key: Some("Return"),
                ..Default::default()
            },
            ComputerActionInput {
                action: "scroll",
                delta_y: Some(-3),
                ..Default::default()
            },
            ComputerActionInput {
                action: "ax_press",
                target_pid: Some(1),
                ax_path: Some("0.0"),
                ..Default::default()
            },
            ComputerActionInput {
                action: "ax_set_value",
                target_pid: Some(1),
                ax_path: Some("0.0"),
                text: Some("abc"),
                ..Default::default()
            },
            ComputerActionInput {
                action: "screenshot",
                ..Default::default()
            },
            ComputerActionInput {
                action: "list_windows",
                ..Default::default()
            },
            ComputerActionInput {
                action: "inspect_ax_tree",
                target_pid: Some(1),
                ..Default::default()
            },
            ComputerActionInput {
                action: "hide_cursor",
                ..Default::default()
            },
        ];

        for input in blocked_actions {
            let action = input.action;
            let err = cu.execute_action(input);
            assert!(
                matches!(err, Err(CoreError::Permission(_))),
                "action '{action}' must be blocked with Permission error during emergency stop, got: {err:?}"
            );
        }

        assert!(matches!(
            cu.capture_screenshot_base64(),
            Err(CoreError::Permission(_))
        ));

        cu.reset_emergency_stop();
        assert!(!cu.is_stopped());
        assert!(!clone.is_stopped());

        // Safe non-mutating cursor overlay actions succeed after reset
        let moved = cu
            .execute_action(ComputerActionInput {
                action: "move_cursor",
                x: Some(120.0),
                y: Some(240.0),
                ..Default::default()
            })
            .expect("move_cursor should succeed after reset");
        let cur = moved.cursor.expect("cursor event expected");
        assert_eq!(cur.x, 120.0);
        assert_eq!(cur.y, 240.0);
        assert!(cur.visible);

        let moved_alias = cu
            .execute_action(ComputerActionInput {
                action: "move",
                x: Some(30.0),
                y: Some(40.0),
                ..Default::default()
            })
            .expect("move alias should succeed after reset");
        assert_eq!(moved_alias.cursor.unwrap().action, "move");

        let hidden = cu
            .execute_action(ComputerActionInput {
                action: "hide_cursor",
                ..Default::default()
            })
            .expect("hide_cursor should succeed after reset");
        assert!(!hidden.cursor.unwrap().visible);
    }

    #[test]
    fn execute_action_validates_required_arguments_and_coordinates() {
        let cu = MacComputerUse::new();

        assert!(cu
            .execute_action(ComputerActionInput {
                action: "left_click",
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "left_click",
                x: Some(f64::NAN),
                y: Some(10.0),
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "move_cursor",
                x: Some(f64::INFINITY),
                y: Some(0.0),
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "type_text",
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "key_press",
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "inspect_ax_tree",
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "ax_press",
                target_pid: Some(123),
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "ax_set_value",
                target_pid: Some(123),
                ax_path: Some("0.1"),
                ..Default::default()
            })
            .is_err());
        assert!(cu
            .execute_action(ComputerActionInput {
                action: "unknown_action",
                ..Default::default()
            })
            .is_err());
    }

    #[test]
    fn computer_use_tool_definitions_schema_is_valid() {
        let defs = computer_use_tool_definitions();
        assert_eq!(defs.len(), 1);
        let def = &defs[0];
        assert_eq!(def.name, "computer_use");
        assert!(!def.description.is_empty());
        assert_eq!(def.input_schema["type"], "object");
        assert_eq!(def.input_schema["required"], json!(["action"]));

        let props = def.input_schema["properties"]
            .as_object()
            .expect("properties must be object");
        for key in [
            "action",
            "window_id",
            "app_name",
            "x",
            "y",
            "from_x",
            "from_y",
            "duration_ms",
            "text",
            "key",
            "delta_y",
            "delta_x",
            "target_pid",
        ] {
            assert!(props.contains_key(key), "missing property '{key}'");
        }
        assert!(
            !props.contains_key("ax_path"),
            "primary visual-grounding schema should not advertise ax_path"
        );

        let actions: Vec<&str> = props["action"]["enum"]
            .as_array()
            .expect("action enum must be array")
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        for expected in [
            "screenshot",
            "list_windows",
            "inspect_region",
            "find_element",
            "move_cursor",
            "left_click",
            "double_click",
            "right_click",
            "drag",
            "type_text",
            "key_press",
            "scroll",
            "wait",
            "hide_cursor",
        ] {
            assert!(
                actions.contains(&expected),
                "schema enum missing action '{expected}'"
            );
        }
        assert!(
            !actions.contains(&"inspect_ax_tree"),
            "primary visual CUA schema must not push Accessibility Tree actions"
        );
    }

    #[test]
    fn dry_run_mode_reports_preview_without_posting_os_input() {
        let cu = MacComputerUse::new();
        let res = cu
            .execute_action(ComputerActionInput {
                action: "move_cursor",
                x: Some(240.0),
                y: Some(180.0),
                execution_mode: ComputerUseMode::DryRun,
                ..Default::default()
            })
            .expect("dry-run move_cursor must succeed");
        assert_eq!(res.via, "dry-run");
        let cur = res.cursor.expect("dry-run cursor preview expected");
        assert_eq!(cur.mode, "dry_run");
        assert_eq!(cur.via.as_deref(), Some("dry-run"));
        assert!(cur.visible);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_ax_path_and_key_spec_parsers_validate_inputs() {
        assert_eq!(macos_ax::parse_ax_path("0").unwrap(), vec![0]);
        assert_eq!(macos_ax::parse_ax_path("0.1.3").unwrap(), vec![0, 1, 3]);
        assert!(macos_ax::parse_ax_path("").is_err());
        assert!(macos_ax::parse_ax_path("0.abc.1").is_err());
        assert!(macos_ax::parse_ax_path("0..1").is_err());
        assert!(macos_ax::parse_ax_path("-1").is_err());

        let (code, flags) = macos_cg::parse_key_spec("Return").unwrap();
        assert_eq!((code, flags), (36, 0));

        let (code, flags) = macos_cg::parse_key_spec("Cmd+C").unwrap();
        assert_eq!(code, 8);
        assert_ne!(flags, 0);

        let (code, flags) = macos_cg::parse_key_spec("Cmd+Shift+Z").unwrap();
        assert_eq!(code, 6);
        assert_eq!(flags, 0x0010_0000 | 0x0002_0000);

        let (code, flags) = macos_cg::parse_key_spec("Ctrl+Alt+Tab").unwrap();
        assert_eq!(code, 48);
        assert_eq!(flags, 0x0004_0000 | 0x0008_0000);

        // Plus key variants (Cmd++, Cmd+Plus, +)
        let (code, flags) = macos_cg::parse_key_spec("Cmd++").unwrap();
        assert_eq!(code, 24);
        assert_eq!(flags, 0x0010_0000 | 0x0002_0000);
        let (code, flags) = macos_cg::parse_key_spec("Cmd+Plus").unwrap();
        assert_eq!(code, 24);
        assert_eq!(flags, 0x0010_0000 | 0x0002_0000);
        let (code, flags) = macos_cg::parse_key_spec("+").unwrap();
        assert_eq!(code, 24);
        assert_eq!(flags, 0x0002_0000);

        // UTF-16 chunking must never split emoji surrogate pairs at the 16-unit boundary
        let emoji_boundary = format!("{}🎉🚀", "a".repeat(15));
        let utf16: Vec<u16> = emoji_boundary.encode_utf16().collect();
        let chunks = macos_cg::split_utf16_chunks(&utf16, 16);
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].len(), 15);
        let reconstructed: String = chunks
            .iter()
            .map(|c| String::from_utf16(c).expect("each chunk must be valid UTF-16"))
            .collect();
        assert_eq!(reconstructed, emoji_boundary);

        // Window parser must preserve titles containing "||"
        let sample_wins = "123||Chrome||Fix a || b — GitHub||10||20||1200||800\n";
        let parsed_wins = parse_windows_output(sample_wins);
        assert_eq!(parsed_wins.len(), 1);
        assert_eq!(parsed_wins[0].pid, 123);
        assert_eq!(parsed_wins[0].app_name, "Chrome");
        assert_eq!(parsed_wins[0].title, "Fix a || b — GitHub");
        assert_eq!(parsed_wins[0].width, 1200.0);
        assert_eq!(parsed_wins[0].height, 800.0);

        assert!(macos_cg::parse_key_spec("").is_err());
        assert!(macos_cg::parse_key_spec("Cmd+UnknownKey").is_err());
        assert!(macos_cg::parse_key_spec("BogusMod+C").is_err());
    }

    #[test]
    fn plan_text_segments_splits_cjk_newlines_and_tabs() {
        assert_eq!(plan_text_segments(""), Vec::<TextInputOp>::new());
        assert_eq!(
            plan_text_segments("hello"),
            vec![TextInputOp::Text("hello".into())]
        );
        assert_eq!(
            plan_text_segments("你好\r\n如流\n测试\r结束\t列2"),
            vec![
                TextInputOp::Text("你好".into()),
                TextInputOp::Return,
                TextInputOp::Text("如流".into()),
                TextInputOp::Return,
                TextInputOp::Text("测试".into()),
                TextInputOp::Return,
                TextInputOp::Text("结束".into()),
                TextInputOp::Tab,
                TextInputOp::Text("列2".into()),
            ]
        );
        assert_eq!(
            plan_text_segments("\t\n\r\n\r"),
            vec![
                TextInputOp::Tab,
                TextInputOp::Return,
                TextInputOp::Return,
                TextInputOp::Return,
            ]
        );
    }

    #[test]
    fn parse_key_spec_supports_shifted_symbols_and_aliases() {
        let shifted_cases: [(&str, u16); 21] = [
            ("?", 44),
            (":", 41),
            ("!", 18),
            ("@", 19),
            ("#", 20),
            ("$", 21),
            ("%", 23),
            ("^", 22),
            ("&", 26),
            ("*", 28),
            ("(", 25),
            (")", 29),
            ("_", 27),
            ("+", 24),
            ("{", 33),
            ("}", 30),
            ("|", 42),
            ("\"", 39),
            ("<", 43),
            (">", 47),
            ("~", 50),
        ];
        for (sym, expected_code) in shifted_cases {
            let (code, flags) = parse_key_spec(sym)
                .unwrap_or_else(|e| panic!("failed to parse shifted symbol '{sym}': {e}"));
            assert_eq!(code, expected_code, "wrong keycode for '{sym}'");
            assert_eq!(flags, FLAG_MASK_SHIFT, "expected shift flag for '{sym}'");
        }

        // Combined modifier + shifted symbol
        assert_eq!(
            parse_key_spec("Cmd+?").unwrap(),
            (44, FLAG_MASK_COMMAND | FLAG_MASK_SHIFT)
        );
        assert_eq!(
            parse_key_spec("Ctrl+~").unwrap(),
            (50, FLAG_MASK_CONTROL | FLAG_MASK_SHIFT)
        );

        // X11 and common key aliases
        assert_eq!(parse_key_spec("page_up").unwrap(), (116, 0));
        assert_eq!(parse_key_spec("pageup").unwrap(), (116, 0));
        assert_eq!(parse_key_spec("page_down").unwrap(), (121, 0));
        assert_eq!(parse_key_spec("pagedown").unwrap(), (121, 0));
        assert_eq!(parse_key_spec("backspace").unwrap(), (51, 0));
        assert_eq!(parse_key_spec("back_space").unwrap(), (51, 0));
        assert_eq!(parse_key_spec("del").unwrap(), (51, 0));
        assert_eq!(parse_key_spec("delete").unwrap(), (51, 0));
        assert_eq!(parse_key_spec("kp_enter").unwrap(), (36, 0));

        // Modifier aliases (both as combo prefixes and standalone)
        for mod_name in ["super", "cmd", "command", "meta"] {
            assert_eq!(
                parse_key_spec(&format!("{mod_name}+c")).unwrap(),
                (8, FLAG_MASK_COMMAND)
            );
            assert_eq!(parse_key_spec(mod_name).unwrap(), (55, 0));
        }
        for mod_name in ["opt", "option", "alt"] {
            assert_eq!(
                parse_key_spec(&format!("{mod_name}+a")).unwrap(),
                (0, FLAG_MASK_ALTERNATE)
            );
            assert_eq!(parse_key_spec(mod_name).unwrap(), (58, 0));
        }
        for mod_name in ["ctrl", "control"] {
            assert_eq!(
                parse_key_spec(&format!("{mod_name}+a")).unwrap(),
                (0, FLAG_MASK_CONTROL)
            );
            assert_eq!(parse_key_spec(mod_name).unwrap(), (59, 0));
        }
    }

    #[test]
    fn compute_clamped_crop_rect_never_exceeds_bounds() {
        // Normal in-bounds rectangle
        assert_eq!(
            compute_clamped_crop_rect(1000, 800, 100.0, 50.0, 400.0, 300.0),
            Some((100, 50, 400, 300))
        );

        // Edge & out-of-bounds clamping cases
        let cases = [
            (1000, 800, -50.0, -20.0, 2000.0, 2000.0),
            (1000, 800, 999.0, 799.0, 500.0, 500.0),
            (1000, 800, 5000.0, 5000.0, 100.0, 100.0),
            (1000, 800, 200.4, 300.6, 0.0, -10.0),
            (1, 1, 0.0, 0.0, 10.0, 10.0),
            (120, 80, 119.9, 79.9, 0.1, 0.1),
        ];
        for (tw, th, x, y, w, h) in cases {
            let (cx, cy, cw, ch) = compute_clamped_crop_rect(tw, th, x, y, w, h)
                .expect("finite positive target bounds must yield clamped rect");
            assert!(cx < tw, "cx={cx} must be < target_w={tw}");
            assert!(cy < th, "cy={cy} must be < target_h={th}");
            assert!(cw >= 1 && ch >= 1, "crop size must be >= 1");
            assert!(
                cx + cw <= tw,
                "cx+cw={} exceeded target_w={tw}",
                cx + cw
            );
            assert!(
                cy + ch <= th,
                "cy+ch={} exceeded target_h={th}",
                cy + ch
            );
        }

        // Degenerate / non-finite inputs return None
        assert_eq!(compute_clamped_crop_rect(0, 800, 0.0, 0.0, 10.0, 10.0), None);
        assert_eq!(compute_clamped_crop_rect(800, 0, 0.0, 0.0, 10.0, 10.0), None);
        assert_eq!(
            compute_clamped_crop_rect(800, 600, f64::NAN, 0.0, 10.0, 10.0),
            None
        );
        assert_eq!(
            compute_clamped_crop_rect(800, 600, 0.0, 0.0, f64::INFINITY, 10.0),
            None
        );
    }

    #[test]
    fn native_pressable_ax_role_whitelist_and_self_pid_guard() {
        for role in [
            "AXButton",
            "AXLink",
            "AXMenuItem",
            "AXCheckBox",
            "AXRadioButton",
            "AXPopUpButton",
            "AXDisclosureTriangle",
            "AXTab",
        ] {
            assert!(
                is_native_pressable_ax_role(role),
                "expected '{role}' to be pressable"
            );
        }
        for role in [
            "AXTextField",
            "AXTextArea",
            "AXComboBox",
            "AXSearchField",
            "AXGroup",
            "AXWebArea",
            "AXWindow",
            "AXStaticText",
            "AXScrollArea",
            "",
        ] {
            assert!(
                !is_native_pressable_ax_role(role),
                "expected '{role}' NOT to be pressable"
            );
        }

        let my_pid = std::process::id() as i32;
        assert!(is_self_pid(my_pid));
        assert!(!is_self_pid(0));
        assert!(!is_self_pid(-1));
        assert!(!is_self_pid(my_pid.wrapping_add(1)));

        #[cfg(target_os = "macos")]
        {
            assert_eq!(macos_ax::hit_click_at_position(my_pid, 10.0, 10.0), None);
        }
    }

    #[test]
    fn bundle_id_validation_and_doctor_codesign_metadata() {
        assert!(is_valid_bundle_id("com.orrery.desktop"));
        assert!(is_valid_bundle_id("org.example.app-1_test"));
        assert!(!is_valid_bundle_id(""));
        assert!(!is_valid_bundle_id("localhost"));
        assert!(!is_valid_bundle_id(".com.orrery"));
        assert!(!is_valid_bundle_id("com.orrery."));
        assert!(!is_valid_bundle_id("com.orrery;rm -rf /"));
        assert!(!is_valid_bundle_id("com.orrery desktop"));

        let cu = MacComputerUse::new();
        let cs = cu.codesign_info();
        // Cargo test binary is not a `.app` bundle
        assert!(!cs.is_app_bundle);
        assert!(cs.bundle_id.is_empty());

        let doc = cu.doctor_status(false);
        assert_eq!(doc.adhoc_signed, cs.adhoc_signed);
        assert_eq!(doc.is_app_bundle, cs.is_app_bundle);
        assert_eq!(doc.bundle_id, cs.bundle_id);
        let msg = cu.accessibility_denied_message();
        assert!(!msg.is_empty());
    }
}
