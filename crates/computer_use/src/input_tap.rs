//! Native macOS listen-only `CGEventTap` for Freefall-grade safety:
//! - Detects `Esc` pressed twice within 1.0s -> immediate `KillAll` in EVERY mode.
//! - Detects user mouse/keyboard activity while Orrery is operating in `Drive` or `DryRun` mode
//!   (with Freefall's 3-move/0.25s anti-bump debounce) -> immediate `Interrupt` (user takeover).
//! - Ignores events carrying `ORRERY_EVENT_TAG` so Orrery's own posted input never self-triggers.
//! - Runs strictly listen-only (`kCGEventTapOptionListenOnly`) on a dedicated CFRunLoop thread;
//!   never modifies or blocks OS input and degrades cleanly if permission is absent.

use crate::safety::{InputArbiter, InputDecision, ObservedInput, ObservedInputKind};
use cr_core::ComputerUseMode;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

fn encode_mode(mode: ComputerUseMode) -> u8 {
    match mode {
        ComputerUseMode::DryRun => 0,
        ComputerUseMode::Background => 1,
        ComputerUseMode::Drive => 2,
    }
}

fn decode_mode(raw: u8) -> ComputerUseMode {
    match raw {
        0 => ComputerUseMode::DryRun,
        2 => ComputerUseMode::Drive,
        _ => ComputerUseMode::Background,
    }
}

#[derive(Debug, Clone)]
pub struct SafetyTriggerEvent {
    pub decision: InputDecision,
    pub reason: String,
    pub mode: ComputerUseMode,
}

type SafetyCallback = Arc<dyn Fn(SafetyTriggerEvent) + Send + Sync + 'static>;

struct TapShared {
    arbiter: Mutex<InputArbiter>,
    agent_busy: AtomicBool,
    mode: AtomicU8,
    esc_kill_enabled: AtomicBool,
    takeover_enabled: AtomicBool,
    active: AtomicBool,
    stop_requested: AtomicBool,
    callback: Mutex<Option<SafetyCallback>>,
    start_instant: std::time::Instant,
}

impl TapShared {
    fn new() -> Self {
        Self {
            arbiter: Mutex::new(InputArbiter::new()),
            agent_busy: AtomicBool::new(false),
            mode: AtomicU8::new(encode_mode(ComputerUseMode::Background)),
            esc_kill_enabled: AtomicBool::new(true),
            takeover_enabled: AtomicBool::new(true),
            active: AtomicBool::new(false),
            stop_requested: AtomicBool::new(false),
            callback: Mutex::new(None),
            start_instant: std::time::Instant::now(),
        }
    }

    fn handle_observed(&self, kind: ObservedInputKind, key_code: Option<u16>, user_data: i64) {
        let now_secs = self.start_instant.elapsed().as_secs_f64();
        let ev = ObservedInput {
            kind,
            key_code,
            user_data,
            time_secs: now_secs,
        };
        let busy = self.agent_busy.load(Ordering::SeqCst);
        let mode = decode_mode(self.mode.load(Ordering::SeqCst));
        let esc_enabled = self.esc_kill_enabled.load(Ordering::SeqCst);
        let takeover_enabled = self.takeover_enabled.load(Ordering::SeqCst);

        let decision = {
            let Ok(mut arb) = self.arbiter.lock() else {
                return;
            };
            arb.observe(ev, busy, mode, esc_enabled, takeover_enabled)
        };

        if decision == InputDecision::Ignore {
            return;
        }

        let reason = match decision {
            InputDecision::KillAll => "连按两次 Esc · 已触发全局紧急停止".to_string(),
            InputDecision::Interrupt => match kind {
                ObservedInputKind::KeyDown | ObservedInputKind::FlagsChanged => {
                    "检测到键盘输入 · 已自动暂停并移交控制权".to_string()
                }
                _ => "检测到鼠标操作 · 已自动暂停并移交控制权".to_string(),
            },
            InputDecision::Ignore => return,
        };

        // Immediately clear busy so duplicate interrupts don't spam while cancelling
        self.agent_busy.store(false, Ordering::SeqCst);

        let cb = self.callback.lock().ok().and_then(|g| g.clone());
        if let Some(f) = cb {
            f(SafetyTriggerEvent {
                decision,
                reason,
                mode,
            });
        }
    }
}

/// Manages the lifecycle of the macOS listen-only `CGEventTap` safety watchdog.
#[derive(Clone)]
pub struct UserInputMonitor {
    shared: Arc<TapShared>,
    #[cfg(target_os = "macos")]
    run_loop_ptr: Arc<Mutex<usize>>,
}

impl Default for UserInputMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl UserInputMonitor {
    pub fn new() -> Self {
        Self {
            shared: Arc::new(TapShared::new()),
            #[cfg(target_os = "macos")]
            run_loop_ptr: Arc::new(Mutex::new(0)),
        }
    }

    pub fn is_active(&self) -> bool {
        self.shared.active.load(Ordering::SeqCst)
    }

    pub fn set_agent_busy(&self, busy: bool) {
        self.shared.agent_busy.store(busy, Ordering::SeqCst);
        if busy && let Ok(mut arb) = self.shared.arbiter.lock() {
            arb.reset();
        }
    }

    pub fn configure(&self, mode: ComputerUseMode, esc_kill_enabled: bool, takeover_enabled: bool) {
        self.shared
            .mode
            .store(encode_mode(mode), Ordering::SeqCst);
        self.shared
            .esc_kill_enabled
            .store(esc_kill_enabled, Ordering::SeqCst);
        self.shared
            .takeover_enabled
            .store(takeover_enabled, Ordering::SeqCst);
    }

    pub fn set_callback<F>(&self, cb: F)
    where
        F: Fn(SafetyTriggerEvent) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.shared.callback.lock() {
            *guard = Some(Arc::new(cb));
        }
    }

    /// Starts the listen-only `CGEventTap` on a background CFRunLoop thread if not already running.
    /// Returns `true` if the tap successfully attached, `false` if unavailable (e.g. missing macOS permission).
    pub fn ensure_started(&self) -> bool {
        if self.is_active() {
            return true;
        }
        #[cfg(target_os = "macos")]
        {
            self.start_macos_tap()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    pub fn stop(&self) {
        self.shared.stop_requested.store(true, Ordering::SeqCst);
        self.shared.agent_busy.store(false, Ordering::SeqCst);
        #[cfg(target_os = "macos")]
        {
            if let Ok(mut guard) = self.run_loop_ptr.lock() {
                let raw = *guard;
                *guard = 0;
                if raw != 0 {
                    unsafe {
                        macos_tap::stop_run_loop(raw as *mut std::ffi::c_void);
                    }
                }
            }
        }
        self.shared.active.store(false, Ordering::SeqCst);
    }

    #[cfg(target_os = "macos")]
    fn start_macos_tap(&self) -> bool {
        use std::sync::mpsc;

        self.shared.stop_requested.store(false, Ordering::SeqCst);
        let shared = self.shared.clone();
        let rl_slot = self.run_loop_ptr.clone();
        let (tx, rx) = mpsc::channel::<bool>();

        let spawn_res = std::thread::Builder::new()
            .name("orrery-input-safety-tap".into())
            .spawn(move || {
                macos_tap::run_tap_thread(shared, rl_slot, tx);
            });

        if spawn_res.is_err() {
            return false;
        }

        rx.recv_timeout(std::time::Duration::from_millis(600))
            .unwrap_or(false)
    }
}

#[cfg(target_os = "macos")]
mod macos_tap {
    use super::TapShared;
    use crate::safety::ObservedInputKind;
    use std::ffi::c_void;
    use std::sync::atomic::Ordering;
    use std::sync::mpsc::Sender;
    use std::sync::{Arc, Mutex};

    type CFMachPortRef = *mut c_void;
    type CFRunLoopSourceRef = *mut c_void;
    type CFRunLoopRef = *mut c_void;
    type CFStringRef = *const c_void;
    type CGEventTapProxy = *mut c_void;
    type CGEventRef = *mut c_void;
    type CGEventMask = u64;

    const K_CG_HID_EVENT_TAP: u32 = 0;
    const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
    const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;

    const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
    const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
    const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
    const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
    const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
    const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
    const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
    const K_CG_EVENT_KEY_DOWN: u32 = 10;
    const K_CG_EVENT_KEY_UP: u32 = 11;
    const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
    const K_CG_EVENT_SCROLL_WHEEL: u32 = 22;
    const K_CG_EVENT_OTHER_MOUSE_DOWN: u32 = 25;
    const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;

    const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
    const K_CG_EVENT_SOURCE_USER_DATA: u32 = 42;

    type CGEventTapCallBack = unsafe extern "C" fn(
        proxy: CGEventTapProxy,
        event_type: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events_of_interest: CGEventMask,
            callback: CGEventTapCallBack,
            user_info: *mut c_void,
        ) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFRunLoopCommonModes: CFStringRef;
        fn CFMachPortCreateRunLoopSource(
            allocator: *const c_void,
            port: CFMachPortRef,
            order: isize,
        ) -> CFRunLoopSourceRef;
        fn CFRunLoopGetCurrent() -> CFRunLoopRef;
        fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
        fn CFRunLoopRemoveSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
        fn CFRunLoopRun();
        fn CFRunLoopStop(rl: CFRunLoopRef);
        fn CFRelease(cf: *const c_void);
    }

    struct TapContext {
        shared: Arc<TapShared>,
        tap_port: CFMachPortRef,
    }

    unsafe extern "C" fn tap_callback(
        _proxy: CGEventTapProxy,
        event_type: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef {
        if user_info.is_null() {
            return event;
        }
        let ctx = unsafe { &*(user_info as *const TapContext) };

        if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT {
            if !ctx.tap_port.is_null() && !ctx.shared.stop_requested.load(Ordering::SeqCst) {
                unsafe { CGEventTapEnable(ctx.tap_port, true) };
            }
            return event;
        }

        let kind = match event_type {
            K_CG_EVENT_KEY_DOWN => ObservedInputKind::KeyDown,
            K_CG_EVENT_KEY_UP => ObservedInputKind::KeyUp,
            K_CG_EVENT_FLAGS_CHANGED => ObservedInputKind::FlagsChanged,
            K_CG_EVENT_LEFT_MOUSE_DOWN
            | K_CG_EVENT_RIGHT_MOUSE_DOWN
            | K_CG_EVENT_OTHER_MOUSE_DOWN => ObservedInputKind::MouseDown,
            K_CG_EVENT_LEFT_MOUSE_UP | K_CG_EVENT_RIGHT_MOUSE_UP => ObservedInputKind::MouseUp,
            K_CG_EVENT_MOUSE_MOVED => ObservedInputKind::MouseMove,
            K_CG_EVENT_LEFT_MOUSE_DRAGGED | K_CG_EVENT_RIGHT_MOUSE_DRAGGED => {
                ObservedInputKind::MouseDrag
            }
            K_CG_EVENT_SCROLL_WHEEL => ObservedInputKind::Scroll,
            _ => return event,
        };

        let user_data = if event.is_null() {
            0
        } else {
            unsafe { CGEventGetIntegerValueField(event, K_CG_EVENT_SOURCE_USER_DATA) }
        };

        let key_code = if matches!(kind, ObservedInputKind::KeyDown | ObservedInputKind::KeyUp)
            && !event.is_null()
        {
            Some(unsafe { CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE) } as u16)
        } else {
            None
        };

        ctx.shared.handle_observed(kind, key_code, user_data);
        event
    }

    pub unsafe fn stop_run_loop(rl: *mut c_void) {
        if !rl.is_null() {
            unsafe { CFRunLoopStop(rl) };
        }
    }

    pub fn run_tap_thread(
        shared: Arc<TapShared>,
        rl_slot: Arc<Mutex<usize>>,
        ready_tx: Sender<bool>,
    ) {
        let mask: CGEventMask = (1u64 << K_CG_EVENT_KEY_DOWN)
            | (1u64 << K_CG_EVENT_KEY_UP)
            | (1u64 << K_CG_EVENT_FLAGS_CHANGED)
            | (1u64 << K_CG_EVENT_LEFT_MOUSE_DOWN)
            | (1u64 << K_CG_EVENT_RIGHT_MOUSE_DOWN)
            | (1u64 << K_CG_EVENT_OTHER_MOUSE_DOWN)
            | (1u64 << K_CG_EVENT_LEFT_MOUSE_UP)
            | (1u64 << K_CG_EVENT_RIGHT_MOUSE_UP)
            | (1u64 << K_CG_EVENT_MOUSE_MOVED)
            | (1u64 << K_CG_EVENT_LEFT_MOUSE_DRAGGED)
            | (1u64 << K_CG_EVENT_RIGHT_MOUSE_DRAGGED)
            | (1u64 << K_CG_EVENT_SCROLL_WHEEL);

        let mut ctx = Box::new(TapContext {
            shared: shared.clone(),
            tap_port: std::ptr::null_mut(),
        });
        let ctx_ptr: *mut TapContext = &mut *ctx;

        let port = unsafe {
            CGEventTapCreate(
                K_CG_HID_EVENT_TAP,
                K_CG_HEAD_INSERT_EVENT_TAP,
                K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                mask,
                tap_callback,
                ctx_ptr.cast::<c_void>(),
            )
        };
        if port.is_null() {
            let _ = ready_tx.send(false);
            return;
        }
        ctx.tap_port = port;

        let source = unsafe { CFMachPortCreateRunLoopSource(std::ptr::null(), port, 0) };
        if source.is_null() {
            unsafe { CFRelease(port.cast::<c_void>()) };
            let _ = ready_tx.send(false);
            return;
        }

        let rl = unsafe { CFRunLoopGetCurrent() };
        if let Ok(mut guard) = rl_slot.lock() {
            *guard = rl as usize;
        }

        unsafe {
            CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
            CGEventTapEnable(port, true);
        }
        shared.active.store(true, Ordering::SeqCst);
        let _ = ready_tx.send(true);

        unsafe {
            CFRunLoopRun();
            CGEventTapEnable(port, false);
            CFRunLoopRemoveSource(rl, source, kCFRunLoopCommonModes);
            CFRelease(source.cast::<c_void>());
            CFRelease(port.cast::<c_void>());
        }

        shared.active.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = rl_slot.lock()
            && *guard == rl as usize
        {
            *guard = 0;
        }
        drop(ctx);
    }
}
