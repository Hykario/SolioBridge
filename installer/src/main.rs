#![cfg_attr(windows, windows_subsystem = "windows")]
mod activity;
mod backups;
mod board;
mod builder;
mod bundle;
mod disk;
mod job;
mod ui;
mod web;

fn main() -> std::process::ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let ok = match args.as_slice() {
        [] => match ui::launch() {
            Ok(()) => true,
            Err(_) => {
                rfd::MessageDialog::new().set_title("SolioBridge Installer").set_description("Cannot open the installer. Check your Windows graphics driver and display.").show();
                false
            }
        },
        [arg] if arg == "--check" => builder::options()
            .first()
            .is_some_and(|b| job::preflight(b, &activity::Reporter::default()).is_ok()),
        [arg, path] if arg == "--verify-archive" => {
            job::recovery(std::path::Path::new(path), &activity::Reporter::default()).is_ok()
        }
        _ => false,
    };
    if ok {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
}
