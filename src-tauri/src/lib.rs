mod annotate;
mod audio;
mod auth;
mod camera;
mod error;
mod library;
mod preflight;
mod recorder;
mod targets;

use audio::AudioState;
use auth::AuthState;
use recorder::{commands, RecorderState};
use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        // Windows-এর নিজস্ব notification (Action Center): admin-এর নতুন উত্তর
        .plugin(tauri_plugin_notification::init())
        // অ্যাপ পেছনে থাকলেও কাজ করা হটকি (কোনটা কখন চালু, তা UI ঠিক করে)
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // অটো-আপডেট: GitHub Releases থেকে নতুন ভার্সন, আর আপডেটের পর অ্যাপ রিস্টার্ট
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(RecorderState::default())
        .manage(AudioState::default())
        .manage(AuthState::default())
        .invoke_handler(tauri::generate_handler![
            camera::camera_show,
            camera::camera_hide,
            camera::camera_set_visible,
            annotate::annotate_open,
            annotate::annotate_set_drawing,
            annotate::annotate_close,
            targets::list_windows,
            targets::window_info,
            targets::restore_window,
            targets::area_select_open,
            targets::area_select_done,
            targets::area_select_cancel,
            targets::area_frame_show,
            targets::area_frame_hide,
            commands::probe_machine,
            commands::probe_version,
            commands::default_output_dir,
            commands::start_recording,
            commands::stop_recording,
            commands::camera_chunk,
            commands::pause_recording,
            commands::resume_recording,
            commands::recording_status,
            commands::open_recording,
            commands::reveal_recording,
            commands::change_speed,
            commands::cancel_export,
            commands::discard_recording,
            commands::debug_lower_fps,
            library::list_recordings,
            library::recording_info,
            library::rename_recording,
            library::delete_recording,
            library::allow_preview,
            recorder::recovery::list_recoverable,
            recorder::recovery::recover_session,
            recorder::recovery::discard_session,
            audio::commands::audio_devices,
            audio::commands::audio_start,
            audio::commands::audio_stop,
            audio::commands::audio_set_mix,
            auth::auth_sign_in,
            auth::auth_cancel,
            auth::auth_restore,
            auth::auth_sign_out,
            auth::computer_name,
            preflight::preflight,
            preflight::fix_mic,
            preflight::prepare_test_dir,
            preflight::delete_test_recording,
            preflight::analyze_recording,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            match event {
                RunEvent::Exit => commands::shutdown(&app.state::<RecorderState>()),
                // মূল উইন্ডো বন্ধ হলে ক্যামেরা বাবলও বন্ধ, নাহলে অ্যাপ বন্ধই হতো না
                RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::Destroyed,
                    ..
                } if label == "main" => {
                    // মূল উইন্ডো বন্ধ হলে সাথের ছোট উইন্ডোগুলোও (নইলে অ্যাপ বন্ধ হয় না)
                    for label in [camera::LABEL, "area", "areaframe", annotate::BAR, annotate::CANVAS] {
                        if let Some(w) = app.get_webview_window(label) {
                            let _ = w.close();
                        }
                    }
                }
                _ => {}
            }
        });
}
