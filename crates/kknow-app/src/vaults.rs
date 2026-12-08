use crate::problem::{FileKind, LoadProblem};
use kknow_core::fsx::{self, Loaded as Read};
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Once;

use kknow_core::NoteId;
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const REGISTRY_FILE: &str = "vaults.json";

pub const LEGACY_FILE: &str = "last-vault.txt";

pub const HOTKEYS: usize = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LabelColor {
    Blue,
    Violet,
    Amber,
    Red,
    Green,
    Teal,
}

impl LabelColor {
    pub const ALL: [LabelColor; 6] = [
        LabelColor::Blue,
        LabelColor::Violet,
        LabelColor::Amber,
        LabelColor::Red,
        LabelColor::Green,
        LabelColor::Teal,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            LabelColor::Blue => "blue",
            LabelColor::Violet => "violet",
            LabelColor::Amber => "amber",
            LabelColor::Red => "red",
            LabelColor::Green => "green",
            LabelColor::Teal => "teal",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub color: LabelColor,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<String>,
}

impl VaultEntry {
    pub fn available(&self) -> bool {
        self.path.is_dir()
    }
}

pub const VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRegistry {
    #[serde(default = "current_version")]
    version: u32,
    #[serde(default)]
    vaults: Vec<VaultEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    active: Option<String>,
}

fn current_version() -> u32 {
    VERSION
}

impl Default for VaultRegistry {
    fn default() -> Self {
        VaultRegistry {
            version: VERSION,
            vaults: Vec::new(),
            active: None,
        }
    }
}

#[derive(Debug)]
pub struct Loaded {
    pub registry: VaultRegistry,
    pub problem: Option<LoadProblem>,
}

impl VaultRegistry {
    pub fn path(config_dir: impl AsRef<Path>) -> PathBuf {
        config_dir.as_ref().join(REGISTRY_FILE)
    }

    pub fn load(path: &Path) -> Result<Loaded> {
        let read = fsx::load_or_set_aside(path, |bytes| {
            serde_json::from_slice::<VaultRegistry>(bytes).map(|mut registry| {
                registry.tidy();
                registry
            })
        })
        .map_err(|source| Error::io(path, source))?;
        Ok(match read {
            Read::Missing => Loaded {
                registry: VaultRegistry::default(),
                problem: None,
            },
            Read::Parsed(registry) => Loaded {
                registry,
                problem: None,
            },
            Read::SetAside { broken, error } => Loaded {
                registry: VaultRegistry::default(),
                problem: Some(LoadProblem::new(FileKind::Vaults, broken, error)),
            },
        })
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|source| Error::io(parent, source))?;
        }

        let mut bytes = serde_json::to_vec_pretty(self).expect("the registry serializes");
        bytes.push(b'\n');

        fsx::write_atomic(path, &bytes).map_err(|source| Error::io(path, source))
    }

    fn tidy(&mut self) {
        let mut seen: Vec<String> = Vec::new();
        self.vaults.retain(|entry| {
            let fresh = !entry.id.is_empty() && !seen.contains(&entry.id);
            if fresh {
                seen.push(entry.id.clone());
            }
            fresh
        });

        if !self.active.as_ref().is_some_and(|id| seen.contains(id)) {
            self.active = self.vaults.first().map(|entry| entry.id.clone());
        }
    }

    pub fn entries(&self) -> &[VaultEntry] {
        &self.vaults
    }

    pub fn is_empty(&self) -> bool {
        self.vaults.is_empty()
    }

    pub fn get(&self, id: &str) -> Option<&VaultEntry> {
        self.vaults.iter().find(|entry| entry.id == id)
    }

    pub fn active(&self) -> Option<&VaultEntry> {
        self.active.as_deref().and_then(|id| self.get(id))
    }

    pub fn set_active(&mut self, id: &str) -> Result<()> {
        if self.get(id).is_none() {
            return Err(Error::UnknownVault(id.to_string()));
        }
        self.active = Some(id.to_string());
        Ok(())
    }

    pub fn by_hotkey(&self, number: usize) -> Option<&VaultEntry> {
        if number == 0 || number > HOTKEYS {
            return None;
        }
        self.vaults.get(number - 1)
    }

    pub fn find(&self, needle: &str) -> Option<&VaultEntry> {
        find_entry(&self.vaults, needle)
    }

    pub fn locate(&self, path: &Path) -> Option<(&VaultEntry, NoteId)> {
        let path = path.canonicalize().ok()?;
        let entry = self
            .vaults
            .iter()
            .find(|entry| path.starts_with(&entry.path))?;
        let relative = path.strip_prefix(&entry.path).ok()?;

        let hidden = relative
            .components()
            .any(|part| part.as_os_str().to_string_lossy().starts_with('.'));
        if hidden {
            return None;
        }
        NoteId::from_relative_path(relative).map(|id| (entry, id))
    }

    pub fn add(&mut self, path: impl AsRef<Path>, name: Option<String>) -> Result<&VaultEntry> {
        let path = path.as_ref();
        if !path.is_dir() {
            return Err(Error::NotADirectory(path.to_path_buf()));
        }
        let path = path
            .canonicalize()
            .map_err(|source| Error::io(path, source))?;

        if let Some(existing) = self.vaults.iter().find(|entry| entry.path == path) {
            return Err(Error::DuplicateVault(existing.path.clone()));
        }
        if let Some(other) = self
            .vaults
            .iter()
            .find(|entry| path.starts_with(&entry.path) || entry.path.starts_with(&path))
        {
            return Err(Error::NestedVault(path, other.path.clone()));
        }

        let name = name
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| folder_name(&path));

        let entry = VaultEntry {
            id: self.free_id(&name),
            color: self.free_color(),
            name,
            path,
            labels: Vec::new(),
        };

        self.vaults.push(entry);
        let added = self.vaults.last().expect("just added");
        if self.active.is_none() {
            self.active = Some(added.id.clone());
        }
        Ok(added)
    }

    pub fn remove(&mut self, id: &str) -> Result<VaultEntry> {
        let index = self
            .vaults
            .iter()
            .position(|entry| entry.id == id)
            .ok_or_else(|| Error::UnknownVault(id.to_string()))?;

        let removed = self.vaults.remove(index);
        if self.active.as_deref() == Some(id) {
            self.active = self.vaults.first().map(|entry| entry.id.clone());
        }
        Ok(removed)
    }

    pub fn rename(&mut self, id: &str, name: &str) -> Result<()> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::InvalidName(name.to_string()));
        }
        self.entry_mut(id)?.name = name.to_string();
        Ok(())
    }

    pub fn set_color(&mut self, id: &str, color: LabelColor) -> Result<()> {
        self.entry_mut(id)?.color = color;
        Ok(())
    }

    pub fn set_labels<'a>(
        &mut self,
        id: &str,
        labels: impl IntoIterator<Item = &'a str>,
    ) -> Result<()> {
        self.entry_mut(id)?.labels = clean_labels(labels);
        Ok(())
    }

    pub fn with_labels<'a>(&self, labels: impl IntoIterator<Item = &'a str>) -> Vec<&VaultEntry> {
        select_labels(&self.vaults, &clean_labels(labels))
    }

    fn entry_mut(&mut self, id: &str) -> Result<&mut VaultEntry> {
        self.vaults
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or_else(|| Error::UnknownVault(id.to_string()))
    }

    fn free_id(&self, name: &str) -> String {
        let base = slug(name);
        if self.get(&base).is_none() {
            return base;
        }
        (2..)
            .map(|number| format!("{base}-{number}"))
            .find(|candidate| self.get(candidate).is_none())
            .expect("a free ID exists")
    }

    fn free_color(&self) -> LabelColor {
        LabelColor::ALL
            .into_iter()
            .find(|color| self.vaults.iter().all(|entry| entry.color != *color))
            .unwrap_or(LabelColor::ALL[self.vaults.len() % LabelColor::ALL.len()])
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    All,
    Vault(String),
    Labels(Vec<String>),
}

impl Scope {
    pub fn of(vault: Option<&str>, labels: &[String]) -> Self {
        match vault {
            Some(wanted) => Scope::Vault(wanted.to_string()),
            None if labels.is_empty() => Scope::All,
            None => Scope::Labels(labels.to_vec()),
        }
    }
}

pub fn select<'a>(entries: &'a [VaultEntry], scope: &Scope) -> Result<Vec<&'a VaultEntry>> {
    match scope {
        Scope::All => Ok(entries.iter().collect()),
        Scope::Vault(wanted) => find_entry(entries, wanted)
            .map(|entry| vec![entry])
            .ok_or_else(|| Error::UnknownVault(wanted.clone())),
        Scope::Labels(labels) => Ok(select_labels(
            entries,
            &clean_labels(labels.iter().map(String::as_str)),
        )),
    }
}

fn find_entry<'a>(entries: &'a [VaultEntry], needle: &str) -> Option<&'a VaultEntry> {
    if let Some(entry) = entries.iter().find(|entry| entry.id == needle) {
        return Some(entry);
    }

    let lower = needle.to_lowercase();
    if let Some(entry) = entries
        .iter()
        .find(|entry| entry.name.to_lowercase() == lower)
    {
        return Some(entry);
    }

    let path = Path::new(needle).canonicalize().ok()?;
    entries.iter().find(|entry| entry.path == path)
}

fn select_labels<'a>(entries: &'a [VaultEntry], wanted: &[String]) -> Vec<&'a VaultEntry> {
    entries
        .iter()
        .filter(|entry| entry.labels.iter().any(|label| wanted.contains(label)))
        .collect()
}

pub fn clean_labels<'a>(raw: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut labels: Vec<String> = Vec::new();
    for label in raw {
        let label = label
            .trim()
            .trim_start_matches('#')
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("-")
            .to_lowercase();
        if !label.is_empty() && !labels.contains(&label) {
            labels.push(label);
        }
    }
    labels
}

fn folder_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for symbol in name.to_lowercase().chars() {
        if symbol.is_alphanumeric() {
            out.push(symbol);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }

    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "vault".to_string()
    } else {
        trimmed.to_string()
    }
}

const LEGACY_MACOS_DIR: &str = "Library/Application Support/dev.kknow.desktop";

static MACOS_MIGRATION: Once = Once::new();

pub fn xdg_config_dir(xdg: Option<OsString>, home: Option<PathBuf>) -> Option<PathBuf> {
    xdg.filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|home| home.join(".config")))
        .map(|dir| dir.join("kknow"))
}

pub fn move_legacy_config(old: &Path, new: &Path) -> io::Result<bool> {
    if fs::symlink_metadata(new).is_ok() || !old.exists() {
        return Ok(false);
    }
    if let Some(parent) = new.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(old, new)?;
    Ok(true)
}

fn migrate_macos_config(home: &Path, new: &Path) {
    let old = home.join(LEGACY_MACOS_DIR);
    if let Err(error) = move_legacy_config(&old, new) {
        eprintln!(
            "kknow: could not move the config folder from {} to {}: {error}",
            old.display(),
            new.display()
        );
    }
}

pub fn config_dir() -> Option<PathBuf> {
    if cfg!(target_os = "windows") {
        return std::env::var_os("APPDATA").map(|dir| PathBuf::from(dir).join("kknow"));
    }

    let home = std::env::var_os("HOME").map(PathBuf::from);
    let dir = xdg_config_dir(std::env::var_os("XDG_CONFIG_HOME"), home.clone());
    if let (true, Some(home), Some(dir)) = (cfg!(target_os = "macos"), &home, &dir) {
        MACOS_MIGRATION.call_once(|| migrate_macos_config(home, dir));
    }
    dir
}

pub fn open(config_dir: &Path) -> Result<Loaded> {
    let path = VaultRegistry::path(config_dir);
    let mut loaded = VaultRegistry::load(&path)?;

    if loaded.registry.is_empty() && migrate_legacy(config_dir, &mut loaded.registry)? {
        loaded.registry.save(&path)?;
    }
    Ok(loaded)
}

pub fn migrate_legacy(config_dir: &Path, registry: &mut VaultRegistry) -> Result<bool> {
    let legacy = config_dir.join(LEGACY_FILE);
    let Ok(text) = fs::read_to_string(&legacy) else {
        return Ok(false);
    };

    let path = PathBuf::from(text.trim());
    let added = path.is_dir() && registry.add(&path, None).is_ok();
    let _ = fs::remove_file(&legacy);
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    fn folder(root: &Path, name: &str) -> PathBuf {
        let path = root.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn os(value: &str) -> Option<OsString> {
        Some(OsString::from(value))
    }

    #[test]
    fn xdg_wins_over_home() {
        let dir = xdg_config_dir(os("/x"), Some(PathBuf::from("/h")));
        assert_eq!(dir, Some(PathBuf::from("/x/kknow")));
    }

    #[test]
    fn empty_or_missing_xdg_falls_back_to_home_config() {
        let expected = Some(PathBuf::from("/h/.config/kknow"));
        assert_eq!(xdg_config_dir(os(""), Some(PathBuf::from("/h"))), expected);
        assert_eq!(xdg_config_dir(None, Some(PathBuf::from("/h"))), expected);
    }

    #[test]
    fn no_xdg_and_no_home_gives_none() {
        assert_eq!(xdg_config_dir(None, None), None);
    }

    #[test]
    fn legacy_config_moves_to_an_absent_target() {
        let root = dir();
        let old = folder(root.path(), "old");
        folder(&old, "themes");
        fs::write(old.join("settings.json"), "{}").unwrap();
        fs::write(old.join("themes/a.json"), "a").unwrap();
        let new = root.path().join(".config/kknow");

        assert!(move_legacy_config(&old, &new).unwrap());
        assert_eq!(fs::read_to_string(new.join("settings.json")).unwrap(), "{}");
        assert_eq!(fs::read_to_string(new.join("themes/a.json")).unwrap(), "a");
        assert!(!old.exists());
    }

    #[test]
    fn legacy_config_does_not_touch_an_existing_target() {
        let root = dir();
        let old = folder(root.path(), "old");
        let new = folder(root.path(), "new");
        fs::write(old.join("settings.json"), "old").unwrap();
        fs::write(new.join("settings.json"), "new").unwrap();

        assert!(!move_legacy_config(&old, &new).unwrap());
        assert_eq!(
            fs::read_to_string(old.join("settings.json")).unwrap(),
            "old"
        );
        assert_eq!(
            fs::read_to_string(new.join("settings.json")).unwrap(),
            "new"
        );
    }

    #[test]
    fn missing_legacy_config_is_not_an_error() {
        let root = dir();
        let new = root.path().join(".config/kknow");

        assert!(!move_legacy_config(&root.path().join("old"), &new).unwrap());
        assert!(!new.exists());
    }

    #[test]
    fn legacy_config_move_reports_a_blocked_parent() {
        let root = dir();
        let old = folder(root.path(), "old");
        fs::write(root.path().join("blocker"), "").unwrap();

        assert!(move_legacy_config(&old, &root.path().join("blocker/kknow")).is_err());
        assert!(old.exists());
    }

    #[test]
    fn add_gives_a_name_an_id_and_a_colour() {
        let home = dir();
        let mut registry = VaultRegistry::default();

        let entry = registry.add(folder(home.path(), "Заметки"), None).unwrap();

        assert_eq!(entry.name, "Заметки");
        assert_eq!(entry.id, "заметки");
        assert_eq!(entry.color, LabelColor::Blue);
        assert_eq!(registry.active().unwrap().id, "заметки");
    }

    fn scoped_registry(home: &Path) -> VaultRegistry {
        let mut registry = VaultRegistry::default();
        for name in ["Work", "Home"] {
            registry.add(folder(home, name), None).unwrap();
        }
        registry.set_labels("work", ["Team"]).unwrap();
        registry
    }

    fn names(found: Result<Vec<&VaultEntry>>) -> Vec<String> {
        found
            .unwrap()
            .into_iter()
            .map(|entry| entry.name.clone())
            .collect()
    }

    #[test]
    fn a_scope_finds_a_vault_by_id_name_or_path() {
        let home = dir();
        let registry = scoped_registry(home.path());
        let entries = registry.entries();
        let path = home.path().join("Home").display().to_string();

        for wanted in ["home", "HOME", path.as_str()] {
            let scope = Scope::Vault(wanted.to_string());
            assert_eq!(names(select(entries, &scope)), ["Home"], "{wanted}");
        }
        assert_eq!(names(select(entries, &Scope::All)), ["Work", "Home"]);
    }

    #[test]
    fn a_scope_of_labels_ignores_hash_and_case() {
        let home = dir();
        let registry = scoped_registry(home.path());
        let scope = Scope::Labels(vec!["#TEAM".to_string()]);
        assert_eq!(names(select(registry.entries(), &scope)), ["Work"]);
        let none = Scope::Labels(vec!["other".to_string()]);
        assert!(select(registry.entries(), &none).unwrap().is_empty());
    }

    #[test]
    fn an_unknown_vault_in_a_scope_is_an_error() {
        let home = dir();
        let registry = scoped_registry(home.path());
        let error = select(registry.entries(), &Scope::Vault("nope".to_string())).unwrap_err();
        assert_eq!(error.to_string(), "vault is not found: nope");
    }

    #[test]
    fn labels_have_one_form() {
        assert_eq!(
            clean_labels(["Work", " #work ", "личное хранилище", "", "#"]),
            ["work", "личное-хранилище"]
        );
    }

    #[test]
    fn with_labels_takes_vaults_with_any_of_the_labels() {
        let home = dir();
        let mut registry = VaultRegistry::default();
        for name in ["Работа", "Учёба", "Дом"] {
            registry.add(folder(home.path(), name), None).unwrap();
        }
        registry.set_labels("работа", ["work", "ai"]).unwrap();
        registry.set_labels("учёба", ["#Study"]).unwrap();

        let names = |labels: &[&str]| -> Vec<String> {
            registry
                .with_labels(labels.iter().copied())
                .iter()
                .map(|entry| entry.name.clone())
                .collect()
        };
        assert_eq!(names(&["WORK"]), ["Работа"]);
        assert_eq!(names(&["work", "study"]), ["Работа", "Учёба"]);
        assert!(names(&["nothing"]).is_empty());
    }

    #[test]
    fn labels_survive_a_save_and_old_files_read_without_them() {
        let home = dir();
        let file = home.path().join(REGISTRY_FILE);
        let mut registry = VaultRegistry::default();
        registry.add(folder(home.path(), "notes"), None).unwrap();
        registry.save(&file).unwrap();
        assert!(
            !fs::read_to_string(&file).unwrap().contains("labels"),
            "пустой список не пишется"
        );

        registry.set_labels("notes", ["work"]).unwrap();
        registry.save(&file).unwrap();
        let loaded = VaultRegistry::load(&file).unwrap().registry;
        assert_eq!(loaded.entries()[0].labels, ["work"]);
    }

    #[test]
    fn names_may_repeat_but_ids_may_not() {
        let home = dir();
        let mut registry = VaultRegistry::default();

        registry
            .add(folder(home.path(), "a/notes"), Some("Notes".into()))
            .unwrap();
        let second = registry
            .add(folder(home.path(), "b/notes"), Some("Notes".into()))
            .unwrap();

        assert_eq!(second.id, "notes-2");
        assert_ne!(registry.entries()[0].color, registry.entries()[1].color);
    }

    #[test]
    fn a_file_inside_a_vault_is_its_note() {
        let home = dir();
        let notes = folder(home.path(), "notes");
        fs::create_dir_all(notes.join("Проекты")).unwrap();
        fs::create_dir_all(notes.join(".kknow")).unwrap();
        fs::write(notes.join("Проекты/kknow.md"), "# kknow\n").unwrap();
        fs::write(notes.join(".kknow/служебное.md"), "").unwrap();
        fs::write(home.path().join("README.md"), "").unwrap();
        let mut registry = VaultRegistry::default();
        registry.add(&notes, None).unwrap();

        let (entry, id) = registry
            .locate(&notes.join("Проекты/kknow.md"))
            .expect("файл из хранилища");
        assert_eq!(entry.name, "notes");
        assert_eq!(id.as_str(), "Проекты/kknow");

        assert!(registry.locate(&home.path().join("README.md")).is_none());
        assert!(
            registry
                .locate(&notes.join(".kknow/служебное.md"))
                .is_none(),
            "скрытую папку vault не читает"
        );
    }

    #[test]
    fn the_same_folder_is_not_added_twice() {
        let home = dir();
        let mut registry = VaultRegistry::default();
        let path = folder(home.path(), "notes");
        registry.add(&path, None).unwrap();

        let indirect = path.join(".");
        assert!(matches!(
            registry.add(&indirect, None),
            Err(Error::DuplicateVault(_))
        ));
        assert_eq!(registry.entries().len(), 1);
    }

    #[test]
    fn nested_vaults_are_refused_both_ways() {
        let home = dir();
        let outer = folder(home.path(), "notes");
        let inner = folder(home.path(), "notes/inner");

        let mut registry = VaultRegistry::default();
        registry.add(&outer, None).unwrap();
        assert!(matches!(
            registry.add(&inner, None),
            Err(Error::NestedVault(_, _))
        ));

        let mut other = VaultRegistry::default();
        other.add(&inner, None).unwrap();
        assert!(matches!(
            other.add(&outer, None),
            Err(Error::NestedVault(_, _))
        ));
    }

    #[test]
    fn a_folder_that_is_gone_stays_in_the_list() {
        let home = dir();
        let path = folder(home.path(), "внешний диск");
        let mut registry = VaultRegistry::default();
        registry.add(&path, None).unwrap();

        fs::remove_dir_all(&path).unwrap();

        assert_eq!(registry.entries().len(), 1);
        assert!(!registry.entries()[0].available());
    }

    #[test]
    fn round_trip_through_the_file() {
        let home = dir();
        let path = VaultRegistry::path(home.path());
        let mut registry = VaultRegistry::default();
        registry.add(folder(home.path(), "notes"), None).unwrap();
        registry.add(folder(home.path(), "work"), None).unwrap();
        registry.set_active("work").unwrap();

        registry.save(&path).unwrap();
        let loaded = VaultRegistry::load(&path).unwrap();

        assert!(loaded.problem.is_none());
        assert_eq!(loaded.registry, registry);
        assert_eq!(loaded.registry.active().unwrap().id, "work");
        assert!(!home.path().join("vaults.json.tmp").exists());

        let written = fs::read_to_string(&path).unwrap();
        assert!(written.contains(r#""version": 1"#), "{written}");
    }

    #[test]
    fn a_missing_file_is_an_empty_registry() {
        let home = dir();

        let loaded = VaultRegistry::load(&VaultRegistry::path(home.path())).unwrap();

        assert!(loaded.registry.is_empty());
        assert!(loaded.problem.is_none());
    }

    #[test]
    fn a_broken_file_is_set_aside_and_reported() {
        let home = dir();
        let path = VaultRegistry::path(home.path());
        fs::write(&path, "{ это не json").unwrap();

        let loaded = VaultRegistry::load(&path).unwrap();

        assert!(loaded.registry.is_empty());
        assert!(loaded.problem.is_some(), "о потере списка надо сказать");
        assert!(home.path().join("vaults.json.broken").is_file());
    }

    #[test]
    fn a_hand_edited_file_is_repaired_not_trusted() {
        let home = dir();
        let path = VaultRegistry::path(home.path());
        fs::write(
            &path,
            r#"{"version":1,"active":"нет такого","vaults":[
                 {"id":"a","name":"A","path":"/tmp/a","color":"blue"},
                 {"id":"a","name":"Дубль","path":"/tmp/b","color":"red"}]}"#,
        )
        .unwrap();

        let registry = VaultRegistry::load(&path).unwrap().registry;

        assert_eq!(registry.entries().len(), 1, "дубль по id выброшен");
        assert_eq!(
            registry.active().unwrap().id,
            "a",
            "активное — первое живое"
        );
    }

    #[test]
    fn removing_the_active_vault_moves_the_mark() {
        let home = dir();
        let mut registry = VaultRegistry::default();
        registry.add(folder(home.path(), "notes"), None).unwrap();
        registry.add(folder(home.path(), "work"), None).unwrap();
        registry.set_active("work").unwrap();

        registry.remove("work").unwrap();

        assert_eq!(registry.active().unwrap().id, "notes");
        assert!(matches!(
            registry.remove("work"),
            Err(Error::UnknownVault(_))
        ));
    }

    #[test]
    fn found_by_id_name_or_path() {
        let home = dir();
        let mut registry = VaultRegistry::default();
        let path = folder(home.path(), "notes");
        registry.add(&path, Some("Работа".into())).unwrap();

        assert!(registry.find("работа").is_some());
        assert!(registry.find("работа".to_uppercase().as_str()).is_some());
        assert!(registry.find(path.to_str().unwrap()).is_some());
        assert!(registry.find("нет такого").is_none());
    }

    #[test]
    fn hotkeys_are_positions_in_the_list() {
        let home = dir();
        let mut registry = VaultRegistry::default();
        registry.add(folder(home.path(), "notes"), None).unwrap();
        registry.add(folder(home.path(), "work"), None).unwrap();

        assert_eq!(registry.by_hotkey(1).unwrap().id, "notes");
        assert_eq!(registry.by_hotkey(2).unwrap().id, "work");
        assert!(registry.by_hotkey(3).is_none());
        assert!(registry.by_hotkey(0).is_none());
    }

    #[test]
    fn the_remembered_folder_becomes_the_first_vault() {
        let home = dir();
        let notes = folder(home.path(), "notes");
        fs::write(
            home.path().join(LEGACY_FILE),
            format!("{}\n", notes.display()),
        )
        .unwrap();

        let mut registry = VaultRegistry::default();
        assert!(migrate_legacy(home.path(), &mut registry).unwrap());

        assert_eq!(registry.entries().len(), 1);
        assert_eq!(registry.active().unwrap().name, "notes");
        assert!(
            !home.path().join(LEGACY_FILE).exists(),
            "второго источника правды остаться не должно"
        );
        assert!(!migrate_legacy(home.path(), &mut registry).unwrap());
    }

    #[test]
    fn a_name_without_letters_still_gets_an_id() {
        assert_eq!(slug("!!!"), "vault");
        assert_eq!(slug("Мои заметки 2026"), "мои-заметки-2026");
        assert_eq!(slug("  Work — ASW  "), "work-asw");
    }
}
