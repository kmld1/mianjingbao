// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if !mianjingbao_desktop_lib::run_pdf_import_worker() {
        mianjingbao_desktop_lib::run();
    }
}
