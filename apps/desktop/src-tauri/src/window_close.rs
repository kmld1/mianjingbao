use std::sync::Mutex;

use tauri::{
    AppHandle, Emitter, EventTarget, Manager, RunEvent, State, WebviewWindow, Window, WindowEvent,
};

use crate::error::AppError;

const MAIN: &str = "main";
const CLOSE_REQUESTED: &str = "mjb:window-close-requested";

#[derive(Default)]
struct CloseRequest {
    next: u32,
    pending: Option<u32>,
    destroying: bool,
}

impl CloseRequest {
    fn request(&mut self) -> Option<u32> {
        if self.destroying {
            return None;
        }
        if self.pending.is_none() {
            self.next = self.next.checked_add(1)?;
            self.pending = Some(self.next);
        }
        self.pending
    }

    fn complete(&mut self, id: u32, allow: bool) -> Result<(), AppError> {
        if self.pending != Some(id) {
            return Err(AppError::conflict("窗口关闭请求已失效。"));
        }
        self.pending = None;
        self.destroying = allow;
        Ok(())
    }
}

#[derive(Default)]
pub struct CloseCoordinator(Mutex<CloseRequest>);

impl CloseCoordinator {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, CloseRequest>, AppError> {
        self.0
            .lock()
            .map_err(|_| AppError::internal("无法处理窗口关闭请求。"))
    }
}

fn request_close(app: &AppHandle) {
    let state = app.state::<CloseCoordinator>();
    let id = state.lock().ok().and_then(|mut request| request.request());
    if let Some(id) = id {
        let _ = app.emit_to(EventTarget::webview_window(MAIN), CLOSE_REQUESTED, id);
    }
}

#[cfg(target_os = "macos")]
pub fn install_quit_guard(app: &AppHandle) -> Result<(), AppError> {
    use std::sync::OnceLock;
    static APP: OnceLock<AppHandle> = OnceLock::new();

    extern "C" fn should_quit() -> bool {
        let Some(app) = APP.get() else {
            return false;
        };
        if app.get_webview_window(MAIN).is_none()
            || app
                .state::<CloseCoordinator>()
                .lock()
                .is_ok_and(|state| state.destroying)
        {
            return true;
        }
        // AppKit calls us on the main thread. Never block it waiting for JS.
        crate::mac_menu::reveal(app);
        request_close(app);
        false
    }

    unsafe extern "C" {
        fn mjb_install_quit_guard(callback: extern "C" fn() -> bool) -> bool;
    }
    // SAFETY: setup runs on the main thread and both the callback and the
    // associated application handle remain valid for the process lifetime.
    if APP.set(app.clone()).is_err() || !unsafe { mjb_install_quit_guard(should_quit) } {
        return Err(AppError::platform("无法初始化退出时的草稿保护。"));
    }
    Ok(())
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event
        && window.label() == MAIN
    {
        api.prevent_close();
        // Keep the live WebView and drafts in the Dock. Quit still drains all writes.
        #[cfg(target_os = "macos")]
        {
            crate::speech::abort();
            let _ = window.emit_to(EventTarget::webview_window(MAIN), "mjb:stop-audio", ());
            if window.hide().is_ok() {
                return;
            }
        }
        request_close(window.app_handle());
    }
}

pub fn on_app_event(app: &AppHandle, event: RunEvent) {
    #[cfg(target_os = "macos")]
    if matches!(event, RunEvent::Reopen { .. }) {
        crate::mac_menu::reveal(app);
    }
    if let RunEvent::ExitRequested { api, .. } = event
        && app.get_webview_window(MAIN).is_some()
    {
        #[cfg(target_os = "macos")]
        if app
            .state::<CloseCoordinator>()
            .lock()
            .is_ok_and(|state| state.destroying)
        {
            return;
        }
        api.prevent_exit();
        #[cfg(target_os = "macos")]
        crate::mac_menu::reveal(app);
        request_close(app);
    }
}

fn check_caller(window: &WebviewWindow) -> Result<(), AppError> {
    if window.label() != MAIN {
        return Err(AppError::platform("当前窗口无权批准退出。"));
    }
    Ok(())
}

#[tauri::command]
pub fn pending_window_close(
    window: WebviewWindow,
    state: State<'_, CloseCoordinator>,
) -> Result<Option<u32>, AppError> {
    check_caller(&window)?;
    Ok(state.lock()?.pending)
}

#[tauri::command]
pub fn complete_window_close(
    window: WebviewWindow,
    state: State<'_, CloseCoordinator>,
    id: u32,
    allow: bool,
) -> Result<(), AppError> {
    check_caller(&window)?;
    state.lock()?.complete(id, allow)?;
    if allow && window.destroy().is_err() {
        state.lock()?.destroying = false;
        return Err(AppError::platform("无法关闭窗口，请重试。"));
    }
    #[cfg(target_os = "macos")]
    if allow {
        window.app_handle().exit(0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_requires_a_pending_native_request_and_consumes_it_once() {
        let mut state = CloseRequest::default();
        assert!(state.complete(1, true).is_err());
        let id = state.request().unwrap();
        assert_eq!(state.request(), Some(id));
        assert!(state.complete(id + 1, true).is_err());
        state.complete(id, true).unwrap();
        assert!(state.complete(id, true).is_err());
        assert_eq!(state.request(), None);
    }

    #[test]
    fn cancelled_close_never_authorizes_later_exit() {
        let mut state = CloseRequest::default();
        let cancelled = state.request().unwrap();
        state.complete(cancelled, false).unwrap();
        let next = state.request().unwrap();
        assert_ne!(next, cancelled);
        assert!(state.complete(cancelled, true).is_err());
        state.complete(next, true).unwrap();
    }
}
