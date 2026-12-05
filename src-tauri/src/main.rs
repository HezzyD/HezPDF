// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|arg| arg == "--pdfium-worker") {
        let exit_code = hezpdf_snap_lib::run_pdfium_worker();
        std::process::exit(exit_code);
    }

    hezpdf_snap_lib::run();
}
