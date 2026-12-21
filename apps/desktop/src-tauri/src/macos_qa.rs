//! Native test driver. Compiled only for the unbundlable QA identifier.
//! Only the local parent process can use the inherited pipes. No port, URL
//! handler, filesystem watcher, or IPC command is added to the app.
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufRead, IsTerminal};
use tauri::{LogicalSize, WebviewWindow};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Eval { expression: String },
    Resize { width: u32, height: u32 },
    Zoom { factor: f64 },
    Focus,
    Fullscreen { active: bool },
    Close,
}

fn emit(id: u64, value: Value) {
    println!("MJB_NATIVE_QA {}", json!({"id":id,"value":value}));
}

pub(crate) fn start(window: WebviewWindow) {
    if std::io::stdin().is_terminal() || std::env::var("MJB_QA_PIPE").as_deref() != Ok("1") {
        return;
    }
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(id) = msg["id"].as_u64() else {
                continue;
            };
            let Ok(req) = serde_json::from_value::<Request>(msg["command"].clone()) else {
                emit(id, Value::Null);
                continue;
            };
            let result = match req {
                Request::Eval { expression } => {
                    let js = format!(
                        "(()=>{{try{{return JSON.stringify({{data:({expression})}})}}catch(e){{return JSON.stringify({{error:String(e)}})}}}})()"
                    );
                    if window
                        .eval_with_callback(js, move |s| {
                            let raw: Value = serde_json::from_str(&s).unwrap_or_default();
                            let value = raw
                                .as_str()
                                .and_then(|s| serde_json::from_str(s).ok())
                                .unwrap_or(raw);
                            emit(id, value);
                        })
                        .is_err()
                    {
                        emit(id, Value::Null)
                    }
                    continue;
                }
                Request::Resize { width, height } => {
                    window.set_size(LogicalSize::new(width, height))
                }
                Request::Zoom { factor } => window.set_zoom(factor),
                Request::Focus => window.set_focus(),
                Request::Fullscreen { active } => window.set_fullscreen(active),
                Request::Close => window.close(),
            };
            emit(id, json!({"data":result.is_ok()}));
        }
    });
}
