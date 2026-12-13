use std::fmt::Write as _;
use std::path::{Path, PathBuf};

fn main() {
    delay_load_comctl32();
    write_icon_table();
    tauri_build::build()
}

fn write_icon_table() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let list = manifest.join("../scripts/app-icons.json");
    let variants = manifest.join("icons/variants");
    println!("cargo:rerun-if-changed={}", list.display());
    println!("cargo:rerun-if-changed={}", variants.display());

    let text = std::fs::read_to_string(&list).expect("scripts/app-icons.json is missing");
    let entries: Vec<serde_json::Value> =
        serde_json::from_str(&text).expect("scripts/app-icons.json is not a list");

    let mut table = String::from("pub const ICONS: &[(&str, &[u8], &[u8])] = &[\n");
    for entry in entries {
        let id = entry["id"].as_str().expect("a variant has no id");
        let macos = icon_file(&variants, id, "macos.png");
        let full = icon_file(&variants, id, "full.png");
        writeln!(
            table,
            "    ({id:?}, include_bytes!({macos:?}), include_bytes!({full:?})),"
        )
        .unwrap();
    }
    table.push_str("];\n");

    let out = PathBuf::from(std::env::var("OUT_DIR").expect("out dir"));
    std::fs::write(out.join("app_icons.rs"), table).expect("cannot write the icon table");
}

fn icon_file(variants: &Path, id: &str, name: &str) -> String {
    let path = variants.join(id).join(name);
    assert!(path.is_file(), "the icon {id} has no {name}");
    path.canonicalize()
        .expect("icon path")
        .to_string_lossy()
        .into_owned()
}

fn delay_load_comctl32() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc") {
        return;
    }
    println!("cargo:rustc-link-arg=/DELAYLOAD:comctl32.dll");
    println!("cargo:rustc-link-arg=delayimp.lib");
}
