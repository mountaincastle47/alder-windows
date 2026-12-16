use libloading::{Library, Symbol};
use serde::Serialize;
use std::ffi::{c_char, c_double, c_int, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, GetStockObject, BLACK_BRUSH};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, GetClientRect, RegisterClassW, SetWindowPos, ShowWindow,
    HWND_BOTTOM, SWP_NOACTIVATE, SW_HIDE, SW_SHOWNA, WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS,
    WS_VISIBLE,
};

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventEndFile {
    reason: c_int,
    error: c_int,
    playlist_entry_id: i64,
}

const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_START_FILE: c_int = 6;
const MPV_EVENT_END_FILE: c_int = 7;
const MPV_EVENT_FILE_LOADED: c_int = 8;
const MPV_EVENT_IDLE: c_int = 11;
const MPV_EVENT_PLAYBACK_RESTART: c_int = 21;
const MPV_EVENT_PROPERTY_CHANGE: c_int = 22;

const MPV_FORMAT_STRING: c_int = 1;
const MPV_FORMAT_FLAG: c_int = 3;
const MPV_FORMAT_INT64: c_int = 4;
const MPV_FORMAT_DOUBLE: c_int = 5;

type FnMpvCreate = unsafe extern "C" fn() -> *mut c_void;
type FnMpvInitialize = unsafe extern "C" fn(*mut c_void) -> c_int;
type FnMpvTerminateDestroy = unsafe extern "C" fn(*mut c_void);
type FnMpvSetOptionString =
    unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnMpvSetOption =
    unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvCommand = unsafe extern "C" fn(*mut c_void, *mut *const c_char) -> c_int;
type FnMpvCommandString = unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int;
type FnMpvSetPropertyString =
    unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnMpvGetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_char;
type FnMpvObserveProperty = unsafe extern "C" fn(*mut c_void, u64, *const c_char, c_int) -> c_int;
type FnMpvWaitEvent = unsafe extern "C" fn(*mut c_void, c_double) -> *mut MpvEvent;
type FnMpvFree = unsafe extern "C" fn(*mut c_void);
type FnMpvErrorString = unsafe extern "C" fn(c_int) -> *const c_char;

struct MpvApi {
    _lib: Library,
    mpv_create: FnMpvCreate,
    mpv_initialize: FnMpvInitialize,
    mpv_terminate_destroy: FnMpvTerminateDestroy,
    mpv_set_option_string: FnMpvSetOptionString,
    mpv_set_option: FnMpvSetOption,
    mpv_command: FnMpvCommand,
    mpv_command_string: FnMpvCommandString,
    mpv_set_property_string: FnMpvSetPropertyString,
    mpv_get_property_string: FnMpvGetPropertyString,
    mpv_observe_property: FnMpvObserveProperty,
    mpv_wait_event: FnMpvWaitEvent,
    mpv_free: FnMpvFree,
    mpv_error_string: FnMpvErrorString,
}

unsafe impl Send for MpvApi {}
unsafe impl Sync for MpvApi {}

impl MpvApi {
    unsafe fn load(path: &Path) -> Result<Self, String> {
        let lib = Library::new(path).map_err(|e| format!("Failed to load {:?}: {e}", path))?;
        macro_rules! sym {
            ($name:ident, $ty:ty) => {{
                let s: Symbol<$ty> = lib
                    .get(concat!(stringify!($name), "\0").as_bytes())
                    .map_err(|e| format!("Missing symbol {}: {e}", stringify!($name)))?;
                *s
            }};
        }
        Ok(Self {
            mpv_create: sym!(mpv_create, FnMpvCreate),
            mpv_initialize: sym!(mpv_initialize, FnMpvInitialize),
            mpv_terminate_destroy: sym!(mpv_terminate_destroy, FnMpvTerminateDestroy),
            mpv_set_option_string: sym!(mpv_set_option_string, FnMpvSetOptionString),
            mpv_set_option: sym!(mpv_set_option, FnMpvSetOption),
            mpv_command: sym!(mpv_command, FnMpvCommand),
            mpv_command_string: sym!(mpv_command_string, FnMpvCommandString),
            mpv_set_property_string: sym!(mpv_set_property_string, FnMpvSetPropertyString),
            mpv_get_property_string: sym!(mpv_get_property_string, FnMpvGetPropertyString),
            mpv_observe_property: sym!(mpv_observe_property, FnMpvObserveProperty),
            mpv_wait_event: sym!(mpv_wait_event, FnMpvWaitEvent),
            mpv_free: sym!(mpv_free, FnMpvFree),
            mpv_error_string: sym!(mpv_error_string, FnMpvErrorString),
            _lib: lib,
        })
    }

    fn err_str(&self, code: c_int) -> String {
        unsafe {
            let ptr = (self.mpv_error_string)(code);
            if ptr.is_null() {
                format!("mpv error {code}")
            } else {
                CStr::from_ptr(ptr).to_string_lossy().into_owned()
            }
        }
    }
}

#[derive(Clone, Serialize)]
pub struct MpvStatus {
    pub loaded: bool,
    pub dll_path: Option<String>,
    pub portable_config: String,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
struct MpvPropPayload {
    name: String,
    value: serde_json::Value,
}

#[derive(Clone, Serialize)]
struct MpvEventPayload {
    event: String,
    reason: Option<i32>,
    error: Option<String>,
}

struct MpvInner {
    api: Arc<MpvApi>,
    handle: *mut c_void,
    child_hwnd: isize,
    parent_hwnd: isize,
}

unsafe impl Send for MpvInner {}
unsafe impl Sync for MpvInner {}

pub struct MpvEngine {
    inner: Mutex<Option<MpvInner>>,
    status: Mutex<MpvStatus>,
}

pub fn resolve_portable_config() -> PathBuf {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("portable_config"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("portable_config"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("portable_config"));
        }
    }
    for c in &candidates {
        if c.exists() {
            return c.clone();
        }
    }
    candidates.into_iter().next().unwrap_or_else(|| PathBuf::from("portable_config"))
}

pub fn find_libmpv_dll() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("libmpv-2.dll"));
            candidates.push(dir.join("portable_config").join("libmpv-2.dll"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("libmpv-2.dll"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("libmpv-2.dll"));
        }
    }
    candidates.push(PathBuf::from(r"C:\mpv\libmpv-2.dll"));
    candidates.into_iter().find(|p| p.exists())
}

unsafe extern "system" fn mpv_child_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

unsafe fn create_mpv_child_hwnd(parent_hwnd: isize) -> Result<isize, String> {
    let parent = HWND(parent_hwnd as *mut c_void);
    let mut rc = RECT::default();
    let _ = GetClientRect(parent, &mut rc);
    let w = (rc.right - rc.left).max(1);
    let h = (rc.bottom - rc.top).max(1);

    let class_name: Vec<u16> = "AlderMpvHost\0".encode_utf16().collect();
    let hinstance = GetModuleHandleW(None).map_err(|e| format!("GetModuleHandleW: {e}"))?;
    let black_brush = CreateSolidBrush(windows::Win32::Foundation::COLORREF(0));

    let wc = WNDCLASSW {
        lpfnWndProc: Some(mpv_child_wndproc),
        hInstance: hinstance.into(),
        lpszClassName: PCWSTR(class_name.as_ptr()),
        hbrBackground: if black_brush.is_invalid() {
            windows::Win32::Graphics::Gdi::HBRUSH(GetStockObject(BLACK_BRUSH).0)
        } else {
            black_brush
        },
        ..Default::default()
    };
    RegisterClassW(&wc);

    let child = CreateWindowExW(
        Default::default(),
        PCWSTR(class_name.as_ptr()),
        PCWSTR::null(),
        WS_CHILD | WS_CLIPSIBLINGS | WS_VISIBLE,
        0,
        0,
        w,
        h,
        parent,
        None,
        hinstance,
        None,
    )
    .map_err(|e| format!("CreateWindowExW failed: {e}"))?;

    let _ = SetWindowPos(child, HWND_BOTTOM, 0, 0, w, h, SWP_NOACTIVATE);
    let _ = ShowWindow(child, SW_HIDE);
    Ok(child.0 as isize)
}

impl MpvEngine {
    pub fn new() -> Self {
        let portable = resolve_portable_config();
        Self {
            inner: Mutex::new(None),
            status: Mutex::new(MpvStatus {
                loaded: false,
                dll_path: None,
                portable_config: portable.to_string_lossy().into_owned(),
                version: None,
                error: None,
            }),
        }
    }

    pub fn init(&self, parent_hwnd: isize, app: AppHandle) -> Result<(), String> {
        let portable = resolve_portable_config();
        let dll_path = match find_libmpv_dll() {
            Some(p) => p,
            None => {
                let msg = "libmpv-2.dll not found. Run scripts/fetch-runtime.ps1 to download it.".to_string();
                let mut st = self.status.lock().unwrap();
                st.error = Some(msg.clone());
                return Err(msg);
            }
        };

        let api = Arc::new(unsafe { MpvApi::load(&dll_path)? });
        let child_hwnd = unsafe { create_mpv_child_hwnd(parent_hwnd)? };

        let handle = unsafe { (api.mpv_create)() };
        if handle.is_null() {
            return Err("mpv_create returned null".into());
        }

        let set_opt = |k: &str, v: &str| {
            let ck = CString::new(k).unwrap();
            let cv = CString::new(v).unwrap();
            unsafe { (api.mpv_set_option_string)(handle, ck.as_ptr(), cv.as_ptr()) };
        };

        set_opt("config", "yes");
        set_opt("config-dir", &portable.to_string_lossy());
        set_opt("idle", "yes");
        set_opt("keep-open", "yes");
        set_opt("osc", "no");
        set_opt("input-default-bindings", "yes");
        set_opt("input-vo-keyboard", "yes");

        let mut wid_val: i64 = child_hwnd as i64;
        let c_wid = CString::new("wid").unwrap();
        unsafe {
            (api.mpv_set_option)(
                handle,
                c_wid.as_ptr(),
                MPV_FORMAT_INT64,
                &mut wid_val as *mut i64 as *mut c_void,
            );
        }

        let rc = unsafe { (api.mpv_initialize)(handle) };
        if rc < 0 {
            let err = format!("mpv_initialize failed: {}", api.err_str(rc));
            unsafe { (api.mpv_terminate_destroy)(handle) };
            let mut st = self.status.lock().unwrap();
            st.error = Some(err.clone());
            return Err(err);
        }

        // Observe key properties for Alder HUD + Kai/RTX VSR state
        let props = [
            ("time-pos", MPV_FORMAT_DOUBLE),
            ("duration", MPV_FORMAT_DOUBLE),
            ("pause", MPV_FORMAT_FLAG),
            ("eof-reached", MPV_FORMAT_FLAG),
            ("paused-for-cache", MPV_FORMAT_FLAG),
            ("cache-buffering-state", MPV_FORMAT_INT64),
            ("volume", MPV_FORMAT_DOUBLE),
            ("mute", MPV_FORMAT_FLAG),
            ("speed", MPV_FORMAT_DOUBLE),
            ("media-title", MPV_FORMAT_STRING),
            ("track-list", MPV_FORMAT_STRING),
            ("chapter-list", MPV_FORMAT_STRING),
            ("video-params", MPV_FORMAT_STRING),
            ("user-data/rtx-vsr-active", MPV_FORMAT_FLAG),
            ("user-data/rtx-vsr-persisted-enabled", MPV_FORMAT_FLAG),
            ("glsl-shaders", MPV_FORMAT_STRING),
            ("vf", MPV_FORMAT_STRING),
            ("af", MPV_FORMAT_STRING),
        ];
        for (i, (name, fmt)) in props.iter().enumerate() {
            let cname = CString::new(*name).unwrap();
            unsafe { (api.mpv_observe_property)(handle, (i + 1) as u64, cname.as_ptr(), *fmt) };
        }

        let version = unsafe {
            let cname = CString::new("mpv-version").unwrap();
            let ptr = (api.mpv_get_property_string)(handle, cname.as_ptr());
            if ptr.is_null() {
                None
            } else {
                let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
                (api.mpv_free)(ptr as *mut c_void);
                Some(s)
            }
        };

        {
            let mut st = self.status.lock().unwrap();
            st.loaded = true;
            st.dll_path = Some(dll_path.to_string_lossy().into_owned());
            st.version = version;
            st.error = None;
        }

        {
            let mut inner = self.inner.lock().unwrap();
            *inner = Some(MpvInner {
                api: api.clone(),
                handle,
                child_hwnd,
                parent_hwnd,
            });
        }

        // Dedicated event thread
        let handle_usize = handle as usize;
        std::thread::spawn(move || {
            let h = handle_usize as *mut c_void;
            loop {
                let ev = unsafe { (api.mpv_wait_event)(h, 0.25) };
                if ev.is_null() {
                    break;
                }
                let ev_ref = unsafe { &*ev };
                match ev_ref.event_id {
                    0 => continue, // MPV_EVENT_NONE
                    MPV_EVENT_SHUTDOWN => break,
                    MPV_EVENT_START_FILE => {
                        let _ = app.emit(
                            "mpv:event",
                            MpvEventPayload {
                                event: "start-file".into(),
                                reason: None,
                                error: None,
                            },
                        );
                    }
                    MPV_EVENT_FILE_LOADED => {
                        let _ = app.emit(
                            "mpv:event",
                            MpvEventPayload {
                                event: "file-loaded".into(),
                                reason: None,
                                error: None,
                            },
                        );
                    }
                    MPV_EVENT_PLAYBACK_RESTART => {
                        let _ = app.emit(
                            "mpv:event",
                            MpvEventPayload {
                                event: "playback-restart".into(),
                                reason: None,
                                error: None,
                            },
                        );
                    }
                    MPV_EVENT_IDLE => {
                        let _ = app.emit(
                            "mpv:event",
                            MpvEventPayload {
                                event: "idle".into(),
                                reason: None,
                                error: None,
                            },
                        );
                    }
                    MPV_EVENT_END_FILE => {
                        let (reason, error) = if !ev_ref.data.is_null() {
                            let ef = unsafe { &*(ev_ref.data as *const MpvEventEndFile) };
                            let err = if ef.error < 0 {
                                Some(api.err_str(ef.error))
                            } else {
                                None
                            };
                            (Some(ef.reason), err)
                        } else {
                            (None, None)
                        };
                        let _ = app.emit(
                            "mpv:event",
                            MpvEventPayload {
                                event: "end-file".into(),
                                reason,
                                error,
                            },
                        );
                    }
                    MPV_EVENT_PROPERTY_CHANGE => {
                        if ev_ref.data.is_null() {
                            continue;
                        }
                        let prop = unsafe { &*(ev_ref.data as *const MpvEventProperty) };
                        if prop.name.is_null() {
                            continue;
                        }
                        let name = unsafe { CStr::from_ptr(prop.name) }.to_string_lossy().into_owned();
                        let value = if prop.data.is_null() {
                            serde_json::Value::Null
                        } else {
                            match prop.format {
                                MPV_FORMAT_DOUBLE => {
                                    let v = unsafe { *(prop.data as *const c_double) };
                                    serde_json::json!(v)
                                }
                                MPV_FORMAT_INT64 => {
                                    let v = unsafe { *(prop.data as *const i64) };
                                    serde_json::json!(v)
                                }
                                MPV_FORMAT_FLAG => {
                                    let v = unsafe { *(prop.data as *const c_int) } != 0;
                                    serde_json::json!(v)
                                }
                                MPV_FORMAT_STRING => {
                                    let ptr = unsafe { *(prop.data as *const *const c_char) };
                                    if ptr.is_null() {
                                        serde_json::Value::Null
                                    } else {
                                        let s = unsafe { CStr::from_ptr(ptr) }.to_string_lossy();
                                        if (name == "track-list"
                                            || name == "chapter-list"
                                            || name == "video-params")
                                            && (s.starts_with('[') || s.starts_with('{'))
                                        {
                                            serde_json::from_str(&s).unwrap_or_else(|_| serde_json::json!(s.as_ref()))
                                        } else {
                                            serde_json::json!(s.as_ref())
                                        }
                                    }
                                }
                                _ => serde_json::Value::Null,
                            }
                        };
                        let _ = app.emit("mpv:property", MpvPropPayload { name, value });
                    }
                    _ => {}
                }
            }
        });

        Ok(())
    }

    pub fn resize_child(&self) {
        let guard = self.inner.lock().unwrap();
        if let Some(inner) = guard.as_ref() {
            unsafe {
                let parent = HWND(inner.parent_hwnd as *mut c_void);
                let child = HWND(inner.child_hwnd as *mut c_void);
                let mut rc = RECT::default();
                let _ = GetClientRect(parent, &mut rc);
                let w = (rc.right - rc.left).max(1);
                let h = (rc.bottom - rc.top).max(1);
                let _ = SetWindowPos(child, HWND_BOTTOM, 0, 0, w, h, SWP_NOACTIVATE);
            }
        }
    }

    pub fn set_visible(&self, visible: bool) {
        let guard = self.inner.lock().unwrap();
        if let Some(inner) = guard.as_ref() {
            unsafe {
                let child = HWND(inner.child_hwnd as *mut c_void);
                let _ = ShowWindow(child, if visible { SW_SHOWNA } else { SW_HIDE });
                if visible {
                    let parent = HWND(inner.parent_hwnd as *mut c_void);
                    let mut rc = RECT::default();
                    let _ = GetClientRect(parent, &mut rc);
                    let w = (rc.right - rc.left).max(1);
                    let h = (rc.bottom - rc.top).max(1);
                    let _ = SetWindowPos(child, HWND_BOTTOM, 0, 0, w, h, SWP_NOACTIVATE);
                }
            }
        }
    }

    pub fn command(&self, args: &[&str]) -> Result<(), String> {
        let guard = self.inner.lock().unwrap();
        let inner = guard.as_ref().ok_or_else(|| "mpv not initialized".to_string())?;
        let cstrings: Vec<CString> = args
            .iter()
            .map(|a| CString::new(*a).unwrap_or_else(|_| CString::new("").unwrap()))
            .collect();
        let mut ptrs: Vec<*const c_char> = cstrings.iter().map(|c| c.as_ptr()).collect();
        ptrs.push(ptr::null());
        let rc = unsafe { (inner.api.mpv_command)(inner.handle, ptrs.as_mut_ptr()) };
        if rc < 0 {
            Err(inner.api.err_str(rc))
        } else {
            Ok(())
        }
    }

    pub fn command_string(&self, cmd: &str) -> Result<(), String> {
        let guard = self.inner.lock().unwrap();
        let inner = guard.as_ref().ok_or_else(|| "mpv not initialized".to_string())?;
        let c = CString::new(cmd).map_err(|e| e.to_string())?;
        let rc = unsafe { (inner.api.mpv_command_string)(inner.handle, c.as_ptr()) };
        if rc < 0 {
            Err(inner.api.err_str(rc))
        } else {
            Ok(())
        }
    }

    pub fn set_property(&self, name: &str, value: &str) -> Result<(), String> {
        let guard = self.inner.lock().unwrap();
        let inner = guard.as_ref().ok_or_else(|| "mpv not initialized".to_string())?;
        let cname = CString::new(name).map_err(|e| e.to_string())?;
        let cval = CString::new(value).map_err(|e| e.to_string())?;
        let rc = unsafe {
            (inner.api.mpv_set_property_string)(inner.handle, cname.as_ptr(), cval.as_ptr())
        };
        if rc < 0 {
            Err(inner.api.err_str(rc))
        } else {
            Ok(())
        }
    }

    pub fn get_property(&self, name: &str) -> Result<Option<String>, String> {
        let guard = self.inner.lock().unwrap();
        let inner = guard.as_ref().ok_or_else(|| "mpv not initialized".to_string())?;
        let cname = CString::new(name).map_err(|e| e.to_string())?;
        let ptr = unsafe { (inner.api.mpv_get_property_string)(inner.handle, cname.as_ptr()) };
        if ptr.is_null() {
            Ok(None)
        } else {
            let s = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
            unsafe { (inner.api.mpv_free)(ptr as *mut c_void) };
            Ok(Some(s))
        }
    }

    pub fn status(&self) -> MpvStatus {
        self.status.lock().unwrap().clone()
    }

    pub fn shutdown(&self) {
        let mut guard = self.inner.lock().unwrap();
        if let Some(inner) = guard.take() {
            unsafe {
                (inner.api.mpv_terminate_destroy)(inner.handle);
            }
        }
    }
}

pub fn build_dialogue_boost_filter(channels: u32) -> String {
    if channels >= 3 {
        // Alder DialogueAudioProcessor: FC +4.5dB (1.68x), LFE -6dB (0.5x), L/R/Surrounds -2dB (0.79x) + soft limiter
        "@dialogue_boost:lavfi=[pan=5.1|FL=0.79*FL|FR=0.79*FR|FC=1.68*FC|LFE=0.50*LFE|BL=0.79*BL|BR=0.79*BR,alimiter=limit=0.95]".into()
    } else {
        // Stereo Mid-Side dialogue lift: Mid = 1.45*(L+R)/2, Side = 0.75*(L-R)/2 => L'=1.10L+0.35R, R'=0.35L+1.10R
        "@dialogue_boost:lavfi=[pan=stereo|c0=1.10*c0+0.35*c1|c1=0.35*c0+1.10*c1,alimiter=limit=0.95]".into()
    }
}

pub fn build_anime4k_shaders(preset: &str) -> String {
    match preset {
        "fast" => [
            "~~/shaders/Anime4K_Clamp_Highlights.glsl",
            "~~/shaders/Anime4K_Restore_CNN_M.glsl",
            "~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
            "~~/shaders/Anime4K_AutoDownscalePre_x2.glsl",
            "~~/shaders/Anime4K_Upscale_CNN_x2_S.glsl",
        ]
        .join(";"),
        "hq" => [
            "~~/shaders/Anime4K_Clamp_Highlights.glsl",
            "~~/shaders/Anime4K_Restore_CNN_VL.glsl",
            "~~/shaders/Anime4K_Upscale_CNN_x2_VL.glsl",
            "~~/shaders/Anime4K_AutoDownscalePre_x2.glsl",
            "~~/shaders/Anime4K_AutoDownscalePre_x4.glsl",
            "~~/shaders/Anime4K_Upscale_CNN_x2_M.glsl",
        ]
        .join(";"),
        _ => String::new(),
    }
}

#[tauri::command]
pub fn mpv_status(engine: tauri::State<'_, MpvEngine>) -> MpvStatus {
    engine.status()
}

#[tauri::command]
pub fn mpv_load(
    engine: tauri::State<'_, MpvEngine>,
    url: String,
    start_secs: Option<f64>,
    title: Option<String>,
    headers: Option<Vec<String>>,
) -> Result<(), String> {
    if let Some(t) = title {
        let _ = engine.set_property("force-media-title", &t);
    }
    if let Some(h) = headers {
        if !h.is_empty() {
            let _ = engine.set_property("http-header-fields", &h.join(","));
        }
    }
    if let Some(s) = start_secs {
        if s > 1.0 {
            let _ = engine.set_property("start", &format!("+{:.2}", s));
        } else {
            let _ = engine.set_property("start", "none");
        }
    } else {
        let _ = engine.set_property("start", "none");
    }
    engine.set_visible(true);
    engine.resize_child();
    engine.command(&["loadfile", &url, "replace"])
}

#[tauri::command]
pub fn mpv_stop(engine: tauri::State<'_, MpvEngine>) -> Result<(), String> {
    let _ = engine.command(&["stop"]);
    engine.set_visible(false);
    Ok(())
}

#[tauri::command]
pub fn mpv_command(engine: tauri::State<'_, MpvEngine>, args: Vec<String>) -> Result<(), String> {
    let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    engine.command(&refs)
}

#[tauri::command]
pub fn mpv_set_property(
    engine: tauri::State<'_, MpvEngine>,
    name: String,
    value: String,
) -> Result<(), String> {
    engine.set_property(&name, &value)
}

#[tauri::command]
pub fn mpv_get_property(
    engine: tauri::State<'_, MpvEngine>,
    name: String,
) -> Result<Option<String>, String> {
    engine.get_property(&name)
}

#[tauri::command]
pub fn mpv_toggle_rtx_vsr(engine: tauri::State<'_, MpvEngine>) -> Result<(), String> {
    engine.command(&["script-message", "toggle-rtx-vsr"])
}

#[tauri::command]
pub fn mpv_set_dialogue_boost(
    engine: tauri::State<'_, MpvEngine>,
    enabled: bool,
    channels: Option<u32>,
) -> Result<(), String> {
    let _ = engine.command_string("af remove @dialogue_boost");
    if enabled {
        let filter = build_dialogue_boost_filter(channels.unwrap_or(2));
        engine.command(&["af", "add", &filter])
    } else {
        Ok(())
    }
}

#[tauri::command]
pub fn mpv_set_anime4k(engine: tauri::State<'_, MpvEngine>, preset: String) -> Result<(), String> {
    let shaders = build_anime4k_shaders(&preset);
    engine.set_property("glsl-shaders", &shaders)
}

#[tauri::command]
pub fn mpv_set_visual_profile(
    engine: tauri::State<'_, MpvEngine>,
    profile: String,
) -> Result<(), String> {
    match profile.as_str() {
        "kai" => {
            let _ = engine.set_property("contrast", "4");
            let _ = engine.set_property("saturation", "6");
            let _ = engine.set_property("gamma", "2");
        }
        "vivid" => {
            let _ = engine.set_property("contrast", "8");
            let _ = engine.set_property("saturation", "12");
            let _ = engine.set_property("gamma", "3");
        }
        _ => {
            let _ = engine.set_property("contrast", "0");
            let _ = engine.set_property("saturation", "0");
            let _ = engine.set_property("gamma", "0");
        }
    }
    engine.command(&["show-text", &format!("Visual Profile: {}", profile.to_uppercase()), "2000"])
}

#[tauri::command]
pub fn mpv_set_audio_preset(
    engine: tauri::State<'_, MpvEngine>,
    preset: String,
) -> Result<(), String> {
    let _ = engine.command_string("af remove @kai_preset");
    match preset.as_str() {
        "night" => {
            let _ = engine.command(&[
                "af",
                "add",
                "@kai_preset:lavfi=[acompressor=threshold=-20dB:ratio=4:attack=20:release=250]",
            ]);
        }
        "cinema" => {
            let _ = engine.command(&[
                "af",
                "add",
                "@kai_preset:lavfi=[equalizer=f=60:width_type=o:width=1:g=2]",
            ]);
        }
        _ => {}
    }
    engine.command(&["show-text", &format!("Audio Preset: {}", preset.to_uppercase()), "2000"])
}

#[tauri::command]
pub fn mpv_set_svp(engine: tauri::State<'_, MpvEngine>, enabled: bool) -> Result<(), String> {
    let _ = engine.command_string("vf remove @SVP");
    if enabled {
        let portable = resolve_portable_config();
        let vpy = portable.join("svp_cinema.vpy");
        let filter = format!(
            "@SVP:vapoursynth=\"{}\":buffered-frames=8:concurrent-frames=16",
            vpy.to_string_lossy().replace('\\', "/")
        );
        engine.command(&["vf", "add", &filter])
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dialogue_boost_stereo_and_surround() {
        let stereo = build_dialogue_boost_filter(2);
        assert!(stereo.contains("@dialogue_boost"));
        assert!(stereo.contains("pan=stereo"));
        let surround = build_dialogue_boost_filter(6);
        assert!(surround.contains("FC=1.68*FC"));
        assert!(surround.contains("LFE=0.50*LFE"));
    }

    #[test]
    fn anime4k_presets() {
        assert_eq!(build_anime4k_shaders("off"), "");
        assert!(build_anime4k_shaders("fast").contains("Anime4K_Upscale_CNN_x2_M.glsl"));
        assert!(build_anime4k_shaders("hq").contains("Anime4K_Restore_CNN_VL.glsl"));
    }
}
