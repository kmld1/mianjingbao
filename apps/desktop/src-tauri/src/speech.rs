//! macOS on-device dictation sends only a final, editable transcript.
use crate::error::AppError;
use tauri::ipc::Channel;

#[derive(serde::Serialize)]
pub struct SpeechEvent {
    status: i32,
    text: String,
}

#[cfg(target_os = "macos")]
mod apple {
    use super::*;
    use std::{
        ffi::{CStr, c_char},
        sync::Mutex,
    };
    static SESSION: Mutex<Option<(u32, Channel<SpeechEvent>)>> = Mutex::new(None);

    unsafe extern "C" {
        fn mjb_speech_start(
            id: u32,
            english: bool,
            callback: extern "C" fn(u32, i32, *const c_char),
        );
        fn mjb_speech_stop(id: u32, discard: bool);
    }

    extern "C" fn receive(id: u32, status: i32, text: *const c_char) {
        let sender = {
            let Ok(mut slot) = SESSION.lock() else { return };
            let Some((current, sender)) = slot.as_ref() else {
                return;
            };
            if *current != id {
                return;
            }
            let sender = sender.clone();
            if status != 1 {
                *slot = None;
            }
            sender
        };
        let text = if status == 0 && !text.is_null() {
            // SAFETY: Swift calls synchronously inside withCString. Copy the
            // string now and never retain its borrowed pointer.
            unsafe { CStr::from_ptr(text) }
                .to_string_lossy()
                .into_owned()
        } else {
            String::new()
        };
        if sender.send(SpeechEvent { status, text }).is_err() && status == 1 {
            stop(Some(id), true);
        }
    }

    pub(super) fn start(
        id: u32,
        english: bool,
        channel: Channel<SpeechEvent>,
    ) -> Result<(), AppError> {
        let mut slot = SESSION
            .lock()
            .map_err(|_| AppError::platform("语音输入暂不可用。"))?;
        if slot.is_some() {
            return Err(AppError::conflict("已有语音输入正在运行。"));
        }
        *slot = Some((id, channel));
        // SAFETY: Swift schedules the call on the main thread, receives only
        // scalar values and a callback with process lifetime.
        unsafe { mjb_speech_start(id, english, receive) }
        Ok(())
    }

    pub(crate) fn stop(id: Option<u32>, discard: bool) {
        if let Ok(mut slot) = SESSION.lock()
            && let Some((current, _)) = slot.as_ref()
            && id.is_none_or(|id| id == *current)
        {
            // SAFETY: Swift only consumes value arguments, matched by token.
            unsafe { mjb_speech_stop(*current, discard) }
            if discard {
                *slot = None;
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn abort() {
    apple::stop(None, true);
}

#[tauri::command]
pub async fn begin_dictation(
    window: tauri::WebviewWindow,
    token: u32,
    language: String,
    events: Channel<SpeechEvent>,
) -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    {
        if window.label() != "main"
            || !window.is_visible().unwrap_or(false)
            || !window.is_focused().unwrap_or(false)
            || !matches!(language.as_str(), "zh-CN" | "en")
        {
            return Err(AppError::platform("请在前台使用语音输入。"));
        }
        apple::start(token, language == "en", events)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, token, language, events);
        Err(AppError::platform("此系统使用 Web Speech。"))
    }
}

#[tauri::command]
pub fn end_dictation(token: u32, discard: bool) {
    #[cfg(target_os = "macos")]
    apple::stop(Some(token), discard);
    #[cfg(not(target_os = "macos"))]
    let _ = (token, discard);
}
