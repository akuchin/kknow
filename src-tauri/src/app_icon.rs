use kknow_app::settings::AppIcon;
use tauri::image::Image;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

include!(concat!(env!("OUT_DIR"), "/app_icons.rs"));

fn images(icon: AppIcon) -> Option<(&'static [u8], &'static [u8])> {
    ICONS
        .iter()
        .find(|(id, _, _)| *id == icon.id())
        .map(|(_, macos, full)| (*macos, *full))
}

pub fn apply<R: Runtime>(app: &AppHandle<R>, icon: AppIcon) {
    let Some((macos, full)) = images(icon) else {
        eprintln!("the app icon {} has no image", icon.id());
        return;
    };
    for window in app.webview_windows().values() {
        set_window_icon(window, full);
    }
    set_dock_icon(app, macos);
}

pub fn apply_to_window<R: Runtime>(window: &WebviewWindow<R>, icon: AppIcon) {
    if let Some((_, full)) = images(icon) {
        set_window_icon(window, full);
    }
}

fn set_window_icon<R: Runtime>(window: &WebviewWindow<R>, full: &'static [u8]) {
    let result = Image::from_bytes(full).and_then(|image| window.set_icon(image));
    if let Err(error) = result {
        eprintln!("cannot set the window icon: {error}");
    }
}

#[cfg(target_os = "macos")]
fn set_dock_icon<R: Runtime>(app: &AppHandle<R>, macos: &'static [u8]) {
    use objc2::AnyThread;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let result = app.run_on_main_thread(move || {
        let Some(marker) = MainThreadMarker::new() else {
            return;
        };
        let data = NSData::with_bytes(macos);
        match NSImage::initWithData(NSImage::alloc(), &data) {
            Some(image) => unsafe {
                NSApplication::sharedApplication(marker).setApplicationIconImage(Some(&image));
            },
            None => eprintln!("cannot decode the Dock icon"),
        }
    });
    if let Err(error) = result {
        eprintln!("cannot set the Dock icon: {error}");
    }
}

#[cfg(not(target_os = "macos"))]
fn set_dock_icon<R: Runtime>(_app: &AppHandle<R>, _macos: &'static [u8]) {}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT: &str = env!("CARGO_MANIFEST_DIR");

    fn list() -> Vec<String> {
        let text = include_str!("../../scripts/app-icons.json");
        let entries: Vec<serde_json::Value> = serde_json::from_str(text).unwrap();
        entries
            .iter()
            .map(|entry| entry["id"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn the_list_file_matches_the_enum() {
        let wanted: Vec<&str> = AppIcon::ALL.iter().map(|icon| icon.id()).collect();

        assert_eq!(list(), wanted);
    }

    #[test]
    fn every_variant_has_its_image_files() {
        for id in list() {
            for file in ["macos.png", "macos-512.png", "full.png"] {
                let path = format!("{ROOT}/icons/variants/{id}/{file}");
                assert!(std::path::Path::new(&path).is_file(), "{path}");
            }
            let preview = format!("{ROOT}/../ui/public/app-icons/{id}.png");
            assert!(std::path::Path::new(&preview).is_file(), "{preview}");
        }
    }

    #[test]
    fn the_table_has_a_decodable_image_for_every_icon() {
        for icon in AppIcon::ALL {
            let (macos, full) = images(icon).unwrap_or_else(|| panic!("{}", icon.id()));
            assert!(Image::from_bytes(macos).is_ok(), "{}", icon.id());
            assert!(Image::from_bytes(full).is_ok(), "{}", icon.id());
        }
    }
}
