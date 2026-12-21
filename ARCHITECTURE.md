# kknow — architecture and design decisions

This document is for a new person on the project. It tells what the project is,
how it works, why it works this way, and where the traps are. For the user's
view of the app, read [README.md](README.md). For the next tasks, read
[TODO.md](TODO.md).

## What it is

kknow is a fast, local-first knowledge base for plain Markdown files. The
important logic is in Rust, not in the frontend. This is intentional.

The goals for the MVP (minimum viable product) are: speed; Markdown; sync
plugins (first, S3-compatible storage); full-text search; themes.

## Principles not to break

1. **Files are the source of truth.** A vault is a usual folder of `.md`
   files. Any editor can open them. The link graph, the search index and the
   sync state are a cache that kknow can build again. If you delete the cache,
   you lose no data.
2. **The core knows nothing about the UI (user interface).** No crate in
   `crates/` depends on Tauri. Thus the project has two equal frontends: the
   window and the CLI (command-line interface).
3. **Sync is a plugin behind a trait.** S3 (Amazon Simple Storage Service) is
   the first implementation of `SyncProvider`. It is not a function inside the
   core. The next backend must not need changes to the algorithm.
4. **The code has no comments.** Names, small functions and types say what
   the code does. This document says why. A comment goes out of date without
   a test to show it, so the project allows none (see "No comments" below).

## Stack

| Task | Tool | Why |
|---|---|---|
| Shell | Tauri 2 | small binary, Rust core, system webview |
| Editor | CodeMirror 6 | mature, extensible, many Markdown editors use it |
| Markdown | `pulldown-cmark` | fast CommonMark, pull API |
| Search | `tantivy` | "Lucene in Rust", queries in milliseconds |
| File watching | `notify` + `notify-debouncer-full` | cross-platform |
| Frontend | TypeScript + Vite, no framework | thin UI, focus on Rust |
| Sync | `opendal` | one API for S3/MinIO/R2 |

The frontend is plain TypeScript on purpose. A reactivity layer would take
attention away from Rust, and Rust is the purpose of the project.

## Layout

```
crates/
  kknow-core    Vault, Note, NoteId, fsx (atomic write, set aside) — the vault model, reading and writing files
  kknow-index   markdown parsing, wiki links, tags, link graph, HTML, tantivy
  kknow-crypto  the cipher, the key file and the locked-note format; no input or output
  kknow-sync    manifests, sync plan, conflicts, configuration, S3, folder, git
  kknow-run     commands on targets: manifest, Runner trait, running with a timeout;
                modules error, target, locate, process, outcome, spec, runner, login, glob
  kknow-app     Workspace, vault registry, app settings, themes, watcher, the default commands
  kknow-cli     the kknow binary — the same thing in the terminal
src-tauri/      commands on top of kknow-app, background watchers, keychain
                commands/ has one module per domain (vaults, notes, links, search,
                attachments, marks, proposals, trash, windows) and `mod.rs` for the
                shared helpers. `generate_handler!` lists the full paths, such as
                `commands::notes::load_note`, and the bindings test reads them
tools/no-comments  the check that the code has no comments (a dev tool, not a part of the app)
ui/             the interface: TypeScript, Vite, CodeMirror 6; two windows — main and settings
testdata/vault  a small vault for manual checks
site/           the user documentation: VitePress, `.github/workflows/docs.yml` publishes it
docs/mockup/    the redesign mockup the header, status bar and settings were built from
```

Dependencies go in one direction only: `core → {index, sync, run} → app →
{cli, src-tauri}`, and `crypto → {sync, app}`. `kknow-run` does not depend even on `core`; `kknow-crypto` depends on no other kknow crate. A module that
runs external programs must know nothing about note parsing. The caller gives
it a target that is ready to use.

- **One module writes files safely: `kknow_core::fsx`.** `write_atomic(path,
  bytes)` writes `<file name>.tmp`, calls `sync_all` on it, copies the
  permissions of the old file, renames it over the target and syncs the folder
  (Unix). On an error it removes the temp file. Thus a power loss leaves the old
  file or the new file whole. `write_atomic_via(path, temp, bytes)` takes the
  temp path for the callers whose temp name is a contract: `FolderProvider`
  (`<key>.kknow-tmp`, which `list` skips), the attachment save
  (`.<name>.kknow-tmp`, hidden) and `files::write` (`<file>.kknow-tmp`).
  `set_aside(path)` renames a broken file to `<file name>.broken`, and
  `load_or_set_aside(path, parse)` returns `Missing`, `Parsed` or `SetAside`.
  Every crate calls these functions; no other code builds a `.tmp` or a
  `.broken` path. The helpers do not create the parent folder: the caller
  does. `commands.json` is the one exception for `.broken`: a broken file is
  reported and stays in place.
- **`kknow-run` has no defaults and no file write.** The default commands
  (`confluence`, `agent`, `AGENT_VAR`, `MODE_VAR`) and the save of
  `commands.json` (`save_manifest`) live in `kknow_app::commands`. The
  functions `Manifest::load(path, defaults)` and `CommandSet::load(path,
  defaults)` get the defaults from the caller. A run ends in one way:
  `RunEnd` is `exited`, `timedOut` or `stopped`, and `Outcome::ok()` is true
  only for `exited` with code 0. `Target::vault` is `Option<VaultRef>`: a file
  outside a vault has none.
- **Boolean parameters that stay.** A `bool` that is data and not a switch
  between two code paths stays: the `done` of a task, `login` and `confirm`
  of a command, `enabled` of a setting, `is_embed` of a wiki link, `all` of a
  list, `staged` of a git diff and the `example` flag of the CLI. The code
  paths that a `bool` once selected have names now: `store_plain` and
  `store_sealed`, and `HtmlShape::Document` and `HtmlShape::Fragment`.
- **Names that tell the lock state.** `Workspace::read_plain` refuses a locked
  note, `read_decrypted` opens it. `set_task_plain` and `set_task_decrypted`
  follow the same rule. `Status::waits_for_agent` tells that a thread waits
  for the agent, and `USER_AUTHOR` and `AGENT_AUTHOR` are the two authors.
- **Attachment header names are one constant.** `ATTACHMENT_NAME_HEADER` and
  `ATTACHMENT_FILE_HEADER` are in `kknow_app::attachments`. The bindings
  generator writes them to `ui/src/bindings.ts`, and the window uses them.

A vault keeps its service data in a hidden folder inside the vault. The vault
does not treat this folder as notes. The files are:

- `.kknow/sync.json` — the snapshot of the last sync.
- `.kknow/remote.json` — the storage address and the conflict policy. For git,
  the address and the sign-in.
- `.kknow/bookmarks.json` — bookmarks.
- `.kknow/threads/<id>.json` — the thread of an `@agent#id` comment.
- `.kknow/proposals/<id>.json` — an edit that an agent proposed.
- `.kknow/lock.json` — the key of locked notes, wrapped by the password and
  by the recovery code.
- `.kknow/themes/*.json` — themes.
- `.kknow/trash/<entry>/…` — deleted notes and folders.

The window and the terminal share data in the app config directory
(`vaults::config_dir`):

- `vaults.json` — the vault registry.
- `settings.json` — app settings.
- `commands.json` — commands.
- `files.json` — standalone files that you opened without a vault.
- `mcp.json` — the MCP server of the app: on or off, the port, the token.
- `themes/*.json` — shared themes.

On macOS and Linux, the directory is `$XDG_CONFIG_HOME/kknow`, or
`~/.config/kknow` when the variable is not set or is empty (`xdg_config_dir`).
Windows uses `%APPDATA%\kknow`. macOS does not use `Application Support`: that
folder is hard to find, to back up and to move to a different computer. The
fallback is `~/.config` and not a value from the shell, because an app that
starts from the Dock does not get the variables of `config.fish`. Then the
window and the CLI would read two different folders. A different
`XDG_CONFIG_HOME` for the window needs `launchctl setenv`.

On macOS, the first `config_dir` call in a process moves the old folder
`~/Library/Application Support/dev.kknow.desktop` to the new place with one
`rename` (`move_legacy_config`). The window and the CLI both do it. If the new
folder exists, nothing moves and the old folder stays: the folders never merge.
A failed move goes to standard error and does not stop the app. The keychain
service name and the WebKit data keep the old identifier.

### Data flow on edit

1. Editor → `save_note` command → `Workspace::save` → file write.
2. kknow updates the parse, the search index and the graph.
3. kknow replies to the UI with the new HTML and backlinks.

External edit:

1. Watcher → `VaultEvent` → `Workspace::apply`.
2. kknow sends the `vault-changed` event to the window.
3. The UI updates the list and, if necessary, the open note.

## Core: parsing, graph, files

- `NoteId` is a path relative to the root, without the extension. It refuses
  `..` and absolute paths.
- `Vault` walks the folder. It skips hidden folders, for example `.git` and the
  hidden folders of other tools. It reads files.

  The `NoteId` has no extension, but the vault keeps the real file of each
  note (`Note.path`): `.md`, `.markdown` or `.mdown`. Every operation uses this
  file, so a note never gets a second copy with another extension. A new note
  gets `.md`. `rename` and `copy` keep the extension of the source. If two
  files give one ID, for example `a.md` and `a.markdown`, `rescan` keeps the
  first by the order `md`, `markdown`, `mdown` (then by path), so the result
  does not depend on the order of the walk. `Vault::duplicates` lists the
  skipped files and the CLI prints a warning. The vault does not delete or
  merge the skipped file, because it can hold text that the user wants. Sync
  keeps the remote key `<id>.md`: the extension is a local detail.

  It writes atomically through `fsx::write_atomic`. It updates (`refresh`) one file. It moves and copies a
  note to a new identifier, and it moves a folder. All of these operations
  refuse to overwrite a path that a file already uses. A case-insensitive disk
  does not confuse them: `Note` → `note` is the same file, not a different one.
- `Vault::remove` and `Vault::remove_folder` do not delete files. They move the
  item to the trash (`kknow_core::Trash`, `.kknow/trash`):
  - Each delete gets an entry folder. Its name is the delete time in Unix
    seconds, with `-2`, `-3`… for a second delete in the same second.
  - Inside the entry, the item keeps its path from the vault root. A restore
    moves each file back to that path.
  - The move is one `rename`: the trash is on the file system of the vault.
  - Each move to the trash first removes entries older than 30 days. This
    costs one directory read.
  - A restore refuses to overwrite a file. If one file of the entry is taken,
    nothing moves.
  - The watcher sees the old path disappear and reports `Removed`. It skips
    the new path, because the path is hidden. `Workspace::delete` already
    removed the note from the index, so the event changes nothing.
- Parsing: `[[link]]`, `[[link|alias]]`, `[[link#Heading]]`,
  `[[link#^block]]`, `![[embed]]`, Markdown links, tags, frontmatter.
  Headings know their line. A block ID is `^id` at a line end after a space;
  a caret in code, math or frontmatter is text.
- `Workspace::link_target` follows a link from a note: the note, the line of
  its heading or block, and all anchors of the note for completion.
- Frontmatter gives scalar fields (`Frontmatter::fields`) and, for one known
  key, a list (`Frontmatter::list`): `[a, "b"]` or `- item` lines. This is
  not a YAML parser. `ParsedNote.aliases` comes from `aliases`, or from the
  older `alias`.
- A link graph with wikilink resolution rules (full path, then file name, and
  so on) and backlinks. Each edge keeps the span of its link in the source
  note.
  - `Workspace::backlink_lines` gives each backlink with its line, in three
    parts: the text before the link, the link and the text after it
    (`lines::LineContext`, a few words on each side).
  - The graph does not keep the line text. `backlink_lines` reads each
    source note one time. Thus the lines are not in `NoteView`, which comes
    back after each save. The window asks for them (`note_backlinks`) when
    it shows them.
  - `kknow backlinks` and the MCP tool `backlinks` print the same rows:
    `note:line  text of the line` (`text::backlink_row`).
- Unlinked mentions (`crates/kknow-app/src/mentions.rs`): places where the
  file name or an alias of a note stands as plain text.
  - The search index gives the candidate notes (`SearchIndex::containing`,
    a phrase query). The analyzer stems words, so this is a superset.
    `kknow_index::mention::find` then checks the source text: any case, word
    boundaries, the longer name first.
  - Not a mention: code, HTML blocks, frontmatter, links, tags, the note
    itself. Text between inline tags (`<b>Plan</b>`) counts: a person reads
    it.
  - `link_mention` reads the source again and checks that the span is still
    the same mention; else `NotAMention`. It writes `[[name]]` or
    `[[name|text]]`, with the shortest link that finds the note from the
    source. It uses the plain save, as `set_task` does: the text was read a
    moment ago, and a conflict copy for one link would be noise.
- A rename or a move rewrites the links that point to the moved notes
  (`Relink` in `kknow-index`, `Workspace::relink` in `kknow-app`).
  - The rule: a link must find the same note after the move. A link that still
    finds it stays as it is. Thus `[[kknow]]` survives a move to a different
    folder, and kknow does not touch the file.
  - A broken link gets the full path. A link by name gets the new name if the
    name finds the note. Else it also gets the full path.
  - Only the target changes. The alias, `#Heading`, `#^block`, the `!` of an
    embed and a written `.md` stay. A Markdown link keeps its angle brackets,
    or it gets `%20` for a space.
  - The rewrite uses the parser spans, so links in code and math stay.
  - It reads only possible sources: the moved notes, their backlinks and the
    backlinks of notes with the new name. A moved note can also lose its own
    links: `[[Notes]]` can find a different nearest `Notes` from the new folder.
  - The notes go through the normal save path (`Workspace::store`). Thus the
    hash marks the write as our own, and search and graph get the new text.
- `Workspace::stats` gives notes, folders and size.

## Search

- `SearchIndex` uses tantivy. It indexes text, title, tags and path. It has a
  Russian stemmer. The syntax has `tag:rust`, `title:kknow`, `-word` and
  phrases in quotes.
- kknow also searches the last word of the query as a word prefix. Thus the
  list becomes shorter while you type. Each result has a snippet with
  highlights.
- The watcher sends edits from outside the app to the parse, the graph and the
  search. You do not need to do anything.
- `search_all` searches all vaults, or only the ones in `vaults` (the label
  filter of the sidebar). Each hit knows its folder. A hit from a
  different vault shows the label of that vault. When you open such a hit, the
  window first switches the vault and then opens the note. `search_all` skips
  vaults that are not available. The hit limit (20) applies to each vault, not
  to the full response.

## Sync

- `SyncProvider` is a trait with four operations (`get`, `put`, `delete`,
  `list`). It is **synchronous**: async code never got into the core. Only the
  S3 implementation needs `tokio`, and the `s3` feature hides it. The
  blocking opendal facade panics on a thread that drives async tasks, and the
  window runs `#[tauri::command(async)]` in such a task. So a call from async
  code goes to a separate thread (`s3::blocking`).
- Implementations:
  - `MemoryProvider` — for algorithm tests.
  - `S3Provider` through `opendal` — S3, MinIO, R2. It has an endpoint, a
    region, a prefix in the bucket and access keys.
  - `FolderProvider` — a usual folder. It also covers iCloud and Dropbox.
- `Manifest` is a list of notes with content hashes. It has no modification
  times on purpose: computer clocks drift, and S3 sets its own upload time. One
  format describes three states: local, remote, and the snapshot of the last
  successful sync (`.kknow/sync.json`).
- kknow compares these three manifests and makes a `Plan` of actions:
  `Upload`, `Download`, `RemoveLocal`, `RemoveRemote`, `KeepBoth`.
- **Shared files.** A closed list of `.kknow` files syncs with the notes
  (`kknow_sync::shared`): `bookmarks.json`, `lock.json`, `threads/*.json`,
  `proposals/*.json`. They belong to the notes: a comment that an agent
  answered on the laptop must have its answer on the desktop.
  - The list is closed on purpose. A new file in `.kknow` does not leave the
    machine until someone adds it, so a secret or a machine path cannot leave
    by accident. `is_shared` is also the check of a remote key: no `/` and no
    `..` in the record name.
  - The manifest keeps them in a separate `files` map, and the plan has a
    separate list of `FileAction`s. The note part with `NoteId` and the
    conflict copies stays as it was. The hash rules are one function
    (`decide_hashes`) for both.
  - The `files` field came after format 1 without a new version. An older
    build ignores it and drops it on its next write; then `reconcile` finds
    the objects again by the key list, as it does for notes from other
    programs.
  - A conflict is a merge, not a copy. A copy of `bookmarks.json` would do
    nothing: no part of the app reads it. The engine takes a `Merge` function
    (`with_merge`), and `kknow_app::merge` knows the formats: bookmarks are a
    union, thread messages a union in time order, a decision on an edit wins
    over "pending". A file that does not parse keeps the local version.
  - `kknow_app::merge::sync_engine` builds the engine with the merge for both
    frontends, so neither one can forget it. Git gets the same function
    (`Git::with_merge`): a merge conflict in a shared file is joined, not
    copied.
  - Threads and proposals are read from disk on each call, so after a sync
    only bookmarks are read again (`absorb`). The window gets the notes of the
    changed records as "updated" and draws their comments again.
- `ConflictPolicy` has three values:
  - `KeepBoth` — the default. kknow saves the other version as a copy next to
    the note. You lose nothing.
  - `PreferLocal`.
  - `PreferRemote`.

  kknow gets the conflict list from the copy files
  (`kknow_sync::is_conflict_copy`), not from a log.
- `RemoteConfig` is the configuration of the vault. It has a tagged provider
  (`{"provider":{"kind":"s3",…}}` or `{"kind":"folder","path":"…"}`), the
  conflict policy and the auto-sync interval. kknow still reads the old format,
  with the S3 fields at the root of the file. A dedicated test checks this. This
  struct has no field for the secret key, by design. `kknow_sync::connect` makes
  the provider from the configuration.
- The storage is a mirror of the vault: a note is at `<id>.md`, the manifest
  at `.kknow/manifest.json`. Other programs also write there (a person, an
  agent). So before the plan, `reconcile` compares the remote manifest with
  the object list: an unlisted `.md` object gets a hash from its content and
  downloads as a remote note; an entry with no object is a remote delete. A
  change in place by another program is not seen: the list has no content.
- `FolderProvider` uses the same keys as the bucket. It writes through a temp file and `rename`. It skips its own
  `.kknow-tmp` files.

  If you delete a file that does not exist, the operation
  succeeds. A key from a foreign manifest cannot cause a write outside the
  folder. The provider refuses `..`, empty segments and absolute paths. iCloud
  can keep a file in the cloud only (`.name.icloud`). The provider lists such a
  file under its real name, and a read of it gives a clear error.

  `open` creates the last folder of the path only. A missing parent is a disk
  that is not connected or a cloud drive that is not installed: a new folder
  there would sync with nothing, without a word.
- **Errors of a first start have a cause.** `provider::Error` has a `Cause`:
  refused keys, no bucket, no answer, no access to a folder, no folder. S3
  finds it in the opendal error (its kind, the S3 code in the text, a
  temporary error of the HTTP client); the folder finds it in the
  `io::ErrorKind`. Git has no codes, so `git::classify` reads the stable lines
  of its stderr (`Could not resolve host`, `Authentication failed`,
  `Repository not found`, `'origin' does not appear…`). The CLI prints the
  English text of the cause, and the window maps each cause to its own code
  (`src-tauri/src/errors.rs`). Other errors keep a short text of the library,
  without the HTTP headers. A test serves S3 errors from a local fake server,
  so it needs no network and no MinIO.
- A vault with a folder that it cannot read does not open: `io_text` names
  the folder. Skipping it is not safe: the manifest would lose its notes, and
  the next sync would delete them in the storage.
- The sync has three parts:
  1. `stage` makes the plan and reads the content to send. It holds the vault
     lock.
  2. `transfer` does the network work. It does **not** hold the vault.
  3. `commit_local` writes the files. It holds the lock again. `RemoveLocal`
     goes through `Vault::remove`, so the note goes to the trash.

  `run` joins the three parts for the terminal. Thus a note save does not wait
  until the sync ends.
- Both frontends build the engine with `kknow_sync::engine(config, secret)`:
  the provider and the conflict policy come together. Only the secret differs
  (the keychain or an environment variable).
- The window joins the three parts itself (`src-tauri/src/sync.rs`,
  `exchange`), not `kknow-app`. The parts take the vault lock, and the lock
  (`VaultSlot`) belongs to the window: the CLI owns its `Workspace` alone and
  calls the one-step `Workspace::sync`. The status and the events are also
  window things. If the steps moved into `kknow-app`, it would need a lock
  abstraction for one caller.
- Progress is `Progress { done, total }` over the actions of the plan.
- `src-tauri/src/sync_status.rs` keeps the state of each vault
  (`off | idle | syncing | conflict | error`). It also keeps the time of the
  last successful sync, the conflict count and the address. It sends each
  change as a `sync-status` event.
- Auto-sync: the interval is in the vault configuration (git has none). Each vault has a
  scheduler thread. The thread reads the interval again each second. It skips a
  tick during a sync.

  Each vault allows one sync at a time (`VaultSlot::begin_sync`). A manual sync
  of a busy vault returns the code `syncBusy`, and the status does not change.

  After a failure, it makes the pause two times longer, up
  to eight times the interval. The `Cadence` type holds this rule, and a test
  checks it without a wait. Before the window closes, kknow syncs one last time
  each vault with auto-sync. It waits for a maximum of five seconds. Only the
  main window starts this last sync: closing Settings does not use it. If an
  update install fails, the last sync is allowed again (`CloseLatch`). A vault
  that already syncs is waited for, not synced twice.
- The window keeps the secret key in the OS (operating system) keychain under
  the storage address. The terminal has no keychain. There the key comes from an
  environment variable (`KKNOW_S3_*`, `KKNOW_FOLDER`).

### Encryption

The plan and its decisions are in
[docs/encryption-2026.md](docs/encryption-2026.md).

- **A wrapper, not a change in the algorithm.** `Encrypted<P>`
  (`kknow_sync::encrypted`) is a `SyncProvider` on top of S3 or a folder.
  The engine, the plan and the conflicts see logical keys and plain bytes.
  The bytes and the names are changed in `kknow-crypto`, which does no
  input or output.
- **Names are encrypted too.** A note name such as `Health/Diagnosis` tells
  too much. AES-SIV is deterministic, so a logical key always gives the same
  stored key, and `get`/`put` need no table of names. The whole path is one
  name (the tree is hidden), cut into segments of 200 characters for the
  255-byte limit of a file name. Base32, not base64: a folder can be on a
  file system that does not see the case of letters.
- **An envelope for the key.** A random data key encrypts the storage;
  `.kknow/key.json` keeps it wrapped by Argon2id from the passphrase and by
  the recovery code. A new passphrase rewrites only this file. The recovery
  code has 128 random bits, so it uses a fast hash, not Argon2.
- **The logical key is the associated data** of each object: a storage owner
  cannot swap two notes without detection. Padding to 256 bytes hides small
  edits. Rollback is not detected: see the threat model in the plan.
- **The encryption check is in the engine, not in the trait.** `SyncProvider`
  has only `get`, `put`, `delete` and `list`: a backend knows nothing about
  encryption. `SyncEngine` holds a `Storage`, which is `Plain` or
  `Encrypted`. `Storage::prepare` runs at the start of `stage`, not in `plan`:
  it writes, and `--dry-run` must not write. For `Plain` it
  refuses a storage that has `key.json`, so a device without the key never
  writes plain notes there. For `Encrypted` it calls `Encrypted::prepare`, which checks `key.json` against its
  key (`WrongKey` after encryption was turned on again), keeps the plain stub
  manifest, and encrypts plain notes and shared files of other programs. It
  gives their keys back, and the engine takes their hashes again: a plain
  edit in place becomes a remote change. Without encryption such an edit is
  not seen.
- **The stub manifest** has format 2 and `"encrypted": true`. An older build
  stops at the format check; a current build without the key reads the flag
  and says `Locked`. The real manifest has an encrypted name, so the two do
  not collide. If `init` stops after `key.json`, the next sync with the key
  moves the plain manifest under encryption; a plain manifest next to an
  encrypted one is `MixedStorage` and needs a person.
- **Where the key is.** The window keeps the data key in the keychain under
  `<address> encryption key`, next to the S3 secret. The CLI has no keychain:
  each `kknow sync` opens the key with `KKNOW_SYNC_PASSPHRASE` or a prompt,
  and finds an encrypted storage that the settings do not mark. A new storage
  address in the form resets the `encrypted` flag: it is a different storage.
- Argon2 and `blake2` have `opt-level = 3` in the dev profile. 128 MiB
  without optimization takes seconds, and a debug window must unlock fast.

### Locked notes

A locked note is encrypted in the vault folder, not only in the storage. The
plan was issue #12; the model follows Apple Notes: one password for each
vault opens all its locked notes until the app closes.

- **The format and the crypto are in `kknow_crypto::locked`**, next to the
  rest of `kknow-crypto`: the envelope (`KeyFile`, Argon2id, the recovery
  code) and the cipher are there, and the sync engine must tell a locked
  note itself, so `kknow-sync` depends on `kknow-crypto`. The crypto does no
  input or output, and the vault locks notes with no sync involved, so it is
  a crate and not a module of sync. A separate key context (`Cipher::for_locked_notes`) keeps the
  notes key apart from a sync key. The session is `kknow_app::lock`.
- **The file stays a `.md` text file with the same name.** The vault, the
  watcher, sync and git read it as any note. The text is an armor: `BEGIN`
  and `END` lines, a notice for other editors, `Key:` with a hash of the
  notes key, and the sealed text in base32. `is_locked` checks only the first
  line, so each read can afford it.
- **The sealed text is one line.** git merges different lines by itself, and
  a merge of two halves of two ciphertexts is garbage. With one line, two
  edits always conflict, and the conflict becomes a copy, as for any note.
- **The associated data is a constant, not the path.** A rename or a move
  must not need a new encryption. The cost: a person with disk access can
  swap two locked notes without detection.
- **`Key:` tells another key from damage.** Two devices that set a password
  before a sync have two keys; the error then says "locked with another
  password" (`OtherNotesKey`), not "damaged".
- **The key lives only in `Workspace::notes_key`.** Not in the keychain, not
  on disk: a restart or `lock_all` closes the notes. `lock.json` is a shared
  file of sync, so a second device opens them with the same password. Its
  merge keeps the local version: two wrapped keys cannot be joined.
- **The index never has the text.** `ingest` gives a locked note the parse
  of an empty text, also in an open session. Search finds it by name; it has
  no links, tags, tasks or comments in the graph. Links to it still work.
- **Two reads.** `Workspace::read` refuses a locked note with `NoteLocked`,
  also in an open session. It is the read of MCP tools, threads, proposals,
  sections (hover and embeds) and the CLI, so they cannot leak the text by
  accident. `Workspace::open_text` decrypts it for the window. `set_task`
  (MCP) and `set_task_unlocked` (the window) are two methods for the same
  reason.
- **Each write seals.** `store` looks at `locked`, and `store_as` takes the
  flag for a conflict copy: the copy of a locked note is locked too.
  `save_if_unchanged` opens the disk text before the compare.
- **No bookmarks.** A bookmark keeps the text of its line in
  `bookmarks.json`, so a locked note forgets its bookmarks, and the window
  hides the bookmark button.
- **Sync keeps both versions.** The manifest entry has `locked: true` (a field
  after format 1, ignored by older builds). `decide` uses `KeepBoth` for such a
  note whatever the policy: it cannot read the two texts to pick one.
- **The window** has a panel over the editor and the preview
  (`lock-view.ts`), as the trash view. One form has five uses: open, set the
  first password, confirm the password before Lock or Remove lock, show the
  recovery code, and set a new password after the code. A closed note comes
  as `NoteView { closed: true }` with no text, and `onEdit` and `saveNow`
  skip it. The lock icons read `locks.ts`; a click on an open lock in the
  tree sends `kknow:lock-all`, because the lock zone is above the tree.

### Git

- **Git is not a `SyncProvider`.** It has commits, branches and its own merge.
  Four operations on files cannot describe it, so it is a separate algorithm
  in `kknow_sync::git`. In the settings it is one more variant of `Provider`
  (`{"kind":"git","url":…,"auth":…}`), and `connect` refuses it. `exchange`
  in the window and `sync` in the CLI take a different branch for git.
- **kknow runs the `git` program, not a library.** SSH keys, credential
  helpers, `~/.gitconfig` and LFS then work as in the terminal. `git2` needs C
  code in the build and its own work for each sign-in method; `gix` cannot push
  well yet. It is fair to ask a git user to have git.
- **The path to git is an app setting, and kknow asks for it.** An app from
  the Dock has the `PATH` of launchd, without homebrew, and `/usr/bin/git` on
  macOS can be a stub that offers to install the Xcode tools. "Find" in the
  settings uses `kknow_run::locate`, the same search as for interpreters. The
  CLI has the `PATH` of the terminal: it uses `KKNOW_GIT` or `git`.
- **Sign-in has three ways** (`GitAuth`): the git setup of the machine (SSH
  agent, credential helper), a token of this repository in the keychain, or a
  token in an environment variable. A variable comes from the process first and
  then from the login shell: `kknow_run::login` runs `$SHELL -l -c` and prints
  the value between marks. This is the same reason as for `login` in commands:
  an app from the Dock does not see the variables of `config.fish`. kknow reads
  the variable on each sync and keeps nothing.
- **The token never goes to disk.** It goes to git in `KKNOW_GIT_TOKEN`, and a
  credential helper in a `-c` option prints it. An empty helper before it turns
  off the helpers of the user for this run: otherwise git would save our token
  in their keychain. An address with a login or a token is refused, because git
  writes the address to `.git/config`.
- **Two ways to connect, and no third.** An empty vault (service files only)
  gets `init`, `origin` and a checkout of the default remote branch. kknow asks
  `ls-remote` first, so a wrong address or token leaves no half-made `.git`. A
  vault that is already a repository must be its root, and the address comes
  from `origin`. A folder with notes and no `.git` is refused: two histories of
  the same notes need decisions that a form cannot ask about.
- **The person commits; sync does not.** The changes view stages, unstages,
  discards and commits (`git add -A`, `git reset`, `git checkout`,
  `git commit`). `git reset`, not
  `git restore --staged`: the second fails before the first commit. A sync is
  `fetch`, `merge`, `push`. Git has no auto-sync and no conflict policy
  (`RemoteConfig::auto_sync` gives 0).
- **Merge, not rebase.** A rebase replays each local commit and can stop on
  each one, with "ours" and "theirs" swapped. A merge stops once, and stage 2
  is always local and stage 3 remote. Git merges different parts of one note by
  itself. For a real conflict the local file stays, the remote version goes to
  a conflict copy with the same mark as the other providers, and kknow commits
  the merge. A note never gets `<<<<<<<` marks.
- **Uncommitted edits stop a merge, not get stashed.** A stash that does not
  apply again leaves marks in the work tree. git refuses a merge that would
  overwrite uncommitted edits, and kknow shows the file names
  (`GitLocalChanges`).
- **The lock covers the merge only.** Fetch and push do not touch files and
  run without the vault lock. The merge writes files, so it holds the lock, and
  the workspace reads the vault again after it. The changes view commands also
  take the lock, so a commit never meets a running merge. The window announces
  the changed notes itself (`git::announce`): after the reload, the watcher
  does not see them as new.
- **The machine files stay out of the repository.** kknow adds
  `/.kknow/remote.json`, `/.kknow/sync.json`, `/.kknow/*.tmp`,
  `/.kknow/trash/` and `/.trash/` to `.git/info/exclude`, once. This file is
  local: the `.gitignore` of the user does not change. Bookmarks, themes and
  commands go into the repository. `Git::status` checks the lines too, not
  only `attach`: a vault connected before a line was added gets it then.
- **A discard keeps the old version in the trash.** `Workspace::git_discard`
  moves the work tree file to the vault trash and only then runs
  `git checkout` (to the index, or to HEAD for the staged side; a file that
  HEAD does not have leaves the index with `git rm --cached`). git cannot give
  back what it overwrites; the trash can.
- **Commits work without an identity.** If git has no `user.name` or
  `user.email`, kknow adds `-c user.name=kknow -c user.email=kknow@localhost`
  to the commit and the merge. The message about `user.email` does not help a
  person who only writes notes.
- **No questions to a terminal.** git runs with `GIT_TERMINAL_PROMPT=0` and
  `GCM_INTERACTIVE=never`, and a stalled connection fails after 30 seconds
  (`http.lowSpeedTime`).
- The window opens the changes view from the sync segment of the status bar:
  for git, commits come before a sync. The shortcut and the palette still
  sync at once.
- **The changes view covers the editor and the preview**, as the trash view
  does: the diff needs the width, and a panel in the right pane had no room
  for it. A narrow column holds the lists and the commit form, the rest is the
  diff of the selected file. The diff is the text of `git diff` (`Git::diff`,
  command `git_diff`), with a colour for each line kind; a better diff view
  can replace it later. An untracked file is not in the index, so its diff is
  `git diff --no-index /dev/null <file>`, which exits with 1 when the files
  differ. A note the user opens closes the view; a re-read of the open note
  from the disk does not.

## Vaults

- `kknow-app::vaults` is the registry of the folders that kknow knows. Each
  entry has a stable identifier, a name, a path, a label colour and a position.
  The sync configuration does not go into the registry. It stays in the folder.
- An entry also has text labels (`labels`). They select vaults:
  `kknow mcp --label work`. They are not the label colour: the colour is a
  mark for the eye, and the labels are words for the command line.
  - `clean_labels` keeps one form: no `#`, lower case, spaces become hyphens,
    no repeats. A person types a label in two places (the settings and
    `--label`), and `#Work` must find `work`.
  - An empty list is not written (`skip_serializing_if`), and an old file
    reads as empty. Thus the registry version stays 1.
  - `with_labels` takes the vaults with at least one of the labels: repeated
    `--label` means "both groups", not "only vaults in both".
  - The window edits them in the settings as chips. The labels of the other
    vaults are offered there, so a group keeps one spelling. The settings
    window does not tell the main window about it, so the MCP float reads the
    vault list itself on each open, and the main window reads it again on
    focus (`refreshVaultsOnFocus`).
  - In the main window the labels are a filter, not marks on rows: one row of
    chips above the tree (`#label-filter`). A label on each vault row would
    repeat the same words over the whole tree. The pure part is
    `ui/src/vault-labels.ts`: several picked labels mean "any of them", as
    with `--label`, and the active vault always stays, or the tree would hide
    where the open note lives. The filter also narrows the palette search:
    `search_all` takes the vault ids and does not open the others, so a
    hidden large vault costs no indexing.
- kknow canonicalizes the path when you add a vault. The registry refuses
  duplicates and folders inside each other (`NestedVault`). If a folder
  disappears, it stays in the list with the mark "unavailable".

  If the file is
  broken, kknow renames it to `vaults.json.broken` and starts a new list. It
  returns the error to the caller, and the status bar shows it. kknow repairs a
  file that a person edited by hand: it drops repeated identifiers. If the
  active vault does not exist, kknow uses the first available vault.
- `AppState` holds the registry and a map of open vaults. Each vault has its
  own lock (`VaultSlot`). The lock lets many readers in at once (search, agent
  reads), and only a write is exclusive. Slow work (`git status`, `git diff`,
  the stop of the agent server) runs outside the lock. Thus a network sync in one vault does not delay a save
  in a different vault. Vaults open lazily: on a switch, a search or a sync.
  After that, they stay open with their parse and index.
- Each vault has one watcher. The `vault-changed` event has the vault
  identifier, and the window ignores the edits of other vaults. When you remove
  a vault from the list, kknow sets its `closed` flag, and its thread stops.
- Commands take an optional `vault`. Without it, they use the active vault.
- The window keeps memory for each vault (`kknow:folders:<id>` and similar
  keys). It keeps collapsed folders, recent notes and the last open note. ⌘2
  returns you
  to the place where you stopped.
- Four actions meet in one function, `adopt` (`src-tauri/src/lib.rs`):
  - `open -a kknow ~/notes`;
  - "Open With" in Finder;
  - a command-line argument;
  - a folder that you drag into the window.

  `adopt` adds the folder to the registry. If the folder is already in the
  list, `adopt` makes it active. macOS sends these actions as a
  `RunEvent::Opened` event. Thus the app starts through
  `build(…).run(|app, event| …)`, not through `run(…)`. The app also declares
  the `public.folder` document type in `src-tauri/Info.plist`
  (`LSHandlerRank = Alternate`: kknow does not take double-clicks on folders).

  kknow reads the registry and the settings **before** it builds the app. Read
  the pitfall about the order below. If kknow refuses a folder, it writes the
  reason to standard error.
- The window gets such a folder through the `vault-opened` event and switches
  to it. If the event comes before the window loads, the window does not get
  it. This is not a problem: on load the window opens the active vault anyway.
- The window listens for drag and drop on the webview
  (`getCurrentWebview().onDragDropEvent`), not through `listen`. The shell sends
  `tauri://drag-*` to one specific webview.
- An image file that you drop on the open note does not go to `adopt`. The
  drop event has the point in physical pixels. The window changes it to CSS
  pixels and asks the editor for the text position (`Editor.dropPosition`).
  If the point is on the editor, the image goes into the note. The other paths
  of the same drop go to `adoptDropped`, as before. A drop in a different
  location keeps the old behaviour.

## Standalone files

A standalone file is a Markdown file that you open without a vault. Examples:
a `README.md` from a repository, a draft on the desktop.

- The list is `kknow-app::files::OpenFiles`, in the file `files.json` next to
  the vault registry. kknow canonicalizes the paths. The order is the order in
  which you opened the files. If you open a file again, its position does not
  change. If the file is broken, kknow renames it to `.broken`, as with the
  registry.
- **kknow forgets a missing file**, but it keeps a missing vault. A vault can
  disappear for reasons that we do not control, for example a disconnected
  disk. A loss of its sync configuration would be bad. If a standalone file
  disappears, almost always a person deleted or moved it by hand. A row that
  points to
  nothing only interferes. kknow forgets the file in these cases:
  - when it reads the list at startup (it writes the list again immediately);
  - on each `list_files`;
  - when an open fails;
  - when it compares the file with the disk on window focus.
- A file from a known vault is a note of that vault, not a standalone file
  (`VaultRegistry::locate`). If not, one note would have two rows in the window.
  The second row would have no links and no search. A file in the hidden
  folder of a vault (`.kknow`) is not a note for the vault. It stays a
  standalone file.
- The folder of the file does **not** become a vault. A double-click on
  `README.md` is not a reason to parse, index and sync all of the repository.
  Thus a standalone file has no graph, search or backlinks, because their
  scope is paths from the vault root.
- A standalone file gets commands: it is a note without a vault. It gets the
  commands for notes that have no `vaults` and no `match`. These two fields
  mean "only there", and a file is in no vault and has no root. Read
  "Commands on targets". `[[links]]` in the preview are
  broken. kknow has nothing to resolve them against. A guess from nearby files
  that kknow did not parse would be random.
- A standalone file has no watcher. kknow sees an external edit when it
  compares the file with the disk on window focus. kknow writes with a check
  (`save_if_unchanged`).

  If the file changed, the other version stays on disk.
  kknow saves our version as a copy `README (conflict <hash>).md`, and the copy
  appears in the list. The write goes through a temporary `.kknow-tmp` and
  `rename`, and it copies the permissions of the old file. Without this, a file
  that only you can read would silently become readable by others.

  Someone can
  delete the file outside kknow while it has unsaved edits. Then the write
  restores
  the file. If the file has no unsaved edits, the window closes and
  forgets it.
- **The window can read and write only files from the list**
  (`AppState::known_file`). The path comes from the frontend. Without this
  check, `save_file` could write to any location. A file gets into the list only
  when a person selects it. Ways to select: a dialog, drag and drop, Finder, an
  argument. `reveal_note` uses the same method: the core computes or checks the
  path.
- In the window, a standalone file uses the same `NoteView`, with `file: true`
  and `id` as an absolute path. `saveNow`, the preview and the disk check use
  this field to select the `*_file` commands. The window keeps the last open
  file in `kknow:file`. An open of a vault note clears this key. Thus at startup
  the window reads it before `useVault`.
- A double-click in Finder comes as the same `RunEvent::Opened` as a folder.
  kknow puts the "open" request into `AppState::pending` and sends the window
  an empty `file-opened` event. The window takes the request with the
  `take_opened_file` command, on the event or on load, whichever comes first.

  On a cold start, the window would not get an event with the path in it.
  For a file, "open the active one" does not help, as it does for a vault. A
  file from a
  different vault makes that vault active in the core. Thus on a cold start the
  window opens that vault.
- Association with `.md`: `Info.plist` declares `net.daringfireball.markdown`
  with `LSHandlerRank = Default`. It also imports the type for older macOS.
  This puts kknow into "Open With". Only a person can make kknow the default
  app. Thus "Settings → General" has a button:
  - `src-tauri/src/association.rs` calls Launch Services
    (`LSSetDefaultRoleHandlerForContentType`) through FFI (foreign function
    interface).
  - This is the second `unsafe` in the project after `killpg`. A `CfString`
    type wraps it and releases the memory itself.
  - Apple marks these functions as deprecated, but they work. When they stop,
    only one file needs a change.
  - Launch Services does not know an app that is not in `/Applications`. It
    returns `-10814`, and kknow changes this code into a clear error.

## Themes

- A theme is a manifest in `.kknow/themes/<id>.json`: name, author, base
  (`light`/`dark`) and values of known variables. It is not CSS: a theme author
  sets colours and does not write styles.
- Parsing and validation are in `kknow-app::theme`. Thus they are the same for
  the window and the terminal. An unknown variable or an incorrect value does
  not break the theme. It becomes a warning. If kknow cannot parse a file, the
  file goes into the list of errors. It does not silently disappear.
- In the window, `data-theme` enables the built-in base, and the variables of
  the manifest go on top of it. The window keeps the selected theme between
  starts. If the theme disappears, the window uses the light theme. If the new
  vault does not have the theme, the window does not forget it. It waits until
  the theme is available again. Without this, ⌘2 would silently reset the look.
- Shared themes are in `<config_dir>/themes/`. You can see them from any vault
  and with no vault. Many folders have no themes of their own, and nobody will
  copy a favourite theme into each folder. A vault theme with the same name has
  priority over the shared one. Someone put it there on purpose, for example
  with changes for that folder. The `shadowsGlobal` flag tells the window that
  a shared copy already exists.
- kknow gives the path to the shared folder at startup (`AppState::use_themes`),
  as with the path to the commands file. The code does not find the path
  itself. Tests must not read the real folder of the person who runs them.
- Built-in themes (`gruvbox`, `gruvbox-light`, `paper`) are manifests in
  `crates/kknow-app/themes/`, and `include_str!` puts them into the binary. The
  app comes from a release or Homebrew, and a new user has no theme files.
  Files in the app bundle or a copy into the shared folder at first start would
  be worse: the first gives a file that nobody can edit, the second writes into
  the user's folder without asking. A built-in theme goes through the same
  checks as a file. The order is built-in, then shared, then vault, and a later
  theme with the same `id` wins. Thus a user can change a built-in theme: put a
  file with its `id` into the shared folder. `shadowsGlobal` stays true only
  over a shared copy: a built-in theme has no file to update.
- `paper` is the default theme (`DEFAULT_THEME`). A settings file that names a
  theme keeps it: `save` writes the whole struct, so no migration is needed.
  The window fallback for an unknown theme stays `light`, because the base
  themes work without the theme list.
- `font-reading` is the font of the note text. In `:root` it defaults to
  `var(--font-text)`, so a theme that does not set it keeps its look. No
  built-in theme sets it: Paper uses the system font, as Gruvbox does, because
  the serif looked heavy in the window. The app still carries Literata for
  own themes. The font is in `ui/src/fonts/literata/` and not on the
  network: the CSP is `default-src 'self'`, and notes must work offline. Four
  variable files (Latin and Cyrillic, normal and italic) cover all weights.
- The sizes of a note (`--note-font`, `--note-line`, `--note-column`) are the
  same for all themes and for Read mode and live preview. Thus a mode switch
  does not move the text. The note scale is the variable `--note-scale` on both
  views, because a fixed base size ignores a percent font size.
- "Make shared" (`theme::share`) copies the file byte for byte. It does not
  build the manifest again. Thus the copy keeps the variables that this version
  does not know yet. The `id` comes from the window. Thus the core refuses any
  value that looks like a path and not like a file name.

## App icon

- The icon color is a global setting (`appIcon` in `settings.json`). It is a
  preference of the person, not of a vault or a theme.
- The icon of the bundle is fixed at build time. Thus the window app sets the
  icon at run time: `NSApplication.setApplicationIconImage` on macOS, and
  `WebviewWindow::set_icon` on Windows and Linux. It does this at start, when
  `set_settings` saves a new value, and for each window that opens later.
  `src-tauri/src/app_icon.rs` does this; the core only knows the `AppIcon` enum.
- Finder, Launchpad, the Start menu, the `.exe` file and Wayland docks read the
  bundled icon. It is the default `slate-blue` variant.
- `scripts/app-icons.json` is the only list of variants and colors.
  `pnpm icons` (`scripts/gen-app-icons.py`) draws all images from it: the
  variants, the bundled icons and the site images. The images are in the
  repository, so the build needs no Python. `src-tauri/build.rs` reads the list
  and embeds the images. The Rust enum repeats the ids only, and a test checks
  that they match the list.

## Commands on targets

A command is your own program that you attach to a note, a folder or a vault.
Examples: publish a page to Confluence, run a linter, make an archive.

- A command is an entry in `commands.json`. It has `id`, `name`, `kind` (the
  program that runs it), `script` and an optional scope. The scope has these
  fields:
  - `targets` (`note`, `folder`, `vault`);
  - `vaults` (identifiers from the registry);
  - `match` (path patterns from the vault root);
  - `requires` (frontmatter fields).

  An empty condition does not limit anything. Thus a manifest with four fields
  works everywhere: in all vaults and on standalone files.
- A standalone file is a `note` target, not a fourth kind (`Target::file`). A
  separate kind would hide all existing commands from files until you mark
  each one. The vault ID is empty, the command starts in the folder of the
  file, and the script gets no `KKNOW_VAULT*` and no `KKNOW_NOTE`. With
  `KKNOW_VAULT`, `kknow list` in the script would take the folder as a vault.
  The window sends the path, and the core accepts only a file from the list of
  open files, as for `save_file`. In the terminal: `kknow run <id> --file
  README.md`. It needs no vault.
- There are more fields:
  - `cwd` — `vault` by default, or `target`;
  - `timeoutSeconds` — 60;
  - `confirm` — ask before the run (the window does this);
  - `login` — read the shell profile;
  - `env`;
  - `program` — a program to use instead of the default, for example python
    from a virtual environment.

  The file also has its own `env`. All commands get it, and the `env` of a
  command goes on top of it.
- **A missing `commands.json` gives the shipped commands** (`kknow_app::commands::defaults`):
  `confluence` and `agent`. Both `Manifest::load` and `CommandSet::load` give
  them, so the window, the form and the CLI agree. kknow does not write the
  file on a read. The first save in the form, "Reveal" and `kknow commands
  --example` write it. After that the file is the only source: an empty list
  is the choice of the user, and the defaults do not come back.
- `agent` gives the `@agent` comments of a note to a coding agent. `AGENT` in
  the `env` of the command picks the program: `claude` or `copilot`. It is a
  variable, not two commands, because the task text is the same for both and
  must stay in one place. The script is `sh`, not fish: a shipped command must
  work on a machine without fish. Thus the script adds `~/.local/bin` and
  `/opt/homebrew/bin` to `PATH` itself. Each agent gets only read and edit
  (`--allowedTools "Read,Edit(./**)"`, `--allow-tool "write($KKNOW_PATH)"`),
  `cwd` is the folder of the note, and `confirm` is on. For claude the rule
  must have a path: a bare `Edit` allows the Edit tool alone, and an agent
  that rewrites much of the note uses Write, which `-p` denies. `Edit(./**)`
  covers all file-editing tools, but only under `cwd`.
- `kknow_run::Runner` is a trait with four methods: the kind name, the default
  program, other names of that program and the arguments around the script.
  Implementations: `shell`, `bash`, `fish`, `zsh`, `python`. `shell` is `sh`,
  not the shell of the user
  who
  started kknow. The design is the same as for `SyncProvider`: the manifest
  selects the kind at runtime, not the build.

  The other names are for Windows alone: `python` after `python3`, because the
  installer from python.org lays down `python.exe` only. On unix `python` can
  still be Python 2, so there the name stays strict. A name written in the
  manifest has no alternatives — it is used exactly.
- **`locate` prefers a program file that has bytes in it.** A Microsoft Store
  "app execution alias" is an empty file that Windows resolves when a process
  starts; when the app behind it is absent, the start prints `Python ` and
  fails with 9009. The program looked found and was not. A real file further
  along `PATH` wins, and an alias stays the last resort — one that works is
  still better than no program.
- **The path comes as an environment variable. kknow does not put it into the
  script text.** There are seven variables:
  - `KKNOW_PATH` — the absolute path of the target;
  - `KKNOW_TARGET` — the kind;
  - `KKNOW_RELATIVE` — the path from the root;
  - `KKNOW_NOTE` — the note identifier, only for notes;
  - `KKNOW_VAULT`;
  - `KKNOW_VAULT_ID`;
  - `KKNOW_VAULT_NAME`.
- `KKNOW_VAULT` is on purpose the same variable that `--vault` reads in the
  terminal. Thus `kknow list` in a script uses the folder for which you ran the
  command.
- **Parameters for each file come from the metadata of the note.** Scalar
  values go into the environment as `KKNOW_FM_<KEY>`. The line
  `confluence: 123456789` gives `$KKNOW_FM_CONFLUENCE`. Thus the command
  `wiki-publish replace $KKNOW_FM_CONFLUENCE "$KKNOW_PATH"` gets the page
  number as a separate argument. kknow changes the key into a valid variable
  name (`confluence-id` → `KKNOW_FM_CONFLUENCE_ID`). It skips a key that it
  cannot change into a valid name.
- **There are two metadata sources: frontmatter and a comment**
  `<!-- confluence: 987654321 -->`. The comment is necessary where people
  outside kknow can see the frontmatter. GitHub shows frontmatter as a block in
  the `readme.md` of a repository. A publish would copy it onto the page.
  `parse` collects both sources and gives them as `ParsedNote::fields`. The
  consumer does not need to know the source of each field.
- **The editor shows `<!-- confluence: … -->` as a chip** with an icon and
  the page number (`ui/src/confluence.ts`). A click on the chip opens a form
  where you change the number or remove the comment. The editor context menu
  has the same form: "Связать с Confluence" adds the comment on the first line
  of the note, after the frontmatter if there is one. The form also takes a
  page link and keeps only the number (`/pages/123/` or `pageId=123`). The
  chip shows only for a one-line comment with this one key, and only in the
  main editor: a table cell is not a file.
- If two values have the same key, one rule applies to both sources: **the
  first value wins**. kknow parses the frontmatter before the body, so the
  frontmatter wins over a comment. Of two comments with the same key, the
  higher one wins.
- `requires: ["confluence"]` makes this a condition: the item appears only on
  notes where the field has a value. Thus the link "command ↔ specific file" is
  in the file itself, not in the shared manifest. You do not need a separate
  "note → page number" registry.
- `take_field` in `kknow-index` does the parsing. It reads flat `key: value`
  lines and removes quotes. It skips nested mappings and lists line by line. It
  is not a YAML library: notes have only flat fields.
- kknow takes comments from raw HTML events and does not scan the text. In a
  code block the parser gives text, not HTML. Thus `<!-- … -->` in an example
  does not become metadata. kknow parses the comments after the walk, from a
  buffer that it collects in order. The parser gives a multi-line comment as
  several events, one for each line. `<!--` and `-->` are in different events.
- **A window that you open from Finder gets `PATH` from launchd, not from the
  shell.** Measurements on this computer:
  - `launchctl getenv PATH` is empty. Thus the system
    `/usr/bin:/bin:/usr/sbin:/sbin` applies, without `/opt/homebrew/bin` and
    `~/.local/bin`.
  - `sh -lc` gets homebrew, but not `~/.local/bin`. `config.fish` sets that
    one.
  - `fish -c` with the same short `PATH` gives the full user environment. fish
    reads its config and universal variables at each start, not only at login.

  This is the reason for `kind: "fish"` in the template and for the `login`
  flag for `sh`, `bash` and `zsh`.
- **kknow searches for the interpreter not only on `PATH`.** Without this,
  `kind: "fish"` would be a trap. `/opt/homebrew/bin/fish` is not on the system
  `PATH`. The advice "use fish" would work in `pnpm dev`, where `PATH` comes
  from
  the terminal. It would fail in the installed app.
  - `locate` checks `PATH`, then `/opt/homebrew/bin`, `/usr/local/bin`,
    `/opt/local/bin`, `/usr/bin`, `/bin`.
  - kknow expands `~/` in `program`. A shell would expand it, but kknow runs the
    program without a shell.
  - If kknow does not find the program, it gives its own error with the program
    and the reason. It does not give a bare "No such file or directory".
- kknow builds the process environment in three layers. First the shared `env`
  of the file, then `KKNOW_*`, then the `env` of the command. The shared block
  sets
  `PATH` and tokens one time for all commands. It cannot overwrite the computed
  `KKNOW_*`. The `env` of a command is an intentional change to one command, and
  it can change anything.
- `kknow_app::commands` finds the target by name. `Workspace` finds a note, in
  the same way as `kknow show`. For a folder, kknow checks for `..`, an absolute
  path, and an exit from the root through the canonicalized path. The frontend
  and the terminal give only the name. The core computes the path.
- `match` patterns know `*`, `?` and `**` (`glob.rs`, our own matcher of about
  fifty lines). kknow compares them with the **file** path, not with the note
  identifier. If not, `**/*.md` would match nothing.
- Separate threads read the output. They keep the first 64 KB of each stream.
  A read after the process ends does not work: the process pipe is small. A
  command that prints more than the pipe holds would wait forever.
- **The output comes line by line while the command runs.** `run_watched`
  takes a `Watch`: a callback for each line with its stream, and a stop flag.
  The reader threads cut the lines from the kept bytes, not with a separate
  line reader. Thus a long line without an end cannot use up the memory, and
  the lines add up to exactly the text of the `Outcome`. The CLI does not use
  this: the terminal already shows the streams.
- On timeout and on stop kknow kills the **whole group**, not only the process.
  `sh` almost always runs the real work as a separate process. On unix this is
  a process group, and `kknow-run` has `libc` and one `unsafe` for `killpg`.
  Windows has no groups, so the run gets a **job object** (`windows-sys`), and
  a process started inside a job belongs to it too. A stopped command has
  `end: "stopped"` in its outcome, not `"timedOut"`.
- An incorrect entry in the file becomes an error message. It does not silently
  disappear. Examples: a typo in `kind`, an empty script, a repeated `id`. The
  list of errors goes to the status bar and to `kknow commands`.
- In the window:
  - "⋯" and a right-click on a tree row give the commands for a note and a
    folder.
  - For a vault, the "Commands…" item gives them.
  - The palette (⌘K) also has the commands of the open note.
  - The menu of a standalone file also has its commands.
  - The same menu has file operations above the commands. They are: rename,
    move, duplicate, copy the path and the `[[link]]`, open in the default app,
    reveal in Finder. Delete is the last item.
  - Rename is a field in the tree, as for a vault.
  - Move shows a second list of folders, not a submenu. Our menu cannot show
    submenus.
  - The section order is the same as in file managers: create, rename,
    clipboard and system, custom commands, delete.
  - The custom commands section has the title "Commands", without the name of
    the note or folder. The menu opens from that row or from the header, so
    the name only made the line long.
  - Each frequent item has a key of its own, as in macOS context menus:
    R rename, M move, D duplicate, C copy path, L copy link, O open, S reveal
    in Finder, E edit commands, ⌫ delete. The first nine custom commands get
    digits. The menu matches `event.code`, not `event.key`, so the keys work
    with the Russian layout on too.
  - The result goes to the status bar. The output goes to a small popup next to
    it. The popup has a summary with the exit code and the time, and the
    output as text. Stderr lines have the error color.
  - The lines go through a Tauri `Channel` of the `run_command` call, not
    through an app event as the sync progress does. A channel belongs to one
    run: two runs at the same time cannot mix their lines, and the lines come
    in order. The window names each run with an ID; `stop_command` with that
    ID sets the stop flag (`AppState::runs`).
  - The popup opens by itself when the command still runs after one second.
    Then the person waits and wants to see what happens; a fast command does
    not flash a popup. The popup counts the seconds, keeps the scroll at the
    end while the person does not scroll up, and has a "stop" button. A
    failure opens the popup; a stop does not change it.
  - The popup follows the newest run. The lines and the result of an older run
    that still goes do not mix into it; its result goes only to the status
    line.

  In the terminal: `kknow commands` and `kknow run`.
- You edit commands with a form in the settings. "Configure commands…" opens
  the "Commands" section. You do not edit them in a text editor, as you do
  with themes. The reason: the form knows things about a command that a text
  editor does not know. It knows the available run kinds, the possible targets
  and the environment that the command gets. It also shows the errors from the
  core immediately, not after the first failed run.
- The form edits the **manifest** (`kknow_run::Manifest`), not the set
  (`CommandSet`). The set drops incorrect entries. An edit through it would
  remove from the file all entries with core errors. A typo in the run kind is
  the most frequent error. You must fix it where you can see it. Thus an
  unknown kind shows as the first item of the list, not as an empty field.
- The form refuses to edit the file in one case only: a missing bracket in the
  JSON. kknow could not read the file, and a save would erase its content. In
  this case the form shows the error and a Finder button. The file is still
  there after the form appeared. You can read it, copy it with the
  settings to a different computer, or fix it by hand.
- The form writes the file after each edit, fully, without a "save" button,
  like the other settings. It saves an unfinished command (an empty script,
  cleared `targets`) like any other command. Such a command is a reason for an
  error message, not a reason to stop the window from closing.

## Auto-update

- The model is Zed, not Sublime. The app checks and downloads a new version
  without a dialog. The status bar then shows **Restart to update**. The user
  selects the time of the restart, so an update never stops typing. Sublime
  asks in a dialog each time, and the window has a rule: no modals for state.
- The work is `tauri-plugin-updater`, in `src-tauri/src/updater.rs`. All of
  it runs in Rust, as sync does. The windows use three commands
  (`update_status`, `check_update`, `restart_to_update`) and the
  `update-status` event. Thus the mock replaces three commands, and the
  windows need no plugin permissions.
- The setting `autoUpdate` is in the core settings. The core does not know how
  to update: that needs Tauri. The setting controls only the background
  checks. **Check now** and the menu item work also when it is off.
- **A developer build is version 0.0.0.** `Cargo.toml` keeps `0.0.0`, and only
  the release workflow writes the tag version. A check by `debug_assertions`
  alone is not enough. `pnpm install:app` makes a release build, and it would
  see each published version as an update.
- **A copy of a package manager does not update itself.** Scoop leaves
  `scoop-manifest.json` beside the binary, and `initial_status` looks for that
  file next to `current_exe`. The path is no test: the `SCOOP` variable moves
  the root. Such a copy starts in the `Managed` state and never checks. The
  updater would run the MSI, and it installs into `Program Files` beside the
  Scoop copy: two kknow entries in the Start menu, and the copy that Scoop
  knows stays on the old version. The settings row says which manager owns the
  copy.
- The scheduler is a thread that looks at the wall clock each 10 minutes. A
  sleep of 6 hours would not work: the monotonic clock stops while the laptop
  sleeps. A laptop that sleeps each night would almost never check.
- The status bar shows only a downloaded version. A failed check goes only to
  the settings. A laptop without network would otherwise show an error each 6
  hours.
- The restart comes from the main window. It saves the open note first, then
  the core runs the last sync, as on close. The settings window has no restart
  button, because it cannot save the note of the main window.
- If the user quits without the button, `RunEvent::Exit` installs the
  downloaded version. Windows is the exception: there the update is an
  installer with its own window. A window after "Quit" is a surprise.
- The release is a draft until all platforms are built. The apps read
  `latest.json` from the latest published release. A published release without
  that file gives the apps a 404.
- The update archives are on only in CI, through `tauri.release.conf.json`. A
  local `pnpm build:app` has no private key, and with the archives on, the
  build fails.
- `requireSignedVersion` is off for now. It also checks that the signed
  version is the announced version, and it stops a downgrade attack. Turn it
  on when all releases that users can update from carry the signed version.
- The Homebrew cask has `auto_updates true`, so `brew upgrade` does not fight
  the app over the version. Add it only after a release with the updater is
  out. Before that, `brew upgrade` is the only way for an old app to get the
  updater.

## Window

### Layout

- The window has three strips. The header is for navigation in the content.
  The footer is for the state. The work area is between them (`#app`, the third
  grid row is `status`).
- The header is about the open item.
  - On the left, with the width of the sidebar: the sidebar button (⌘\\) and
    history (⌘⌥← / ⌘⌥→). Thus the note name is above the editor, not above the
    tree.
  - In the centre: the file name (without `.md`) and the location of the note
    (the vault label, vault / folder). The tooltip shows the full path. It is
    the file name, not the title: the title is the first line of the text
    anyway, and "Rename" in the same menu changes the file name.
  - On the right: 💬, the note toolbar, the mode and search (⌘K).
- The note name is a button. Its menu is the same as the menu of a tree row
  (`openCommandMenu`). For a standalone file, it is the menu of the file row.

  The header has no menu of its own on purpose. Two lists of actions for the
  same note would become different with the first new command. "Rename" from
  the header expands a collapsed sidebar, because the field appears in the tree
  row.
- The note toolbar (`#note-tools`, `renderNoteTools`) has bookmarks, run and
  backlinks. A toolbar button gets an action by one of these rules: the action
  is frequent, or it has a state that you must see, or both. Rare and
  dangerous actions (rename, move, delete) stay in the note menu only.
  - A button does not replace a menu item. The run list is `commandItems`, the
    same list as in the note menu, so the two cannot become different.
  - Bookmarks belong to lines, not to the note. Thus the button is not a
    toggle: its menu lists the bookmarks of the note. The filled ribbon shows
    that the note has bookmarks. The toggle in the menu works on the cursor
    line, as ⌘⇧B does.
  - ▶ repeats the last command (`kknow:command:last`), from any menu. Usually
    you run one command many times, for example a publish. If the open note
    does not have that command, ▶ opens the list.
  - The backlinks button shows the number of notes that link here. A click
    shows the note panel with the backlinks open. With zero links the button
    stays disabled and does not disappear: a toolbar that changes its width
    from note to note moves the buttons away from the cursor.
  - A standalone file has no bookmarks and no backlinks, so only ▶ is visible.
- The sidebar header has the tree toolbar: new note, new folder, collapse all
  vaults, add a vault. "New note" moved here from the header: the field for the
  name is in the sidebar. A click on it or ⌘N expands a collapsed sidebar.
- History keeps places, not notes: `{ vault, id }` or the path of a standalone
  file. "Back" can go to a different vault. While the window itself moves
  through history (`travelling`), it does not record opens. If a place does not
  open (someone deleted or renamed the note), the window marks it with
  strikethrough. The
  keys are ⌘⌥←/→, a frequent convention. In CodeMirror ⌘[ and ⌘] change the
  indentation.
- The top bar shows the note name once. The vault dot, the folders and the
  note menu button are one breadcrumb (`#note-path`): the note name is the
  last part and opens the note menu, so a second text with the name is not
  needed. `breadcrumbParts` makes the parts and has a unit test. Folder
  parts are text, not links. A standalone file shows only its last folder.
  The mode switch shows the label of the pressed mode only, to save width.
- The status bar shows the cursor line in Live preview and Side by side and
  words in Read mode, in the same segment: the cursor line is useful when you
  edit, and words are useful when you read. `Editor` reports the line only when
  it changes, so a typed letter does not redraw the bar.
- The sidebar, the top bar, the note panel and the status bar have the page
  background `--bg`, as in the Paper design: one surface, with borders between
  the parts. Selected tree rows use `--accent-soft`, a tint that shows on `--bg`
  in every theme. Only theme variables stay in use.
- Status bar (`ui/src/statusbar.ts`):
  - On the left are the vault items. First the vault name with a menu, then
    sync, then the message. Sync is a property of the vault, not of the
    window.
  - On the right are the note and window items. They are the command result,
    a chip about a problem in a different vault, words, zoom, the line numbers
    toggle and the gear. Zoom
    shows
    only when it is not 100%, and a click resets it. The gear has theme,
    language and "Settings…" in one menu.
  - The full path is not there now. It was the longest segment, and in a
    usual window the bar cut it until it was useless. "Reveal in Finder" and
    "Copy path" are in the note menu.
  - A click on sync starts a sync now.
  - The line numbers toggle changes the `lineNumbers` setting, not the editor.
    The settings window has the same switch. Both windows get the new value
    from the `settings-changed` event, so the two switches always agree.
  - A different vault with a problem gets a chip, for example
    "Archive 2024 · conflict: 2 files". The chip has a "Resolve" and "Sync"
    menu.
  - The MCP lamp (`ui/src/window/mcp.ts`) is a colored dot only, before the
    gear. The dot color says the state, and the word "MCP" repeated a name that
    the tooltip and `aria-label` already give.
    The setup of an agent must be easy to find, not only in the README.
    - The lamp shows the HTTP server of the app (`mcp_status`): green when
      it listens, gray when it is off, red when it could not start.
    - A click opens a float in the corner of the command output, and the
      two floats close each other. The float has the switch and the port
      (`set_mcp`), the choice of vaults, a `claude mcp add --transport http`
      command and a JSON block for `.mcp.json` and Cursor, each with a copy
      button.
    - The vault goes into the address by its ID, not by its name: a name can
      change. The chosen labels go as repeated `label=`.
- The window has one menu module (`ui/src/menu.ts`). It serves the vault
  switcher, the gear menu, the note menu, the tree-row menus and the editor
  context menu. Arrows, Home/End, Esc and Tab work in it. Esc and Tab close
  it, and the focus returns to the button. A click outside and a scroll also
  close it. When you open a second menu, the first one closes.
  - The editor context menu (`ui/src/editor-menu.ts`) opens with a right click
    in the text, at the pointer (`openMenuAt`). It has no button, so the focus
    goes back to the text. It has the comment, the bookmark, and cut, copy and
    paste. Each item shows its shortcut, as in the sidebar menus.
  - A right click outside the selection moves the cursor there first, as in
    other editors. The menu is about the place under the pointer.
  - Clipboard items use `navigator.clipboard`, not `execCommand`. The menu
    takes the focus from the text, and `execCommand` needs the focus there.
  - The note editor of a table cell has the same menu, without the bookmark.
    The cell stays open while the menu has the focus. A closed cell is a
    widget: its selection belongs to the browser, so it gets the browser
    menu.
- There are three note modes (`data-mode` on `#app`):
  - "Live preview" — markup renders in the text, no preview pane.
  - "Side by side" — plain Markdown and the preview.
  - "Read" — only the preview at full width, as a column in the centre.

  This is not a pane toggle. The window never shows the same content two times
  side by side. The full source is always available in some mode.

  ⌘E goes
  to the next mode. In "Edit", the window does not compute the preview again.
  That would need a call to the core on each edit. A sync result shows the
  preview again, but the window does not keep this for the note.
- "Read" shows the same `#preview` as "Side by side", not its own container.
  Thus note zoom works there with no extra work: `applyScale` sets it on the
  preview as a percentage. `.preview-pane` holds the base size of "Read", and
  the window multiplies it by the zoom percentage.
- The preview measures its gaps from the body text. `--block-gap` is a
  registered length on `.preview` (`0.55em`), so it is in pixels there. Zoom
  moves it, and a heading inherits the same value, not a multiple of its own
  font. Blocks have only a bottom margin. Thus a block line mark, which has no
  height, stays at the top of its block with its number and ribbon.
- The window keeps the mode for each note (`ui/src/note-mode.ts`, like zoom:
  `localStorage`, key `positionKey`, it moves on rename). The window always
  writes a manual selection, also when it is equal to the default. Thus it does
  not change when the default changes. The window does not write a mode that it
  got on open.

  The default is `viewMode` in the core settings. An old file
  before modes knew only `previewVisible`. On read, a disabled preview becomes
  "Edit".
- The note panel (`ui/src/window/aside.ts`, `#note-aside`) is the last grid
  column, `--aside`, in all three modes. It has the outline, the backlinks
  and the unlinked mentions, each in a `<details>`.
  - It is a window state, as the sidebar is: ⌘⌥P (`aside.toggle`) or the
    header button sets `data-aside`, and `localStorage` keeps it. A hidden
    panel sets `--aside` to zero. Without an open note the panel hides too.
    The key is not ⌘⌥\\: CodeMirror uses it for "indent the selection".
  - The outline is `headingsOf` from the editor, so it follows unsaved edits
    (`Editor.onText`). The current section is the last heading at or above
    the top line: the editor top line, or the top line mark of the preview
    in "Read". At the end of a scrolled note the last visible heading wins
    (`currentHeading`). A click puts the heading at the top of the view.
  - Backlinks with their lines and the mentions come from the core, which
    reads the source notes for them. Thus the panel asks only for a new note,
    after `vault-changed` (`refreshAsideLinks`) or after "Link"; not on each
    save. A closed section asks nothing; mentions load when their section
    opens. A source note shows three lines, then "more".
  - "Link" calls `link_mention`. The answer is the new backlink list, and
    `setBacklinks` in `note.ts` puts it into the store: the toolbar count
    and the panel follow the store event.
- The sidebar collapses (⌘\\, `data-sidebar`). The column stays in the grid,
  but `--sidebar` becomes zero. The header uses the same variable for its
  alignment. The window keeps this selection in `localStorage`.
- Command output has its own popup next to the status bar (`#run-float`). It
  is not a panel in the right wing. A command also runs when the preview is
  closed. It is wrong to replace the open note with a `git status` report.

  A
  successful command shows as a line in the status bar and as a separate
  segment with its name. A click on the segment opens the output. Esc and the
  cross close it. A failure opens the popup automatically.
- `reveal_note` in `src-tauri`: the core computes the path from the note
  identifier, and the frontend never has it. Without an `id`, the command
  reveals the folder itself.

### Sidebar — workspace

- The tree roots are vaults, not the folders of one vault. You can see all
  vaults at the same time, like workspace folders in VS Code. The window reads
  the tree of a vault when you expand it (`toggleVault` → `list_notes`). During
  parsing and indexing, the branch shows the row "reading the folder…".
- Inside is a folder tree. `buildTree` in `ui/src/tree-model.ts` builds it from note
  paths. The core needs no separate command, because `NoteId` is the path.
  The indentation of the nested `<ul>` shows the nesting, so the code never
  computes the depth. A note keeps the arrow slot empty. If not, its name would
  be to the left of the name of its folder.
- The window cuts a long name with an ellipsis and does not wrap it. In a tree,
  people read the row order and the indentation. The hover tooltip shows the
  full name. For a note, it has the full path.
- The order uses `Intl.Collator` for the window language: folders before notes,
  in alphabetical order in each group.
- The window keeps the collapsed folders for each vault (`kknow:folders:<id>`)
  and the expanded vaults in `kknow:vaults:open`. By default all folders in the
  tree are open.
- You can open a note from a link, a search or a creation, not from the tree.
  Then `reveal` shows it: the folders above it expand.
- A vault row has two buttons: the row button and "⋯". Its menu (also on a
  right-click) has: make active, rename, reveal in Finder, settings, label
  colour, remove from the list.
  - Rename is a field in the tree. ↵ saves, Esc cancels, and a mouse move away
    saves.
  - The field is not inside the row button, because a field inside a button
    does not get clicks. The window hides the button during the edit.
  - One field (`renameInTree`) serves three kinds of rows. For a folder and a
    note it holds the file name, not the title. The title is in the text.
- For the core, rename and move of a note are one operation: `Vault::rename`
  to a new identifier. The identifier is the path. For a folder, the operation
  is `rename_folder`. It returns "old — new" pairs, and `Workspace` moves them
  in
  the search and the graph.

  Links follow the moved notes: see "Core: parsing, graph, files". The
  `rename_note` and `rename_folder` commands return the number of notes with
  changed links. The status bar shows it after "renamed": "renamed ·
  updated links in 3 notes". A duplicate goes next to the original:
  `Name copy`, `Name copy 2`, the first free name.
- Each vault tree ends with the trash node, "Trash" (`trashItem`).
  - `loadNotes` reads the trash entries (`list_trash`) with the notes and the
    folders. Thus each reload of a tree updates the trash: after a delete,
    a restore and an edit in a different vault. A broken trash folder gives
    an empty list and does not hide the notes.
  - The node is the last one also in an empty vault: a deleted note must stay
    one click away. It starts collapsed, because deleted notes are rarely
    needed. The window keeps the expanded ones in `kknow:trash:open`. The
    number on the right is the entry count.
  - The entries are the newest first: the latest delete is the one to undo.
    An entry row shows the deleted path and the age in days. The tooltip adds
    the note count and the delete time.
  - The menu of an entry ("⋯" or a right click) has "Restore" and
    "Delete for good". The menu of the node has "Empty the trash".
  - A click on a deleted note opens it read-only (`viewTrashNote`). A deleted
    folder expands to its notes (`TrashEntry::notes`), and a click on one of
    them does the same.
    - The core reads the file in the entry (`Trash::read`) and renders it as
      a note at its old path (`trash_note`), so links resolve. `Trash::read`
      takes only a note path inside the entry: no `..`, no root.
    - The view covers the editor and the preview, but it is not the open
      note. The open note stays under it: no save, no history step, no
      vault switch. Thus an edit is impossible, and Close or Esc gives back
      the note as it was. Opening any note closes the view.
    - The view paints code and diagrams. It does not load images: they load
      through the open note (`setImageOwner`), and this note is not open.
    - "Restore" in the view header puts back the whole entry. For a note
      of a deleted folder, the button names the folder.
  - A restore goes through `Workspace::restore`, so the index and the graph
    follow. A single note then opens; a folder only returns to the tree. A
    taken file stops the restore, and the status shows the core error.
  - The two removals (`delete_trash_entry`, `empty_trash`) ask for a
    `confirm`: unlike a delete, they cannot be undone.
  - A trash belongs to a vault, so all trash commands take the vault ID.
- You can see edits in a different vault. `onExternalChange` reads again the
  tree of the vault that sent the event.
- There are three ways to add a vault, and all of them meet in `adoptVaults`:
  - the folder button in the sidebar header;
  - "Add a vault…" in the status bar menu;
  - a folder that you drag into the window.

  You can drop several folders at the same time. An incorrect one (a file, a
  duplicate, a nested folder) does not cancel the others.

### Search palette

- The search across the vault is a separate window (`ui/src/palette.ts`), not a
  field in the sidebar. The tree stays in its place. The search comes on top
  and closes on Esc with no changes.
- The window is a native `<dialog>` with `showModal`. It gives Esc, the
  backdrop, the focus trap, and the return of the focus to its earlier place.
  The palette is in `document.body`, not in `#app`. While it is open, it
  blurs the window behind it (`body[data-palette="open"] #app`). A blur on a
  parent would also blur the palette.
- Two keys open the palette: ⌘K (search) and ⌘⇧P (commands). Plain ⌘P stays
  for printing.
- The palette has one window and three modes: search, commands and outline.
  The mode comes from the input: a leading `>` means commands, as in VS Code.
  So ⌘⇧P only opens the window with `>`, and the user can switch by typing or
  deleting the character. The rows of the commands reuse the rows of the
  notes, so the arrows and the mouse work the same way.
- The list of commands is built again on each open and each input change
  (`contextCommands()` in `ui/src/window/palette.ts`): a command that does not
  apply (a note command with no note, the current mode, Git outside a git
  vault, the selection commands with no selection) is not listed. The filter
  and the order are pure functions in `ui/src/command-filter.ts`. The last 5
  commands that were run are in `localStorage` (`kknow:recent-commands`) on
  this computer only; a recent command that does not apply now is not shown.
- The palette has no state of its own. Notes, actions and the open history are
  in the zones of the window. `ui/src/window/palette.ts` gives them to the
  palette through `PaletteHost`.
- Chips in the header limit the query to an index field: `title:(…)`,
  `tag:(…)`. The chip resets on close. If not, the next search would silently
  use a field that you selected some time ago.
- Search responses have numbers (`issued`). A short query is faster than a
  long one and can return first. Thus the palette shows only the response to
  the most recent query.
- The mouse and the keyboard share the row highlight. `onmousemove` moves the
  same index as the arrows. If not, ↵ would open a different row from the one
  that you look at.
- An empty query shows recently opened notes (`kknow:recent`). The start of the
  vault fills the rest of the list. "Recent" here means "opened in the window",
  because the core does not give modification times.
- If the search finds nothing, the palette offers to create a note with that
  name. It does this only for plain text: `title:(` would give a file name with
  a colon and a bracket.
- While a vault that you did not visit yet opens lazily, the palette tells what
  it does. The message appears after 250 ms. Thus a fast response does not show
  it.
- The number in the footer depends on the content. For recent notes it is
  about the vault ("8 of 9"). For hits, it is about the hits.
- "Go to heading" (⌘⇧O, `note.outline`) is a palette mode, not a sidebar
  panel. `openOutline` hides the chips and the actions. The list is the
  headings of the open note, with an indent for each level.
  - `ui/src/outline.ts` takes ATX and setext headings from the editor syntax
    tree. The tree knows code blocks, so a `#` line in a block is no heading.
    The closing `---` of frontmatter is not a setext heading.
  - The palette filters the headings itself, as it filters bookmarks.
  - ↵ puts the editor cursor on the heading. An open preview scrolls to the
    heading too (`scrollToLine` finds the nearest line marker). "Read" keeps
    its mode.
  - A standalone file gets the outline too: it uses the same editor.

### Settings window

- Settings are a separate window (⌘,), not a panel: `ui/settings.html` +
  `ui/src/settings/`. The Vite build has several pages. The `open_settings`
  command opens it, and the section comes as an anchor in the URL. The command
  does not open a second window: it brings the open window to the front.
- `open_settings` is `#[tauri::command(async)]`. A sync command runs on the
  main thread. On Windows, WebView2 needs that thread to build the window. The
  new window then stays blank and does not respond.
- On macOS the app menu (kknow → Settings…) opens the same window
  (`src-tauri/src/menu.rs`). The menu is the system default with one more
  item, so Edit (copy, paste) and Quit stay as they were. The menu takes ⌘,
  before the webview, so the key also works in the settings window. The item
  text follows the UI language: `set_settings` changes it. The title of the
  settings window follows it too (`src-tauri/src/i18n.rs`).
- Sections:
  - General — language, whether to open the last note.
  - Appearance — theme, errors in the themes of the active vault, and what
    the note tree shows. `noteLabel` in `settings.json` is `title` (the
    first-level heading, else the file name) or `file` (the file name without
    `.md`). The tree sorts by file name in both cases. The palette and the
    links keep the title, and the header always shows the file name.
    `sidebarDensity` is `compact`, `normal` or `comfortable`. The window sets
    it as `data-density` on the root, and the style sheet takes the vertical
    padding of the tree rows from `--tree-row-y`, `--tree-action-y` and
    `--tree-rename-y`. It is a global user preference, not a theme variable
    and not a vault setting: themes carry only colors and fonts, and the
    density depends on the person and the screen, not on the vault or the
    look. An unknown value is `normal`. The rename box has the row height in
    each density: its padding is the row padding minus the 1 px border, and
    both use the same fixed `line-height`.
  - Vaults.
  - Commands.
  - Keys — reference.
  - Editor — default note mode, line numbers.
- The "Vaults" section has a list on the left with the label, the sync state
  and a dot. On the right are:
  - the name (you can edit it in place);
  - the path and "Reveal";
  - label colour;
  - provider, S3 fields or folder;
  - auto-sync;
  - conflict policy;
  - "Sync" with the time of the last sync;
  - statistics (notes, folders, size, hotkey).
- The "Commands" section has the same structure. The list on the left has a dot
  on the commands with core errors. On the right are:
  - label, identifier, kind and program;
  - the script, with a collapsed reference "What the script gets in its
    environment";
  - scope, run conditions and variables (the variables of the command and the
    shared variables of the file).

  The window computes the reference from the command itself. `$KKNOW_NOTE`
  appears only where the command is for notes. "Required note fields" become
  the related `$KKNOW_FM_…`.
- App-level settings are in `kknow-app::settings` and `settings.json`. The
  commands are `get_settings`/`set_settings`, and the event is
  `settings-changed`. A copy of the language stays in `localStorage`, because
  `i18n` reads it synchronously on load.
- Both windows get the permissions (`capabilities/default.json`). Tauri gives
  permissions by window label. Without this, the settings window would not get
  even the folder picker.

### Styling and labels

- The icons are our own (`ui/src/icons.ts`): about fifteen paths on a 24×24
  grid, `currentColor` and `fill: none`. The module exports two functions:
  - `iconMarkup` — for a template that the code builds as a string;
  - `icon` — for DOM (Document Object Model) that the code builds by hand. For
    example: the table toolbar, the diagram button.
- Header buttons have an icon and a label. Some places have no space for a
  label: the table toolbar, the "+" for a new note, the crosses. There only the
  icon stays, and `aria-label` replaces the label.
- A button has four states, and you can see all of them:
  - hover — background and border;
  - pressed — accent background;
  - keyboard focus — a ring (`:focus-visible` with one rule for all the window);
  - on (`aria-pressed`) — full accent.

  The sync button has two more states. An unconfigured vault has a dimmed icon.
  A sync in progress blinks (`data-busy`). Under `prefers-reduced-motion` the
  window removes the blink and the toggle animation in the settings.
- A strip at the edge marks the open note in the list, not only a background.
- Status bar segments have `aria-label`, because their label is a value, not a
  purpose. The message has `role="status"`, and the chip has `aria-haspopup`.
- All labels are in `locales/<locale>.json` at the repository root: one flat
  file per language, in the i18next JSON v4 format. The code uses only keys.
  The window (`ui/src/i18n.ts`) and the Rust side (`src-tauri/src/i18n.rs`:
  the macOS menu, the settings window title) read the same files. We do not use the i18next library: the format is
  enough for translation tools (Weblate, Crowdin, Lokalise, i18n Ally), and
  our `t()` is 20 lines.

  The keys are flat and contain dots. Nesting is not possible:
  `statusbar.vault.empty` and `statusbar.vault.empty.title` are both texts.
  Thus a tool must use the flat key style (in i18n Ally,
  `"i18n-ally.keystyle": "flat"`).

  Substitution is `{{name}}`, as in i18next. Plurals are keys with a suffix
  from `Intl.PluralRules`: `statusbar.words_one`, `_few`, `_other`. The code
  asks for `statusbar.words` with `count`. A missing form falls back to
  `_other`, and a missing key falls back to the Russian file.

  The Russian file is the reference. The `Key` type comes from it, so a typo
  in a key is a build error. `ui/tests/i18n.test.ts` compares the other files
  with it: the same keys, the same placeholders, and only the plural forms
  that the language has. The labels of the CodeMirror search panel come from
  the same files.
- There are two locales: `ru` and `en`. You select the language in the status
  bar and in the settings. Each file has its own name in its own language
  (`locale.name`), so "Русский" stays "Русский" in the English list.
- To add a language, add `locales/<code>.json` and one line in `LOCALES` in
  `src-tauri/src/i18n.rs`. The window finds the file itself
  (`import.meta.glob`). A Rust test fails if a file is not in `LOCALES`.
- The core does not send ready text to the window. An error is a code with
  values (`src-tauri/src/errors.rs`). A problem of a hand-edited file (themes,
  `keybindings.json`, `commands.json`) and an event of a thread are enums with
  `#[serde(tag = "code")]`: `ThemeProblem`, `ThemeWarning`, `KeyProblem`,
  `CommandProblem`, `ThreadEvent`. `ui/src/core-text.ts` translates them as
  `problem.<file>.<code>` and `thread.event.<code>`. The key comes from the
  type of the code, so a code without a translation is a TypeScript error. The
  CLI prints the `Display` text of the same enums.

  A thread message keeps its `text` for the agent and gets an `event` when
  kknow wrote it. The window shows the event, so the old text in another
  language does not matter. An agent without a name is `agent` (old threads
  have `агент`; the window shows both as `thread.agent`).

  Built-in themes and the default commands have English names in the core.
  The window shows `theme.builtIn.<id>` for a built-in theme and
  `command.shipped.<id>` for a default command while its name is still the
  English one of `locales/en.json`: a name that the person changed is theirs.
  Rust tests check that these English names match the core.

### Window code

The code of the main window is in `ui/src/window/`, one module for each zone.
`ui/src/main.ts` is only the entry point: `boot` starts the zones and
subscribes to the events of the core. The plan of this layout and its reasons
are in [docs/refactor-ui-2026.md](docs/refactor-ui-2026.md).

The modules make layers. A module imports only from lower layers:

| Layer | Module | What it owns |
|---|---|---|
| 0 | `state.ts` | the store: the open note, the active vault, the vault list, the separate files, the mode, the app settings |
| 0 | `dom.ts` | the markup of the window and `el` |
| 1 | `status.ts` | the status bar, messages, errors, the update button |
| 1 | `editor.ts` | the CodeMirror instance of the open note |
| 1 | `rows.ts` | the row parts that the tree, the trash and the file list share; the mark of the open note |
| 2 | `util.ts` | small shared actions: open the settings, copy text, read a list |
| 2 | `locks.ts` | the lock session of each vault: a password, open or closed |
| 2 | `notes-float.ts` | the agent notes float and the two selection popups |
| 3 | `note.ts` | open, show, save and close a note; the preview, the heading, positions, the font size, the backlink count, the mode, back and forward |
| 4 | `commands.ts` | command items, runs, the run output, the commands of the open note |
| 4 | `marks.ts` | bookmarks, tasks, headings, recent notes |
| 4 | `aside.ts` | the note panel: the outline, backlinks with lines, unlinked mentions |
| 4 | `sync.ts` | the sync panel, the status bar segment, the chip, the sync statuses |
| 4 | `trash.ts` | the trash nodes and the read-only trash view |
| 5 | `tree.ts` | the sidebar tree, collapsed and expanded branches, `reveal` |
| 5 | `mcp.ts` | the MCP lamp in the status bar and its setup float |
| 6 | `appearance.ts` | app settings, themes, the language, line numbers |
| 6 | `lock-view.ts` | the lock panel, the lock in the header, Lock, Remove lock and Lock all |
| 7 | `edits.ts` | create, rename, move, duplicate and delete; the row menu; the new note form |
| 8 | `vaults.ts` | the vault menu, a vault switch, rename, colour, forget, ⌘1…⌘9, edits from outside |
| 9 | `files.ts` | separate files, drag and drop, attachments |
| 10 | `palette.ts` | the sources and actions of the palette, the links of the preview |
| 11 | `toolbar.ts` | the note toolbar menus |
| 11 | `keys.ts` | the window actions, the keydown handler, the keymap |
| 12 | `main.ts` | `boot` and the subscriptions to the core events |

Pure modules outside `window/` hold the logic that has no DOM:
`tree-model.ts` (the tree as data), `sync-text.ts` (the sync texts),
`session.ts` (the autosave timer), `navigation.ts` (back and forward),
`mcp-setup.ts` (the MCP setup snippets). They
get the language as a parameter, so `node --test` loads them without Vite.

Rules:

- **The store has no logic.** `window/state.ts` keeps the values that many
  zones read. A setter writes the value and then sends the event with the same
  name (`state.on("note", …)`). There is no reactivity library: the events are
  plain callbacks.
- **Each store value has one owner.** Only the owner calls the setter:
  - `note.ts`: `setNote`, `setMode`;
  - `vaults.ts`: `setVault`, `setVaults`;
  - `files.ts`: `setFiles`;
  - `appearance.ts`: `setSettings`.

  `ui/tests/source-guards.test.ts` checks this. A module-level `export let`
  (`editor`, `status`, `palette`) gets its value only in the `init` of its
  module. An importer cannot change it: an import is a read-only binding.
- **State of one zone stays in that zone.** It is not in the store. Examples:
  the trash view in `trash.ts`, the note commands in `commands.ts`, the themes
  in `appearance.ts`, the sync statuses in `sync.ts`.
- **A lower layer does not import a higher one.** It learns about a change
  from a store event: the tree and the commands subscribe to `note`. If it
  must start an action of a higher zone (the tree switches the vault), `boot`
  gives it the action as a hook in `init`. The guard test fails on an import
  cycle.
- **A module does not touch the DOM on import.** It exports `init…()`, and
  `boot` calls the `init` functions in a fixed order: the order of the old
  top-level code. A module with no DOM work (`marks.ts`) has no `init`.
- **Read the store after an `await`.** Another note or vault can open during
  the call. Code that must finish with the same note keeps a copy before the
  `await` and compares it after (`saveNow`).
- **`main.ts` has no module-level `let`.** A value that changes belongs to its
  zone or to the store. The guard test also limits each file in `ui/src` to
  800 lines. The allow list names the files that were longer before the
  refactor, with a reason for each.

### Settings window code

The settings window is in `ui/src/settings/`, one module for each section. It
has only three shared values, so it has no store and no events. `main.ts`
writes them on start and on the core events. `vaults.ts` reads the vault list
and the statuses again, and `patch` writes the settings.

| Module | What it owns |
|---|---|
| `state.ts` | the shared values (`settings`, `vaults`, `statuses`), `view` (the window parts that sections need) and `patch` |
| `controls.ts` | the form controls: `row`, `select`, `toggle`, `field`, `chips`, `scaleControl`, `heading` |
| `general.ts` | the General section, updates, the `.md` association |
| `appearance.ts` | the Appearance section, themes |
| `keys.ts` | the Keys section, key recording |
| `editor.ts` | the Editor section |
| `commands.ts` | the command list and the command form |
| `vaults.ts` | vaults, vault details and statistics |
| `sync-form.ts` | the sync form of a vault: provider, S3, folder |
| `errors.ts` | `showError`: the one error line of the window |
| `main.ts` | the section list, the markup, `render`, the listeners, `boot` |

The sections import `state.ts` and `controls.ts`, never `main.ts`. `main.ts`
fills `view` before the first render, so a section can draw the window again
without an import of `main.ts`. `sync-form.ts` gets the redraw of the vault
page from `initSyncForm`, so it does not import `vaults.ts`.

Each failed action goes to `showError` of `errors.ts`. It shows the text of
`describeError` (the same coded texts as the main window) in one element with
`role="alert"` in `#settings`. A new error replaces the old text, and the close
button hides the line. Before, the errors went to `console.error`, and the user
saw nothing. A guard test forbids `console.error` in `ui/src/settings`.

## Editor

### Live preview

- `ui/src/live-preview.ts` draws the markup directly in CodeMirror:
  - a heading without hashes;
  - `**bold**` without asterisks;
  - `` `code` `` with a background;
  - `[[link]]` and `[text](url)` without brackets;
  - a ```` ```mermaid ```` block as a diagram;
  - other code blocks as the same `<pre>` as in the preview;
  - a table as a real `<table>`.
- Parsing in the editor uses GFM (GitHub Flavored Markdown,
  `markdown({ base: markdownLanguage })`), not CommonMark. The core renders
  tables, so the editor must show them too.
- The editor highlights code in blocks by the language from the fence. The
  parser gets the language descriptions from `@codemirror/language-data`, and
  it loads a grammar the first time it needs it. The editor, the block widget
  and the preview share the highlight style (`ui/src/highlight.ts`). In the
  preview, the window colours a `<pre><code class="language-…">` block with the
  same style. Token colours are the `code-*` theme variables, so a theme also
  colours code.
- A code block has a copy button (`ui/src/code-copy.ts`), in the editor
  widget and in the preview. It copies the code without the fences and
  without the last line break.
  - In the editor the button is next to the `<pre>`, in the widget wrapper:
    the block scrolls sideways, and the button must stay in its corner. The
    button keeps the focus and the cursor where they were, and its click does
    not open the block for editing.
  - In the preview the button is inside the `<pre>`, after the `<code>`. The
    block stays one element, so the line mark before it still points at the
    `<pre>` (`preview-lines.ts`). The `<code>` scrolls instead of the `<pre>`.
  - The clipboard write is in `ui/src/clipboard.ts`, and `copyText` of the
    window uses it too: first `navigator.clipboard`, then `execCommand` if the
    webview blocks it.
- There are two rules:
  - Inline markup — `**bold**`, `` `code` ``, `[link]()`, `[[wiki]]` — shows
    **for each element** (`touched`). The asterisks are visible only while the
    cursor or the selection touches the element itself, with its boundaries.
    The other elements in the paragraph stay rendered.
  - Headings and blocks show **by line** (`revealed`). The line must touch the
    cursor or a selection in one line. For a heading, the line is the element.
    A block does not need a separate toggle: put the cursor in it. The `</>`
    button on a diagram does exactly that.
- A selection across several lines does not reveal a block. Such a selection is
  not an edit. It is an action on a part of the text: copy, delete, replace.
  Before, it revealed the block, and ⌘A changed diagrams and code blocks into
  raw text. You saw hashes and pipes instead of the note. Inline markup under ⌘A
  shows, so you can see exactly what you copy. There is one exception: a
  selection fully inside a code block (`heldOpen`). A selection of several lines
  of code is an edit. Without the exception, the block collapsed into a widget
  during the drag and lost the selection.
- During the drag of such a selection, the editor disables the browser
  selection in the widgets (`editor.ts`, `blockSelection` →
  `[data-selection="block"]`). If not, a second highlight over the table cells
  goes on top of the CodeMirror band. You get boxes with gaps instead of one
  band. In one line the browser selection stays: you use it to read and copy a
  table.
- Esc clears the cell selection. A selection in the document also clears it
  (`cellsFollowSelection`). Before, ⌘A drew a band across all of the note, and
  the rectangle in the table stayed highlighted. That gave two highlights about
  different things at the same time. This rule does not apply to the cursor.
  Without a selection the rectangle stays, because you use it to read.
- A theme change sends `themeChanged` to the editor. The editor increments the
  diagram generation number. If not, CodeMirror would keep the old SVG, because
  the source did not change.
- From the outside, a code block is a widget with one scrollbar. Inside, it is
  usual lines with the block background. Thus a wide ASCII diagram stays
  correct when you read it, and long lines wrap when you edit them.
- One click opens a code block widget for editing. A drag in it stays with the
  browser: you select and copy text as everywhere else.
  - The click at the end of a drag does not open editing. If it did, it would
    remove the new selection (`click` also comes after a drag).
  - The editor finds a drag by the mouse movement from the press point
    (`draggedFrom`), not by the selection. The browser does not reset an old
    selection on a press in an island that you cannot edit. After the first
    selection, every click would look like the end of a drag.
  - The cursor goes to the place of the click (`caretRangeFromPoint`). The
    offset in the widget text is the same as the offset in the block body.
  - For a diagram, the `</>` button and a double-click open the source. One
    click does nothing on purpose. A diagram is a picture, and an accidental
    click must not change it into text.
- The editor catches ⌘C and ⌘X on the document when a selection is inside a
  widget. CodeMirror does not see such a selection: for it, the selection is
  empty. It would put the line under the cursor into the clipboard, and ⌘X
  would also delete that line. The handler stops the event before it gets to
  the editor. The browser itself copies the highlighted text.
- The `liveEnabled` message disables live preview. When the field is off,
  `build` returns an empty set of decorations. A `Compartment` did not work. A
  state field that you add through it at runtime does not give decorations. A
  new state for all of the editor is not possible, because the edit history
  would disappear.
- A widget (`ImageWidget`) draws an image `![caption](file)` and
  `![[file.png]]`. While the cursor touches the markup, you see the markup and
  the image below it. Thus you can see what you edit. A click opens the image in
  the full window. The `</>` button opens the source, as for a diagram. The
  parser reads `![[file.png]]` as an `Image` without a URL. Thus `addWikilinks`
  draws it, not the tree walk.
- You can paste an image from the clipboard or drop an image file on the
  editor (`ui/src/attachments.ts`). The core saves it into `attachments/` and
  returns the path. The editor inserts `![[attachments/<name>]]` at the cursor
  or at the drop point.
  - A pasted image gets the name `Pasted image 20261024153012.png`, as in
    Obsidian. A dropped file keeps its name. If the name is taken, the core
    adds a number: `shot 2.png`.
  - A paste that also has plain text stays text. A spreadsheet puts both the
    cells and a picture of them into the clipboard.
  - The editor blocks a file drop that gets to the page. CodeMirror would
    insert the file bytes as text. In the window, the shell catches file drops
    before the page.
  - Commands: `save_attachment` for pasted bytes, `attach_file` for a dropped
    path. The frontend gives only a file name or the dropped path. The core
    selects the folder (`kknow_core::image::save`).
- Lists (`ui/src/live-lists.ts`): a bullet becomes a dot, a ring or a square
  by its depth. A task `- [ ]` becomes a box without the bullet. A click on
  the box changes one character, so ⌘Z undoes it. The number of an ordered
  item stays as text: the user wrote it.
  - The markup shows while the cursor is inside it. The cursor at the start
    of the item text does not show it: after Enter the user types there, and
    the dash must not jump in and out under the cursor.
- `[[note|alias]]` shows only the alias, as the preview does.
- The Markdown grammar also sees `[x]` inside `[[x]]`, so a wikilink gets two
  nested `cm-live-link` marks. They look like one. Tests take the inner one.

- Embeds (`ui/src/live-embeds.ts`): `![[note]]` and `![[note#Heading]]` alone
  on a line become a block widget with the same HTML as the hover preview
  (`link_preview`). The window gives the source (`setEmbedSource`); the editor
  does not know the vault.
  - An embed inside a line of text stays a link: a block cannot stand in a
    line. The cursor on the line shows the source, as for other blocks.
  - The widget keeps a placeholder height until the answer comes, then asks
    CodeMirror to measure again. It scrolls after half a screen, so a long
    section does not push the text away.
  - The answers are cached by link text. A different note clears the cache;
    `vault-changed` clears it and dispatches `embedsChanged`, so the widgets
    load again (`Editor.redrawEmbeds`).
  - A note that embeds itself whole gets the loop message, as in the preview.
  - In `[[note]]` the Markdown parser sees a link `[note]` inside brackets.
    The cursor at the outer brackets or at the `!` touches that link too
    (`wikiTouched`); before, the line showed `![note]` with the cursor at its
    start.

### Links in the editor

- `[[` starts completion (`ui/src/link-complete.ts`, `@codemirror/autocomplete`):
  - `[[` lists the notes of the active vault. A pick inserts the file name if
    no other note has it, else the full path. The core resolves both the same
    way. The pick adds `]]` if it is not there yet.
  - `[[note#` lists the headings of that note, `[[note#^` its block IDs. They
    come from the `link_target` command. `[[#` lists the headings of the open
    text itself: the editor outline knows unsaved edits.
  - `#ta` lists the tags of the vault from the note list of the tree.
  - Code, HTML and comments get no completion. The Markdown language also
    offers HTML tags; `completeHTMLTags: false` turns that off.
- ⌘-click (Ctrl-click) and `link.follow` (⌥Enter) open the link under the
  cursor (`ui/src/editor-links.ts`). A plain click stays an edit. In Obsidian
  a plain click follows the link, and then you need the arrow keys to change
  the link text.
  - The editor only finds the target text: a wikilink, or the URL of a
    Markdown link without a scheme. The window asks `link_target`. The core
    resolves the note with the graph rules and finds the line of
    `#Heading` or `#^block`.
  - A heading matches by its text without case and extra spaces. Else a slug
    matches: `note.md#my-heading` finds `# My heading`.
  - A link to a note that does not exist creates the note, as a click in the
    preview does.
  - A standalone file has no vault, so it gets no completion and no jump.
- Hover preview (`ui/src/hover-preview.ts`, wired in `window/palette.ts`):
  ⌘ and the pointer on a link show the linked note in a popup.
  - The editor reports the link under the pointer while ⌘ is down
    (`EditorLinks.peek`, from `followLinks`). It keeps the last pointer
    position, so pressing ⌘ over a link counts too. The preview does the same
    with `elementFromPoint`.
  - The window asks `link_preview(from, target)`. The core resolves the link
    as `link_target` does and renders the part with `render_section`:
    `#Heading` is the heading and its text up to the next heading of the same
    or a higher level, `#^block` is the paragraph around the block line, no
    subpath is the body without frontmatter. An unknown heading gives the
    whole note with `partMissing`; a missing note gives `null`.
  - The part is rendered with `fragment_to_html`: no line marks (their
    numbers belong to a different text, and bookmarks and task clicks would
    go to the open note), and images carry `data-note`, so the window loads
    them relative to their own note.
  - The popup waits 300 ms on a link, stays while the pointer is on the link
    or in it, and hides 250 ms after the pointer leaves both, at once on Esc,
    a click outside or another note. Previews are cached until a different
    note opens or `vault-changed` comes.
  - A note link in the preview keeps its subpath: `kknow://note/<id>#<sub>`
    (a `#` inside the ID is encoded). `parseLink` splits it, and a click goes
    to the heading. `kknow://heading/<text>` (a link inside the note) also
    goes there now.
- The window gives the editor the vault data through `Editor.setLinks` in
  `initPalette`. The palette module already handles the links of the preview.
  `main.ts` has a line limit, and the hook does not need it.

### Lists

- Enter and Backspace come from `@codemirror/lang-markdown`: Enter continues
  the list, Enter in an empty item leaves it.
- Tab and ⇧Tab nest and un-nest a list item (`ui/src/list-editing.ts`).
  `item.up` and `item.down` (⌥↑ and ⌥↓) move it. On other lines the keys
  pass: Tab does nothing, ⌥↑ moves the line (`moveLineUp`).
  - An item moves with its block: the deeper lines after it. A blank line
    belongs to the block only if a deeper line follows.
  - Tab puts the item at the text column of the item above (2 columns after
    `- `, 3 after `1. `). So the Markdown nests for every parser. With no item
    above at the same level, Tab changes nothing but keeps the focus.
  - Several selected items take the step of the first one, so siblings stay
    siblings.
  - A move swaps the item with its sibling. At the edge of the list the item
    passes one line, so it can leave the list.
  - After each change the ordered lists near it count up again. The first
    number of a list stays: the user chose it. A nested item that starts a
    new level gets 1.
- The commands work on an array of lines, so the Node tests check them
  without a view. The edit changes only the different part of each line.
  Thus CodeMirror maps the cursor itself.

### Tables

- A table works as in Obsidian Live Preview (`ui/src/table-widget.ts`). It is
  always drawn as a table. A click opens the cell in its own small CodeMirror
  editor with the cell markup, at the place of the click. The other cells
  stay drawn.
- Each key in the cell goes to the note at once. The cell editor replaces the
  full cell range (`forward`): the note keeps the cell trimmed, so offsets in
  the cell and in the note do not match at the edges.
- While a cell is open, the widget keeps its DOM (`updateDOM`). Each key
  changes the note, and a new DOM would lose the cell editor and its cursor.
  If the table shape changes (an undo brings back a row), the widget is built
  again, and the cell opens again from `active`.
- The note history is the only history. ⌘Z in a cell runs undo on the note,
  and the cell editor takes the new text (`syncEditor`).
- Keys in a cell:
  - Tab / ⇧Tab — the next / previous cell in reading order. Tab in the last
    cell adds a row.
  - Enter — the same column in the next row; after the last row, a new row.
    Enter in an empty last row removes it and leaves the table, as a list
    ends.
  - ⇧Enter — `<br>`: a real line break would end the table.
  - ⌘Enter — leaves the table below it. Esc — closes the cell.
  - Arrows at the edge of the cell text go to the next cell; up from the
    header and down from the last row leave the table.
- A move to another cell formats the whole table, as Advanced Tables does:
  it pads the columns and aligns the text as the separator says. The padding
  is not an undo step (`addToHistory: false`): ⌘Z undoes the text, not the
  spaces. A new or removed row is a step.
- A pipe typed or pasted into a cell becomes `\|`, a line break a space
  (`cellInput`). The drawn cell shows `\|` as `|`.
- A click outside the table closes the cell (blur). A click in another table
  first closes the open cell. Its formatting can move this table, so the
  position goes through the change map.
- For the note cursor, a table is atomic (`atomicRanges`): the arrows step
  over it.
- The table and the cell editor are inside the note DOM, so the note editor
  sees their browser selection and reads it as its own cursor. This is never
  a note cursor: a click in a cell moved it to the table edge, and a selection
  in the cell editor (another view) mapped to a random position. So the note
  drops a `select` from the DOM inside `.cm-table` (`ignoreTableSelection`).
  Also, a move to another cell rebuilds the table and removes the cell DOM with
  the selection in it. WebKit then moves the selection to some text below the
  table, and the cursor jumped there. So `closeCell` clears the selection
  first. The mock in Chromium does not show this: check it in WebKit.
- The theme of the note editor reaches the cell editor too: its selectors are
  "descendant of the editor". So `styles.css` takes back the padding, the
  height and the scroll for `.cm-cell-editor`. Its class comes through
  `editorAttributes`: CodeMirror rewrites the class of its DOM itself.
- The `</>` button shows the markup of the full table (`sourceTable`), and so
  does a ⌘F match in it. There the Advanced Tables keys work
  (`ui/src/table-editing.ts`), and they also work in the "side by side" mode:
  - Tab, ⇧Tab, Enter as in a cell, but after the last column Tab goes past
    the closing pipe; text there becomes a new column on the next Tab. After a
    run of Tab, Enter goes back to the column where the run started.
  - ⌘Enter leaves the table; ⌥⇧ and an arrow move the row or the column.
  - You start a table with `| Name` and Tab. The CodeMirror parser does not
    see a table without a separator, so the module also finds a table by its
    text: lines that start with a pipe.
  - The markup lines use a monospace font, so that the padding lines up the
    columns.
- Leaving a table always gives an empty line between the table and the
  cursor. By the GFM rules a text line directly below a table is one more row.
- The toolbar has the commands of Advanced Tables: add and remove rows and
  columns, alignment, moves, sort, transpose. Above the drawn table it acts on
  the cell selection or on the open cell; after an action the selection and
  the open cell follow the moved cells. Above the markup it acts on the
  cursor cell.
- `ui/src/table.ts` has no imports. It parses a table into a model, does the
  operations (`runCommand`) and builds the text again. Node runs its tests
  without a build: `pnpm ui:test` (`ui/tests`).
- Width: wide characters (CJK, emoji) count as two, combining marks as zero.
  Without this, a table with such text does not line up.
- Sort: numbers compare as numbers (`2` before `10`, a comma is a decimal
  point), text by `Intl.Collator("ru")`. Empty cells go to the end in both
  directions. The header stays first.
- You cannot delete the header and the last column. The header does not move,
  because a body row in its place would change the meaning of the columns.
- A selection in the drawn table is a rectangle of cells. Drag the mouse from
  one corner to the other. ⇧-click extends the current selection. People
  select cells for an action, but they also select while they read a part of
  the table. The rectangle has an outline.
- The table edges have row and column handles.
  - A press selects the full strip. A drag or ⇧ selects several strips in a
    row. The corner handle clears the selection.
  - A full row or column is the same rectangle at full width or full height.
  - A handle lights when the selection touches its strip, and it is brighter
    when the selection covers all of the strip.
- In one cell, a drag selects text, as everywhere else. When the mouse goes
  into a different cell, the widget takes the selection and clears the browser
  selection. It continues to clear it on `selectionchange` until the drag ends.
  `user-select: none` does not stop every selection that is already in
  progress. A press in a cell immediately clears the previous rectangle. The
  window always has only one highlight.
- ⌘C with a rectangle puts columns with tabs between them and rows with
  newlines between them into the clipboard. A table in a different app expects
  this. The handler is on the document in the `capture` phase: the copy event
  goes to the editor, and CodeMirror would copy the markup. Esc clears the
  selection.
- The window has one drag state, not one for each widget. The `data-from`
  marker keeps the table where the drag started.
- A separate function (`inlineDom`) parses the cells. Decorations do not get
  into a widget, so the code must build the markup of a cell in the DOM by
  hand. It inserts text only as text nodes, because the text comes from a
  different person's vault.
- Width, in the editor and in the preview: a cell has a minimum of 8
  characters, code in a cell does not wrap, and a wide table has its own
  scrollbar. Without this, the browser makes narrow columns as small as
  possible and breaks `C-1` at the hyphen. In the preview, the table also made
  the pane wider instead of a scroll.

### Mermaid diagrams

- The renderer gives a ```` ```mermaid ```` block as `<pre class="mermaid">`
  with the escaped source inside (`render.rs`, `mermaid_blocks`). The language
  is the first word on the fence line, case-insensitive.
- The frontend draws the diagram (`ui/src/diagram.ts`). The code loads mermaid
  with a dynamic `import` on the first diagram. Thus its size does not slow
  the window start. The same `diagram.ts` draws the diagram in the editor. The
  widget builds `<pre class="mermaid">`, the same markup that the core gives.
- The window theme draws the diagrams again. mermaid has its own palette, and
  its own setting selects `light`/`dark`, not CSS variables.
- If mermaid cannot read a diagram, the diagram stays as text. The window shows
  the parser message below it through `data-error`. The message shows the line
  with the typo.

### Comments (notes for the agent)

- You can give an instruction to an agent that will read the file later. The
  UI calls it a "comment" ("заметка"). The marker in the file stays `@agent`,
  because agents look for it. Select words, then use "Add comment" in the
  context menu or ⌘⇧M. kknow puts an HTML comment into the file directly
  after the words: `words<!-- @agent «words»: instruction -->`. The file stays
  clean Markdown. Other viewers do not render the comment, and the agent sees
  it as it is.
- A comment can have no words. With the cursor in a paragraph and no
  selection, kknow puts `<!-- @agent: instruction -->` at the end of the
  paragraph (or of an ATX heading). The comment is about the whole paragraph.
  - The format did not change: the parsers already read a note without `«…»`
    as a note without an anchor.
  - The end of the paragraph keeps the comment inline. A comment on its own
    line would be an HTML block, and an HTML block has no words before it.
  - A setext heading ends with its `===` line, and a table or code has no
    place for an inline comment. There "Add comment" is off.
  - The editor and the preview show an icon at the end of the paragraph. The
    💬 list shows "on the paragraph" instead of the words.
  - A cursor anywhere in the paragraph finds this comment (`noteUnder`). Then
    the menu offers "Edit comment", not a second comment.
- The comment repeats the words inside `«…»` on purpose. The agent does not
  need to guess what the instruction is about. The editor and the preview do not
  need to guess how much text to highlight. kknow highlights the words directly
  before the comment if they match the recorded words. If they are different
  (someone edited the text by hand), a badge appears instead of the highlight.
  The instruction stays.
- Parsing occurs in two places:
  - `kknow-index/src/agent_note.rs` for the preview and for the MCP server.
    The renderer gives `<mark class="agent-note" title="…">` with escaped
    text. The parse collects all comments with their lines
    (`ParsedNote::agent_comments`) for `kknow mcp`.
  - `ui/src/agent-notes.ts` for the editor. The editor draws it itself, without
    a call to the core.

  When you change the format, update both.
- The preview still removes raw HTML. The note does not put HTML there; only
  our `<mark>` goes there. The highlight searches for the words at the end of
  one
  text event (`TextMergeStream` joins the parts). Words that start inside
  `**…**` or a link get a badge, not broken markup.
- Metadata parsing from comments skips agent notes. `«words»: text` also has a
  colon. Without this, it would become a field.
- In the editor, the comment stays hidden until the selection goes into it. A
  cursor at the boundary is the end of the highlighted words. A long comment
  that appears there would interfere with typing.

  You see the instruction in the tooltip of the highlight. You edit it in a
  form above the words: "Edit comment" in the context menu or ⌘⇧M opens it
  when the cursor is in the words. The form closes on an edit or a cursor
  move. The form also removes the comment: the gutter icon, ⌘⇧M and the
  comments panel open the form, not the context menu, and without a
  "Remove" button there the user had no way to remove a comment. A comment
  saved empty is removed too. Before, a popup opened by itself over each selection; it covered the
  text and got in the way. An instruction has one line. An empty line in the comment
  would break the paragraph. kknow replaces `-->` inside with `->`, because it
  would close the comment too early.
- All notes of the open text are in a popup under the 💬 button in the header.
  The button with a counter shows only when there are notes. It is a popup, not
  a section of the right wing. The wing hides with the preview, and you need
  the list most while you edit.
  - An item has the selected words on one line and the instruction on two
    lines. CSS cuts a long instruction, and the tooltip shows all of it.
  - A click puts the cursor at the start of the words. It also scrolls them to
    the middle of the screen.
  - The editor gives the list (`onNotes`) on each edit and on the steps of the
    background parse. The editor finds notes through the tree. For long text,
    the tree is not complete immediately.
- In "Read" and "Side by side" you can also add a note from the preview
  (`ui/src/preview-notes.ts`). Select words, then use the "Comment" button
  above the selection or ⌘⇧M. The preview keeps this popup: it is not
  editable, and it has no context menu of its own yet.
  - The preview is HTML from the core. It does not know where its text is in
    the Markdown. Thus `previewAnchor` finds the place in the source by the
    words.
  - Matches in comments, link URLs, raw HTML, code and inside `[[…]]` do not
    count. kknow selects the correct match by its index among the same words in
    the visible text of the preview.
  - The index is correct only if the number of matches is the same in both. If
    not, only a unique match is acceptable.
  - kknow does not guess among several matches, because the note would move to
    different words. The form stays open, and the status asks you to select more
    text.
  - kknow does not move the cursor of the hidden editor.
  - In "Read", a click in the 💬 list scrolls the preview to the highlight.
    kknow cannot find it by order, because the core does not highlight words
    inside markup. Thus it finds the highlight by the instruction text.
- A line with a note has an icon in the gutter (see "Gutter"). The highlight
  stays: it shows the words, and the icon shows that the line has a note even
  when the line is long. A click on the icon opens the note popup.
- You can also write a standalone `<!-- @agent … -->` line by hand. It has
  nothing to highlight. Such a comment stays as text in the editor, and the
  preview does not show it.

### Font size

- `ui/src/note-scale.ts` keeps a multiplier for each file. The key is the same
  as for the position memory (`vault/note` or `file:path`). It is in
  `localStorage`, not in the core settings. It is a window convenience, not a
  property of the note, and there is no reason to sync it. The window does not
  store the default size, so a file at the default size follows a new default.
- The default size is `noteScale` in `settings.json`, in percents (100 by
  default). It is a core setting, not `localStorage`: the settings window
  changes it, and the main window learns about it from the settings event. The
  core clamps a hand-edited value to 70–200 and snaps it to a 10% step.
- Steps are whole percents. If not, steps of 0.1 add a small error, and ⌘0
  after some steps would not give exactly one.
- In the editor, it is the CSS variable `--note-scale` on `.cm-editor`
  (`calc(15px * …)` in the theme). The editor does not make the theme again. The
  theme is in the state, and a new theme would reset the edit history. After a
  change, the editor calls `requestMeasure()`. If not, CodeMirror computes line
  heights with the old font. The preview gets `font-size` in percent, and
  headings in `em` grow with it.
- The control is in the status bar: −, a slider, + and the value (a click
  resets to the default size; the value is accent-colored away from it). The
  "Editor" section of the settings has the same control for the default size.
  Its slider writes on release: each write renders the page again, and a new
  slider under the pointer would stop the drag. It is visible while a file is open, also at 100%. Before,
  the size was a section of the note menu, and the status bar showed only a
  changed value. That section made each context menu longer for a rare
  action. A control that appears only after the first change is hard to find.
  The slider sends a difference in steps to `changeCurrentScale`, so ⌘=/⌘−,
  the palette and the slider use one path.
- A note rename moves its size and its mode (`moveScale`, `moveMode`). A
  folder rename or move moves them for every note inside
  (`moveFolderScale`, `moveFolderMode`): a loop over the stored keys with the
  folder prefix. The prefix ends with `/`, so `Проекты-2` is not inside
  `Проекты`.
- ⌘0 is free, because vaults use ⌘1…⌘9. Tauri does not bind window zoom to
  ⌘=/⌘− (`zoomHotkeysEnabled` is off by default), so the keys are ours.

### Search in the open note

- ⌘F opens the `@codemirror/search` panel above the editor
  (`search({ top: true })`). It highlights all matches. ⌘G and ⌘⇧G step through
  them. You can replace one match or all of them. Esc closes the panel. If you
  selected text, the query starts with that text.
- There are two searches, and different keys open them: ⌘F in the note, ⌘K
  across the vault.
- The panel colours come from `EditorView.theme` in `editor.ts`. CodeMirror has
  its own pair of light and dark palettes for the panel. Its own setting
  selects one, not our variables. The highlight colour comes from `--accent`
  through `color-mix`, so the themes need no new variables.
- Live preview reveals the block that has a match (`found` in
  `live-preview.ts`). It folds the block again when the panel closes. The
  decoration field also computes again when the query changes.

- Search in the rendered text (`preview-find.ts`, wired in `window/find.ts`):
  ⌘F opens a find bar for Read mode, for the preview pane of Side by side
  mode and for the trash view. The CodeMirror panel stays in the editor.
- The bar paints matches with the CSS Custom Highlight API, so the preview DOM
  and its listeners stay intact. It wraps matches in `<mark class="find-match">`
  only if the browser has no `CSS.highlights`. Close removes the marks.
- A `MutationObserver` searches again in the next frame, because the preview
  is filled in steps: HTML, diagrams, embeds.
- A match stays inside one block element (`p`, `li`, `td`, `pre`…). The pure
  part is `find-ranges.ts`, so `node --test` covers it without a DOM.
- A mode change moves the open search with its query, options and ordinal. The
  source and the rendered text differ, so the ordinal is the link, not a
  position.

### Gutter

- The editor has a gutter on the left (`ui/src/gutter.ts`). It has a narrow
  marker column and, if the user wants them, line numbers.
- The marker column is always there, also on a note without markers. If it
  came with the first bookmark, all text would jump sideways. Its width comes
  out of the left text padding, so without line numbers the text starts where
  it did before the gutter.
- The column shows two kinds of markers. Other code finds them by class:
  - `cm-bookmark-gutter` — the bookmark ribbon (`bookmarks.ts`);
  - `cm-comment-gutter` — the agent note icon (`agent-notes.ts`). One icon
    stands for all notes of the line, and its tooltip lists them.

  On a line with both, the ribbon is on the left.
- A left click in the column toggles the bookmark of the line. Thus a click on
  an empty cell sets a bookmark, and a click on the ribbon removes it. A click
  on the note icon opens the note popup: the cursor goes to the start of the
  note words, and the popup follows the cursor. The right button and
  Control+click are left for a context menu.
- `ui/src/line-shape.ts` gives each heading line a class with its level and
  each blank line outside a code block the class `cm-blank-line`, on the line
  and on its gutter cells. A blank line in markdown only separates blocks, so
  in the editor it is short, as the gap between blocks in Read mode, and it has
  no number. A heading line gets a tight line height, and its gutter cells get
  the same one, so the number stands on the first row of the heading and not
  at the top of a tall box.
- On hover, an empty cell shows a faint ribbon. A standalone file has no
  bookmarks, so there the hint does not show (`data-bookmarks` on the editor).
- The gutter asks for its markers on each update. Thus both kinds of markers
  are in state fields and are built again only when the bookmark positions,
  the text or the syntax tree change.
- Line numbers are on by default. The setting is `lineNumbers` in
  `settings.json`. They are a window setting, not part of the document, so they
  are in a compartment. The editor turns them on and off without a new state,
  and the undo history stays.
- "Read" mode shows the same setting without CodeMirror. The window puts
  `data-line-numbers` on `#app`, and CSS draws `data-line` of each source line
  mark (`line-mark`, see "Bookmarks") as `::after` content. Thus the numbers
  need no code on each render, and they come and go with the setting.
  - The preview has only block marks, so a number stands at the start of a
    paragraph, heading, list item, code block or table, not at each line.
  - All numbers stand in one column, also for a nested list item: the column
    is placed against the preview, not against the mark. The mark loses its
    own position, and the number keeps only its vertical place in the text.
    The bookmark ribbon goes to the same column for the same reason.
  - Two registered properties (`@property`) turn lengths into pixels where
    they are set: `--preview-font` (`1em` of the preview) and `--text-line`
    (`1lh` of the mark). So a number in a heading is as small as in a
    paragraph, and it stands in the middle of the heading line.
- The gutter has no background and no border. Its colors are the theme
  variables (`--text-muted`, `--accent`, `--warning`), so it fits each theme.

### Bookmarks

- The model and the file are in `kknow-app/src/bookmarks.rs`, not in
  `kknow-core`. The core would need serde for one file. Bookmarks are in
  `.kknow/bookmarks.json` in the vault. They are a property of the folder, and
  the CLI sees them as the window does. `Workspace` writes the file immediately
  after each change, and only if something changed (`edit_bookmarks`). Thus a
  save of a note without bookmarks does not touch the file.
- A bookmark is a note, a **line number**, the **line text** and an optional
  **name**.
  - The `name` field is optional in the file. Old files without names load as
    before, so the format version stays 1. A bookmark without a name has no
    field. An empty name or a name of spaces becomes no name
    (`bookmarks::clean_name`).
  - It is a number, not an offset. CodeMirror counts offsets in UTF-16 units,
    Rust counts them in bytes. On Cyrillic text they are different.
  - The text helps to find the line again after an edit outside the window
    moved it. `Bookmark::locate` searches for the nearest line with the same
    text.
    If two lines are at the same distance, it selects the higher one.
  - If it finds nothing, the bookmark stays at the old number (in the text).
    Maybe someone cut the line and will paste it again.
- While the note is open, the editor has the best data (`ui/src/bookmarks.ts`).
  - Its state holds positions, not numbers. Each edit maps them with
    `assoc = 1`. Enter at the start of a bookmarked line moves the bookmark with
    the text. It does not stay on the new empty line.
  - Each position carries the bookmark name. The user edits names only in
    the editor, so the editor sends them with the lines.
  - On save, the editor computes numbers from positions and sends them with
    the names to `save_note` (`bookmarks`, a list of `Mark`).
    `Bookmarks::place` puts the bookmarks exactly on those lines and takes the
    names. If an edit merges two bookmarks into one line, the named one wins.
  - The match uses the line order, so a bookmark keeps its place in the full
    list.
- You set a bookmark only through the editor (`toggleBookmarkAt`). This is
  true for all sources of the command: ⌘⇧B, the context menu, the preview, a
  click in the gutter. The
  edit has the `changed` effect. On it, `Editor` calls
  `onBookmark`, and the window immediately calls `set_bookmarks` with the
  current text. It does not wait for a save, because maybe there are no edits.
- A right click on the bookmark marker opens its menu: add a name or rename,
  remove the name, remove the bookmark (`ui/src/bookmark-menu.ts`). A hover
  on the marker shows the name as the title of the editor root.
  - The handlers use event delegation on the editor root. They find the
    marker by the target (`.cm-bookmark-gutter`). The line comes from the
    pointer height (`lineBlockAtHeight`).
  - The right click listener captures the event on the root. Thus it runs
    before other context menu handlers of the editor.
  - `menu.ts` opens a menu at a button. A right click has no button, so an
    empty element at the pointer (`.point-anchor`) is the anchor. When the
    menu closes, it gives focus to the anchor, and the anchor gives it to the
    editor.
  - A name change also has the `changed` effect. The window sends
    the bookmarks to the core at once (`set_bookmarks`).
- The preview knows the source lines from markers that the core renderer puts
  (`LINE_MARK_CLASS` in `kknow-index/src/render.rs`).
  - An empty `<span class="line-mark" data-line="N">` is at the start of a
    paragraph, a heading and a list item.
  - Before a code block, a table and a rule, the same marker has `is-block` and
    zero height. The renderer cannot put it inside `<pre>` and `<table>`.
  - The renderer counts numbers from the source, not from the text that went to
    the parser. Preprocessing changes links and drops frontmatter. `LineMap`
    converts the offsets to source offsets.
- The marker goes through the event filters as `Event::Html` with a leading NUL
  (the zero character). It becomes a `<span>` only at the end. If not, the raw
  HTML filter would remove it. If the filter passed such `<span>`s, note
  text could fake them. A note never has a NUL, because the parser replaces it
  with U+FFFD.
- `ui/src/preview-lines.ts` draws badges from the markers. A badge goes at the
  marker of a bookmarked line. Inside a paragraph or code block, it goes at the
  nearest marker above.

  The module also finds the line of a place in the
  preview. It takes the marker before the place and adds the newlines in the
  paragraph or code text. A
  Markdown soft break stays in the HTML as a newline. In a table the module
  does not refine the line, because the separator row `|---|` is not in the
  preview.
  - ⌘⇧B in "Read" takes the line of the selection. Without a selection, it takes
    the first block visible from the top (`topLine`).
  - The "Bookmark" button in the preview popup takes the line where the
    selection starts.
- In the editor the marker is a ribbon in the gutter (see "Gutter"). Before,
  it was a `::before` on the line in the left text padding, and a click on it
  did nothing.
- A rename and a folder move take the bookmarks with them. `Bookmarks::rename`
  gets the same pairs that `Vault::rename_folder` returned. A note delete
  removes
  its bookmarks. If a note disappears outside the window, the bookmarks do not
  forget it. They only do not show it, because git can remove a file for a
  short time.
- The list is the fourth chip of the palette. It is not a search index field.
  There are few bookmarks, and the palette filters them itself by name, title,
  path and line text. A named bookmark shows the name as the row title and
  the note title in the snippet.

  A number from the list can be old. Thus the jump goes to the
  bookmark of the open note that is nearest to it. In "Read" you cannot see the
  line. Thus the jump switches to "Side by side", but the window does not keep
  that mode for the note.

### Tasks

- A task is a list item with a box: `- [ ] text`, `- [x] text`. The parser
  finds tasks (`ParsedNote::tasks`) from the `TaskListMarker` event, not from
  the raw text. Thus a `- [ ]` in a code block is not a task.
  - A task has the text, the state, the 1-based source line and the range of
    `[ ]`. The text ends at the end of the paragraph or at a nested list. Thus
    a nested task does not get into the text of its parent.
  - `Workspace::tasks` gives the tasks of all notes, sorted by note and line.
    It uses the parse that `Workspace` already keeps, so a list needs no disk
    reads.
- `Workspace::set_task` marks the task on line N as done or open.
  - It reads the note from disk and parses it again. If line N has no task, it
    refuses with `NotATask`. The line number comes from an older parse, and the
    file can change after it.
  - It changes only the character between the brackets. It writes through
    `Workspace::save`, so the parse, the search and the bookmarks follow.
  - It sets a state, it does not flip it. A second click with the same state
    writes nothing.
- The list is the fifth chip of the palette (⌘⌥T), next to bookmarks. The
  palette shows only open tasks and filters them itself, as it does for
  bookmarks. The row title is the task text, the snippet is the note title.
  Enter opens the note at the task line. "Read" switches to "Side by side",
  as for a bookmark.
- The preview of a vault note makes the task boxes clickable.
  - pulldown-cmark renders a box as `<input disabled>`, and a disabled input
    gets no clicks. The window removes `disabled` (`enableTaskBoxes`). A
    standalone file has no line marks, so its boxes stay disabled.
  - The box comes right after the line mark of its list item, so the mark
    before the box gives the line (`markLine`).
  - The click handler cancels the browser toggle. The window first saves the
    pending edits (`flushPendingSave`), then calls `set_task`. The core sees
    the text of the editor, and its save check does not see a conflict.
  - After the call, the editor changes the same character (`Editor.setTask`,
    `ui/src/tasks.ts`). It is a usual edit, so ⌘Z undoes it, and the cursor
    stays. The editor text is again equal to the disk, so the next save
    writes nothing.
- In live preview a task box is a widget of the editor. Its click is an edit
  of the text, as typing `x` would be (see "Live preview").

### Hotkeys

- ⌘N — new note.
- ⌘O — open a standalone file.
- ⌘S — save now.
- ⌘K — search palette. Esc in it closes it.
- ⌘⇧P — command palette (the same window, the field starts with `>`).
- ⌘F — search in the open note.
- ⌘⇧O — go to a heading of the open note, as "Go to symbol" in VS Code.
- ⌘E — next note mode.
- ⌥Enter — open the link under the cursor (also ⌘-click).
- Tab / ⇧Tab — nest and un-nest a list item.
- ⌥↑ / ⌥↓ — move a list item with its children, or the line.
- ⌘\\ — sidebar.
- ⌘⌥← / ⌘⌥→ — back and forward.
- ⌘⇧B — bookmark on the cursor line (⌘B in the editor is bold).
- ⌘⌥B — palette with bookmarks.
- ⌘⌥T — palette with open tasks.
- ⌘= / ⌘− / ⌘0 — note font larger, smaller, normal.
- ⌘⇧S — sync.
- ⌘, — settings.
- ⌘1…⌘9 — vault by number.

The keys above are macOS keys. On Windows and Linux ⌘ is Ctrl.

Each key belongs to an action: a named thing the user can do (`note.new`,
`history.back`, `table.rowUp`). The list of actions and their keys is
`ui/src/actions.ts`. The keys use the CodeMirror format (`Mod-Shift-b`), where
`Mod` is ⌘ on macOS and Ctrl elsewhere. Everything reads this list:

- the window handler (`windowActions` in `window/keys.ts`) and the CodeMirror
  keymaps (`bindings(action, run)`);
- every hint: tooltips (`withShortcut`), menu items and palette actions (the
  `action` field), the keys page of the settings.

A hint shows the key as the system writes it: `⇧⌘B` on macOS (Apple order
⌃⌥⇧⌘), `Ctrl+Shift+B` on Windows and Linux. The first key of an action is
the one that hints show; the others are aliases.

The locales have no keys: a label names the action, and the code adds the
key. A key inside a sentence is a placeholder (`{{key}}`, `{{submit}}`). A
test in `ui/tests/i18n.test.ts` fails if a locale has ⌘, Ctrl, Esc or a
similar key name.

The window reads keys by `event.code`, so they do not depend on the keyboard
layout.

#### User keys

The user changes keys on the keys page of the settings or in
`keybindings.json` next to `settings.json`. The file holds only the changed
actions: action ID → the full new list of keys; an empty list removes the
keys. The defaults stay in `actions.ts`, so a new action or a new default key
reaches the user without a migration.

- `kknow_app::keymap` reads and writes the file. A bad entry is skipped and
  reported, the rest works. Unknown action IDs stay in the file: a newer
  version may know them. A file that does not parse is not moved aside on
  read (the window reads it on each focus, and the user may be in the middle
  of an edit); a save from the settings keeps it as `.json.broken`.
- `get_keymap` reads the file from disk each time. So the windows ask on focus
  and see a hand edit without a watcher. `set_keymap` writes and sends
  `keymap-changed` to both windows.
- `useKeymap` in `actions.ts` lays the changes over the defaults, and
  `keysOf` gives the result to everything else. The window reads keys
  synchronously while it builds (CodeMirror keymaps, tooltips), so the changes
  have a copy in `localStorage`, like the language. If the file differs from
  the copy, the main window reloads, as for a language change.
- Some actions do not change (`FIXED`): copy, paste, list arrows, Enter, Esc.
  The system or a text field handles them.

The settings page records a key from `keydown` in the capture phase, before
the window keys. `conflictOf` checks it: a key of another action can move
(`bind` takes it from the old action), the keys of the system (`RESERVED`),
⌘1…⌘9 and the editor's own commands cannot. A key of an editor command would
work everywhere except the note, where CodeMirror handles it first. The
default keys of the actions already win over the editor (⌘I is italic, not
"select the parent node"), so they are not conflicts. A key needs ⌘, Ctrl or
⌥, or it is F1…F24: a plain key types text.

## CLI

Commands:

- `list`, `stats`, `links`, `backlinks`, `tags`, `broken`, `orphans`;
- `show`, `render`, `new`, `search`, `watch`, `themes`, `sync`;
  - `show` builds its output from the shared `NoteView` (`Workspace::load_note`):
    it adopts the agent answers of the note, as the window open does. A locked
    note prints `locked: yes` and no outline, links or tags. `render` of a
    locked note fails with "the note X is locked";
- `vaults` / `vaults add` / `vaults rm` / `vaults use`;
- `commands`, `run`, `bookmarks`, `bookmark <note> <line> [--name <name>]`;
- `trash` / `trash restore <entry>` / `trash empty`.
  - `bookmarks` prints `note:line  «name»  text`. Without a name, there is no
    `«»`.
  - `bookmark … --name` names the bookmark and sets it first if it is not
    there. An empty name removes the name.
- `tasks [--all]` prints open tasks as `note:line  text`. `--all` also
  prints done tasks, with `[x]` or `[ ]` before the text.
- `mcp` is an MCP server on stdin and stdout (`crates/kknow-cli/src/mcp.rs`).
  See "MCP server" below.
- The code is one module per command group: `cli.rs` (the clap types),
  `vaults`, `notes`, `marks` (bookmarks and tasks), `proposals`, `lock`,
  `syncing`, `secret`, `trash`, `commands`, `observe` (watch and themes) and
  `mcp`. `main.rs` only parses the arguments and dispatches.
- Errors are the typed `CliError` (`error.rs`), with `From` for the app, core,
  sync, run and IO errors. `main` prints `error: {error}` and exits with
  failure. The texts did not change.
- The logic that the window and the CLI both need lives once in `kknow-app`,
  so a fix reaches both: the note view (`view`: `note_view`, `open_view`,
  `load_note`, `link_preview`), the vault scope (`vaults::Scope` and
  `select`), the git client setup (`git_client::git_client`), the proposal
  review (`Review::accept_only`, `Review::reject_all`) and the JSON-RPC batch
  (`mcp::handle_message`). `Workspace` is split into modules by domain under
  `crates/kknow-app/src/workspace/`; `lib.rs` keeps `Error`, the struct and
  open, reload and watch.
- `Error::BadProposal` holds a `ProposalProblem`, and the loaders of the
  vault list, the settings, the open files and the bookmarks give a
  `LoadProblem` (`kknow-app::problem`). Both print the text that the strings
  had before.

- `sync` takes `--dry-run`, `--on-conflict both|local|remote`, and
  `--bucket …` or `--folder …`.
- `commands` takes `--example`.

The global `--vault` accepts a name from the registry, not only a path.
`kknow sync` without an address uses the vault configuration: the same storage
as in the window.

`kknow commands` without a target prints all of the file with the scope of each
command. With a target, it prints only the commands for that target.
`kknow run <command> [target]` returns the exit code of the command itself. On
timeout the code is 124, as with `timeout(1)`. It does not mix the streams:
output goes to stdout, and errors go to stderr. Thus `kknow run … | jq` works.

### Agent threads and proposals

- **A proposal** (`kknow-app::proposals`) is a list of `old → new`
  replacements that waits for the person. An agent without file access can
  edit a note this way, and an agent on a schedule cannot spoil a note.
  - It lives in `.kknow/proposals/<id>.json`, not in the note. CriticMarkup
    in the text would show in other editors, and a rewrite of a paragraph in
    that form is not readable.
  - An edit finds its place by text: `old` must occur exactly once. This is
    the rule of the Edit tool of coding agents, and lines move when the
    person types above. A match inside an `@agent` comment does not count:
    the comment repeats its words, so each commented phrase would be there
    twice.
  - The check runs when the agent proposes (it gets the error at once) and
    again at review. An accepted edit without a place fails the whole review:
    half a review is harder to understand than a refusal. The window shows
    such an edit as stale.
  - The status is computed from the edits, never stored.
- **A thread** (`kknow-app::threads`) is the talk about one comment. Before,
  the agent could only guess or skip; now it asks.
  - The task stays in the note, with an ID: `<!-- @agent#k3f «words»: task -->`.
    An agent without MCP still sees it. The messages and the state are in
    `.kknow/threads/k3f.json`: one line in a paragraph cannot hold a talk,
    and each reply would be noise in a git diff.
  - A comment gets its ID with the first event (a reply or a claim). Comments
    without an ID stay valid. `@agent#` without a valid ID is not a comment;
    an old build does not see `@agent#k3f` as a comment at all, which is
    acceptable because the app updates itself.
  - States: open, in progress, question, answered, review, done. A claim
    older than 30 minutes is free again: the agent that took it probably
    stopped.
  - A proposal can answer a comment (`comment` = thread ID). Its review
    moves the thread: accepted closes the task and removes the comment,
    rejected gives it back as "answered" with the feedback.
  - An agent without MCP asks in the text: `<!-- @agent-note: … -->` just
    after the comment (`parse::agent_answers`, at most one line break
    between). `load_note` in the window moves such notes into the thread as
    a question (`adopt_agent_answers`) and cuts them from the text. The first
    version left them in the text, and the person could not answer them in
    the comments panel, where they looked for the answer. The move runs in
    `load_note`, not in the watcher: the window loads the note after each
    change on disk anyway, and a closed note keeps its notes until it opens.
    The `edit` prompt tells the agent to read the thread file of a comment
    with an ID, so an answer in the panel reaches it on the next run.
- One file for each record (`meta::RecordDir`), not one file for all: two
  machines that change two records change two files and do not conflict.
  The records are not cached; a vault has tens of them, and a read from disk
  also sees what sync wrote.
- **The rule for doubt.** The MCP instructions and the shipped `agent` command
  say the same: do not guess; ask, or give variants. The old prompt said
  "do not ask questions", and the person found guesses in the note.
- The `agent` command has `MODE`: `edit` (the default) or `propose`. In
  `propose` the agent gets `Read` and the tools of the `kknow` MCP server
  only. It is an option, not the default: it needs the server set up, and
  the command must work out of the box.

### MCP server

- The protocol is in `kknow-app::mcp`, without a transport: `handle` takes one
  JSON-RPC 2.0 message and gives the reply. `handle_message` also takes a batch
  (an array) and gives an array of the non-empty replies, or nothing when all
  are notifications; an empty array is one "invalid request" error. Both
  transports call it, so a batch works over HTTP and over stdin. The tools see the vaults through
  the `Host` trait. Two transports carry it:
  - the app: HTTP on `127.0.0.1` (`src-tauri/src/mcp_http.rs`);
  - the CLI: `kknow mcp` on stdin and stdout (`crates/kknow-cli/src/mcp.rs`).
- The protocol is written by hand on `serde_json`. It needs `initialize`,
  `ping`, `tools/list` and `tools/call`, and the SDK (`rmcp`) brings an async
  runtime for a loop over messages. The server knows the protocol versions in
  `VERSIONS`. It answers with the version of the client if it knows it, and
  else with the newest one.
- **The main way is HTTP in the app.** Before, the agent had to start
  `kknow mcp`, and a person had to install the CLI next to the app. On macOS
  the cask has only the app, so the setup needed a second package. Now the
  agent needs only an address and a token.
  - The server uses the vaults of the window: the same `VaultSlot`s and
    indexes. There is no second index in memory. The first request to a
    closed vault opens it, as a search does.
  - The write of a tool goes through the same `Workspace` as the window. The
    watcher takes it for our own write and stays quiet, so `Host::changed`
    sends `vault-changed` itself. Otherwise the open note would show the old
    text.
  - It works only while the app runs. The lamp says that honestly.
  - `tiny_http`: a small blocking server on one thread. The requests come one
    at a time from one local client, and an async server would bring tokio
    into the window for nothing.
  - Of Streamable HTTP, the server uses the simple part: a POST with a
    message (or a batch) gets one JSON reply, a notification gets 202. There
    is no SSE stream (GET gets 405) and no session: the tools answer at once
    and send nothing by themselves.
  - Protection: the port is only on `127.0.0.1`; each request needs
    `Authorization: Bearer <token>` (other programs and users of the machine
    reach `127.0.0.1` too); `Host` and `Origin` must be ours, against DNS
    rebinding. The token comparison takes constant time.
  - The address picks the vaults: `?vault=<id>`, `?label=a&label=b` or
    nothing (all). It is read on each request, so a new label works at once.
  - The settings (`enabled`, `port`, `token`) are in `mcp.json`, not in
    `AppSettings`. The settings window sends the whole `AppSettings` back on
    each change, and its older copy would undo a port set in the MCP float.
    The token is made once (`RandomState` keys come from the system random
    source) and stays: a new token would break the agents set up before.
  - A port in use is not an error of the app. `set_mcp` saves the setting,
    and the status tells why the server does not listen.
- **The CLI keeps the same server on stdio** for a machine without the
  window. The agent starts `kknow mcp --vault …` or `--label …` as a child
  process.
  - stdout belongs to the protocol. Warnings go to stderr. One stray line on
    stdout breaks the session.
  - The process takes the vaults at the start. Before each request, it
    applies the events of its watchers (`VaultWatcher::try_recv`).
- With several vaults, each tool takes an optional `vault`, and each row
  starts with `[vault]`. With one vault there is no prefix: the same word in
  each row only costs the agent tokens.
  - A note name in two vaults is an error that names the vaults. A guess
    would change a note in the wrong vault.
  - Search goes vault by vault in list order, `limit` per vault. The scores of
    two indexes cannot be compared, as in the palette.
- A tool that fails (no note, a stale line) is a usual result with
  `isError: true`, not a JSON-RPC error. The agent reads the reason and tries
  again. A call with an unknown tool or method is a JSON-RPC error.
- Tool descriptions are in English: they are for the agent, as the protocol
  is. The results are CLI output, so they are in English too and use the
  same rows as `kknow tasks` and `kknow backlinks` (`kknow_app::text`).
- Agent comments come from the parse (`ParsedNote::agent_comments`), not from
  a text search. The parser gives a comment as one HTML event, so a comment in
  code is an example, as for tasks. `Workspace::resolve_agent_comment` works
  as `set_task`: it reads the file again and finds the comment by its line
  and its task text. One line can have several comments, so the line alone is
  not a key. A comment alone on its line goes away with the line.
- The server has no tool that writes note text. A wrong write loses the work
  of a person, and an agent with file access can edit the file itself. Add a
  write tool only together with a check against the version the agent read
  (`save_if_unchanged`).

## Key decisions and their reasons

- **Embeds render in the core, and search does not index them.**
  `![[note#Heading]]` becomes a `div.embed` with the section, in the HTML of
  the core (`to_html_with_embeds`; `Workspace` is the `EmbedSource` that
  reads the section from the disk).
  - The prepared Markdown gets a `kknow://embed/<n>` link in place of the
    embed. The event stream puts the rendered HTML there. Inside a paragraph
    the embed closes the paragraph and opens a new one after itself; at the
    start of a paragraph its line mark becomes a block mark before the embed.
  - The embedded text is a fragment: no line marks, images with `data-note`.
    Task boxes in it stay disabled, and a selection in it gets no comment
    popup (`.embed` is in `SKIPPED`): the text belongs to a different note.
  - Depth 3 and a stack of open parts stop the render. A stopped embed is
    `div.embed.embed-stopped` with `data-reason` (`loop`, `depth`), and the
    window puts the reason into its tooltip.
  - A note keeps its own text in search. With embedded text, a word would
    find many notes, and a change of one note would need a new index of the
    notes that embed it.
  - On `vault-changed`, the window renders the preview again if an `.embed`
    names a changed note. A deeper embed updates on the next render.

- **kknow finds wikilinks in the raw text, not through parser events.** `[[…]]`
  is not part of CommonMark. pulldown-cmark can split such a sequence into
  several text events. Instead, the parser gives the code and math ranges, and
  the scanner skips them.
- **A rename rewrites links in other notes.** Before, a moved note left broken
  links, and the user had to fix each one by hand. Other editors (Obsidian,
  VS Code) update links on a move, and people expect it.
  - kknow rewrites only links that would break or find a different note. A
    move that the short name survives changes no file, so git and sync see no
    noise.
  - It is not a setting (YAGNI). The status bar tells how many notes changed,
    so the edit is not silent.
- **kknow changes links in the Markdown before rendering.** `render.rs`
  replaces wikilink and tag spans with usual links with the `kknow://` scheme.
  The UI catches clicks on them. Thus kknow does not need to change the event
  stream of the renderer.
- **kknow removes raw HTML from notes.** A note can come from a different
  person's vault or from sync. A `<script>` in it would run with the privileges
  of the app.
- **A regular expression does the prefix search.** `word*` in tantivy does not
  give a prefix search: the tokenizer drops the asterisk.
- **A delete moves the note to a trash in the vault.** The principle "you
  lose no data" covers more than the cache. A wrong click, or a delete on a
  different device that sync brings here, must not lose a note.
  - The trash is in `.kknow`: the scanner and sync already skip it, and a
    `rename` inside one file system is atomic.
  - The code is in `kknow-core`, because `Vault` owns all file writes. Thus
    the window, the CLI and sync get the trash from one place.
  - The entry stores no metadata file. The path inside the entry is enough
    for a restore, and the entry name gives the delete time.
  - The period is fixed at 30 days. A setting would add a field that nobody
    asked for.
- **kknow finds its own writes by the content hash.** If not, the watcher would
  report the write as an external change. The UI would then load the note again
  while you type.
- **The core changes a task box, not the window.** A click in the preview
  calls `set_task`, and the core checks the line on disk before it writes.
  - The preview line comes from an older render. If the window changed the
    editor text by itself, a moved line would toggle a wrong box. The core
    sees the file as it is now and refuses a line that is not a task.
  - The window saves its edits before the call and repeats the change in the
    editor after it. Thus the editor stays equal to the disk, and the edit has
    an undo step.
- **The window saves with a check, not blindly.**
  - `save_note` gets `base`, the text at the start of the edit.
    `Workspace::save_if_unchanged` writes only if the file did not change.
  - Something can change the note outside the window in the meantime: an agent,
    a different editor, git. Then kknow does not touch the disk. It saves the
    text of the window as a copy `Note (conflict <hash>)`, as sync does.
  - Saves go one at a time (a promise chain). If not, the second save would see
    the first one as an edit by someone else.
  - On window focus, kknow compares the open note with the disk again, because
    the watcher can miss an event.
- **The window code is zones around one store.** The old `main.ts` had about
  4000 lines, and any handler could change any module variable. Now each zone
  of `ui/src/window/` owns its state and has an explicit API. The values that
  many zones read are in one store with plain events.
  - We did not take a signals library: it would be a new concept for all of
    the window code, and the frontend has no reactivity layer on purpose.
  - Pure parts (`session.ts`, `navigation.ts`, `tree-model.ts`,
    `sync-text.ts`) have no DOM, so `node --test` checks them without Vite.
  - The rules are in "Window code" above. Tests check the import cycles, the
    setter owners, the file sizes and the state of `main.ts`.
- **Autosave has a fixed delay and is not a setting.** The window writes 1 s
  after the last key press. It also writes at once when the window loses
  focus, when it closes, and before it leaves the note. Nobody tuned the delay,
  so we removed it from the settings; an old `autosaveMs` in `settings.json`
  is ignored.
  - We did not save only on focus loss. Then a crash would lose all text since
    the last switch, and auto-sync, git and the CLI would see an old file.
    A long unsaved edit also makes a conflict copy more likely.
  - A save with the same text as the disk writes nothing, so a focus change
    without edits does not touch the file.
  - A close waits for the save: Tauri keeps the window open while the JS
    `onCloseRequested` handler runs. This needs `core:window:allow-destroy`.
- **The search index is in memory.** For 5000 notes (20 MB), an open with
  indexing takes about 0.25 s. A persistent index would need schema versions
  and a cleanup of old documents. We postponed this on purpose.
- **kknow builds the full graph again on each save.** A link to a note that did
  not exist can become valid. Thus an incremental update of one note is not
  possible. At the current sizes this takes a few milliseconds.
- **The sync configuration belongs to the vault, not to the app.** One
  configuration for the app would silently send a second vault into the bucket
  of the first one. After that, nobody could tell which notes belong to which
  vault.
- **The type system keeps the secret apart from the configuration.**
  `RemoteConfig` has no field for the secret key. The key comes as a separate
  argument to `to_s3`. Thus you cannot write the key into a file next to the
  notes by accident, only on purpose.
- **kknow validates the values of theme variables.** A theme comes from a
  different person's folder with the notes. A `url(…)` in a colour would get an
  image from a different person's server. Thus a value can use only colour
  functions from an allowlist.
- **The label colour comes from a fixed set.** The label is next to the
  interface text. A random `#hex` from the settings would look bad on a dark
  theme. The registry keeps the colour name, and the values are theme
  variables.
- **Notes from the cloud go to the window through the same event as external
  edits.** `sync_now` sends `vault-changed` itself. The watcher will not report
  these files. The parse already knows them, and they are not a new change. Thus
  the interface has one update path.
- **The configuration selects the provider, not the build.** `SyncEngine` is
  generic over the provider type, but kknow selects the storage at runtime.
  Thus `connect` returns `Box<dyn SyncProvider>`, and `Box` itself implements
  the trait. The engine stays generic, and the selection occurs in one place.
- **One folder provider instead of separate "iCloud" and "Dropbox".** Both
  services sync a usual folder. Separate types in the code would be entities
  without a reason. The interface suggests a path, and the core has one
  `FolderProvider`.
- **A cloud file that is still only in the cloud is an error, not an
  empty value.** iCloud replaces the file with a `.name.icloud` stub. If kknow
  counted
  this as a missing key, sync would decide that a different device deleted the
  note. Then sync would erase it here.
- **kknow reads the notes to send into memory before the network part.** The
  sync has parts so that the network part runs without the vault lock. Thus
  kknow must read the content before the network part starts. The cost: the
  notes to upload stay in memory. For notes of this size, this is cheaper than
  a vault lock for the full sync.
- **Progress counts actions, not bytes.** "3 of 8" tells how much work remains
  better than megabytes. Note files are small, and one transfer never takes a
  long time.
- **The sync state is separate from the vault state.** `AppState` knows about
  vaults, and `SyncStatuses` knows about syncs. They do not need to know about
  each other. The window needs both lists at the same time, because the chip
  shows a problem in a different vault.
- **kknow gets the conflict list from files, not from a log.** A copy of the
  other version is a file in the vault. Thus the count stays correct after a
  restart, without a separate state that can become incorrect. This is the
  same principle as "files are the source of truth".
- **The pause after a failure grows.** If the network is down, it is not useful
  to try again each minute. The pause becomes two times longer, up to eight
  times the interval. A successful sync resets the counter. The rule is in
  `Cadence`, not in the thread. Thus a test checks it, and you do not wait in
  real time.
- **The last sync on close waits for a maximum of five seconds.** The sync is
  idempotent: the next start will finish any remaining work. It is not
  acceptable to keep the window on the screen for this.
- **The window and the terminal share the vault registry.** The list is not in
  the app state. It is in a file, and both sides get its path from one function
  (`vaults::config_dir`). Two similar lists would become different on the first
  day. "Work" in the window and `kknow --vault work` in the shell would go to
  different folders.
- **kknow does not remove a missing folder from the registry**, and a broken
  `vaults.json` does not stop the startup. Someone disconnected an external
  disk, or iCloud did not download the folder. These reasons are external. A
  silent "the list is empty" looks the same as "kknow lost the list".
- **kknow does not permit nested vaults.** In a VS Code workspace, folders can
  be
  inside each other. Here, `VaultRegistry::add` refuses them. The reason is not
  the interface. Each vault has its own watcher and its own sync. Two syncs of
  the same files would damage the notes.
- **The vault lock is a read/write lock.** Search, agent reads and the sync
  stage only read the vault. With one mutex, they would wait for each other and
  for each save.
- **A second sync of a vault does not wait.** Two syncs of the same files would
  race. A manual sync gets "busy", the scheduler skips its tick, and the close
  sync waits for the running one.
- **There is one lock for each vault, not one for the app.** Sync writes notes,
  and it locks its vault while it runs. With a shared lock, it would delay
  edits in a different vault.
- **Vaults open lazily and stay open.** Each vault has its own index in memory.
  If kknow opened all vaults at startup, it would use start time and memory. If
  it closed a vault after each visit, it would parse the folder again. We
  postponed a close after inactivity on purpose, until the numbers show a need.
- **The state itself gives a watcher to an open vault.** `AppHandle` has the
  runtime as a type parameter. If `AppState` held it, every command would need
  that generic parameter. Instead, at startup kknow puts a closure into the
  state, and the closure can start the thread.
- **The search covers all vaults, but it does not mix the hits.** The tantivy
  score applies to its own index only, and you cannot compare it across vaults.
  Thus the list sets the order, with the active vault first, not the score.
  Only a hit from a different vault gets the vault label, because your own
  vault is already open.
- **An expand of a vault in the sidebar does not make it active.** Themes, the
  sync configuration, the status bar and ⌘N use the active vault. A switch reads
  all of that again. People want to see a different folder more often
  than they want to move to it. Thus an expand is only an expand.
- **The tree knows the vault of each row.** A note button has two attributes,
  `data-vault` and `data-id`. The mark of the open note checks both. Each folder
  can have an `Index`, and with the name only, several rows would light at the
  same time.
- **Search hits are a flat list, not a tree.** The palette sorts them by match
  quality. A layout by folder would lose that order: the best hit would go to
  the middle of the list. The palette shows the folder of a hit as a caption
  under the title.
- **A diagram goes to the UI as source, not as a picture.** The core cannot
  draw mermaid, because mermaid is JavaScript. A Rust version of it would be a
  separate project. Thus the core only marks the block with a class, and
  `kknow render` prints the source. Code-block markup would not work for the
  frontend: mermaid reads the content of the element as text. A nested `<code>`
  would go into the diagram.
- **An image goes to the window as bytes, not as a URL.**
  - The core gives `<img class="note-image" data-src="path">` without `src`.
    The window asks for the bytes with the `note_image` command (`file_image`
    for a standalone file). It inserts a `data:` URL (`ui/src/images.ts`).
  - The first version used `blob:`. In the mock, in a usual browser, it worked.
    In the window, a broken-image icon showed instead of the picture.
  - The possible causes are WebKit with the `tauri://` scheme and the fallback
    IPC (inter-process communication) path. That path returns bytes as an array
    of numbers. `data:` and a change of the response to `Uint8Array` cover both
    causes.
  - The core finds the path (`kknow_core::image`). It looks relative to the
    note, then relative to the root. For a bare name, it looks across all of the
    vault and uses the file nearest to the root.
  - The Tauri `asset:` protocol would need a list of permitted folders in
    advance, but you add vaults at runtime. Our own command also checks that the
    file is an image and is inside the vault. A `../../.ssh/id_rsa` path from a
    different person's note opens nothing.
  - The response is raw bytes (`ipc::Response`). A JSON array of numbers for a
    screenshot of two megabytes would take longer to parse than the image
    itself.
- **kknow does not load images from the web.** The CSP (Content Security
  Policy) permits only `data:`. Only the window sets `src` on images: the core
  does not give it, and kknow removes raw HTML from notes. A `![](https://…)`
  in a note from a different person's vault would tell a foreign server that
  you opened the note. This is the same reason why a theme cannot use `url(…)`.
- **A pasted or dropped image goes to `attachments/` with a
  `![[attachments/…]]` link.**
  - The folder is fixed, at the vault root. A setting for it would add work
    and give little.
  - The link uses a wikilink embed. The renderer changes it to
    `![](<path>)`, so spaces in the name do not break it. A plain
    `![](attachments/Pasted image.png)` breaks on the first space. The
    `<…>` form or `%20` are hard to read and edit by hand.
  - The link has the path from the root, not the bare name. A bare name
    makes the loader search all of the vault. A file with the same name
    nearer to the root would win. The loader finds the path from the root
    for a note in any folder.
  - The core changes `[ ] | # ^ ? % < >` in a name to `-`. These characters
    break a wikilink, or the loader cuts the path at them.
  - The core refuses `..`, path separators, absolute paths, hidden names and
    extensions that the loader cannot show. A symlink in place of
    `attachments` is refused too: the write must not leave the vault.
  - The write goes through a hidden temp file and `rename`. It never
    overwrites a file: the core takes the first free name.
  - The body of `save_attachment` is raw bytes, as in the `note_image`
    response. Thus the name goes in a header, percent-encoded. The fallback
    IPC path sends a JSON array of numbers, and the command accepts it too.
  - A standalone file saves into `attachments/` next to the file. The file
    must be in the list (`known_file`). The core gets the folder from the
    file path, so the frontend still gives only a name. The link
    `![[attachments/…]]` works there too: the loader looks next to the file.
  - Sync takes only notes, so it does not send images in `attachments/`.
- **CSS limits the image size, not the core.** An image is not wider than the
  column. It is not taller than 480 px in the preview and 360 px in the editor,
  with `object-fit: contain`. A size from the caption (`|300`, `|300x200`)
  becomes the style of the element. It also does not go past the column. A
  click shows the full image.
- **mermaid runs in strict mode.** Node labels come from the note, that is,
  from a different person's vault. In loose mode, markup in a label would run
  with the privileges of the app. kknow removes raw HTML from the preview for
  the same reason.
- **Inline markup shows for each element under the cursor, not for each
  line.** The first version worked by line. It was simpler, and you saw all the
  markup of the text that you edited. It was not good.

  In Markdown, a paragraph
  is one line. While you read, the cursor or the mouse touched it. Then all the
  markup of the paragraph appeared, and the text moved under your hand.

  The
  cursor does not stop on hidden characters. The boundaries of the element
  count as "inside". When the cursor comes near `**`, it has already revealed
  them.
- **A cell opens in its own CodeMirror editor, as in Obsidian.** There were
  two attempts before:
  - A `<textarea>` in each cell. The search and the undo of CodeMirror did
    not work in a cell, and Tab and Enter did different things than in the
    editor.
  - The full table as Markdown text while the cursor is in it (Advanced
    Tables in the source mode). A wide table with long cells wraps, and its
    rows become an unreadable wall of pipes.

  A nested editor gives the editor keys and one history with the note, and
  the table stays a table.
- **A code block in read mode is a widget, not lines with
  `white-space: pre`.** The first attempt used lines, each with its own scroll.
  The goal was that a wide line would not make the full editor wider. That did
  not work.

  CodeMirror computes the caret position from the content, and it does not know
  about a scroll in a line. Thus the caret moved to the wrong place. A widget
  gives the scroll to the browser. It also gives one scrollbar for each block,
  not one for each line.
- **Block widgets have no vertical margins.** CodeMirror measures a widget
  without its margins, so the margins are missing from its height map. Every
  line below a code block or a table was lower on the screen than CodeMirror
  thought, and a click landed on the next line. After you left a code block,
  the error grew to about two lines. The space around a block is padding: the
  code block has a wrapper `.cm-code-widget`, and the table and the diagram
  have their own padding. The mock in Chromium did not show the error; the
  window in WebKit did.
- **Live preview decorations come from a state field, not from a view
  plugin.** CodeMirror needs this for anything that changes the block layout.
  If not, it cannot compute heights before it draws. The cost: kknow computes
  over the full document, not only the visible part. For notes of this size,
  you do not see the difference.

  One detail: parsing is lazy. When a note
  opens, the tree can be incomplete. The field must also compute again on the
  steps of the background parse (it compares `syntaxTree` by reference). If not,
  the end of a long note has no widgets until the first click.
- **CodeMirror does the search in the note, not the core.** The core knows
  nothing about the cursor, the selection and the scroll. Search in the open
  note is about exactly these things. The search across the vault stays in the
  core. It needs an index, and the editor has none.
- **A match in a block reveals the block.** Lines in a widget get no
  decorations. Thus you would not see a match in a code block, a table or the
  source of a diagram. A search that silently hides some of its hits is worse
  than no search.
- **The window does not catch shortcuts that the editor already handled.** The
  handler in `window/keys.ts` returns on `event.defaultPrevented`. If not, ⌘F in the
  editor would open the search panel two times. Ctrl-K ("delete to end of line"
  in CodeMirror) would also move the focus to the sidebar.
- **The window as a whole does not scroll** (`body { overflow: hidden }`). Some
  elements are in `body` next to `#app`, for example the palette and menus. If
  the window scrolled, they would move the header and the status bar.
- **Window messages go to the status bar, not to modal dialogs.** There is one
  entry point (`setStatus`). A sync error stays visible in the sync segment
  until the next successful attempt. A modal dialog would show it one time and
  then disappear.
- **Settings are a separate window, not a section of the main window.** You see
  them next to the item that you configure. When you close them, nothing moves
  in your work. The cost: Tauri tests cannot check the second window, because
  the mock runtime does not create windows. Unit tests cover the commands, and
  `ui:mock` checks the window itself.
- **Settings are in a file, and `localStorage` holds a copy.** There are two
  windows. The second webview has its own `localStorage`, and it does not
  report changes.

  The source of truth is now `settings.json`. A command changes
  it, and an event tells the windows about the change. The copy stays for the
  language. `i18n` needs it synchronously, at the first moment of the load. If
  not, the window would build the labels in one language and then draw them
  again in a different one.
- **User keys are a separate file with only the changes.** In `settings.json`
  one bad key would make the whole file broken and reset all settings. A full
  copy of the keys would freeze the defaults: a new action would get no key.
  The file is global, not per vault: keys are a habit of the person, and a
  vault from someone else must not move ⌘S.
- **The S3 fields are in the settings with the secret.** A form in the main
  window would be a second place for the same data. The secret goes to the
  keychain, and the window never reads it again. An empty field means "keep the
  previous
  value".
- **The settings form reads the action from the button, not from
  `returnValue`.** The `close` event of a `<dialog>` does not get to the
  listeners in every webview. In the test window it does not come at all, and
  the window silently did not save the configuration. `submit` is a usual event,
  and
  `event.submitter` tells which button you pressed.
- **The window counts words and reading time, not the core.** The number
  changes while you type. A call to Rust on each key press is not worth it. The
  word count is a regular expression over the editor text, with a debounce. In
  the terminal, `kknow stats` prints the same data, and there the core counts.
- **The window computes the note outline, not the core.** The editor already
  has the Markdown syntax tree, also for unsaved edits. The core would need
  the full text on each palette open and would parse it again. The CLI has
  no outline, so the core needs no new API.
- **Reveal in Finder is our own command, not a plugin.** `tauri-plugin-opener`
  would add an npm package and permissions for one action. Instead,
  `reveal_note` calls the system `open -R` (and `explorer`/`xdg-open` on other
  platforms). The core computes the path, and the frontend sends only the `id`.
  Thus this command cannot open a random file.
- **Icons are our own file of paths, not a library.** There are about fifteen
  icons, all in one style. A package would add a dependency tree to the build
  with no reason. Also, `currentColor` gives theme support at no cost.
- **The interface language does not come from the system.** The app was first
  in Russian. On an English macOS, `navigator.language` would silently switch
  the window to a translation that nobody asked for. The selection is explicit,
  and Russian is the default. Automatic detection is one line of code. We will
  add it when there are more than two complete translations.
- **A language change loads the windows again.** The code puts labels into the
  header when it builds it as a string. Labels are also in the `placeholder`
  and `title` of fields, and in the CodeMirror configuration.
  `EditorState.phrases` gets its value when the editor starts.

  A rebuild of all
  of this would be a separate redraw layer for an action that you do one time.
  A reload is more honest and cannot become different from the markup. The
  window saves a pending edit before the reload.
- **Error messages do not go through the dictionary.** They come from the core
  as strings, and the CLI uses the same strings. A translation would need error
  codes and a dictionary in Rust too. We postponed this on purpose. The window
  shows such a string as it is.
- **Commands are in the app settings, not in the notes folder.** This is the
  only exception to "the configuration is next to the item that it applies to".
  The reason is security.
  - A theme from a different person's folder can colour the window, and even
    then kknow validates its values.
  - A command from a different person's folder would run with the privileges
    of the app. The folder comes through sync, from a different computer or from
    a shared folder.
  - An open of an unknown folder must not mean "run the text in it".
  - A command itself tells that it belongs to a specific vault, with the
    `vaults` field.
- **The target path comes as an environment variable, not as text in the
  script.** Text substitution would permit command injection. A file name can
  contain `"; rm -rf ~; #`, and file names come from a different person's
  folder and from sync. A variable goes to the process without command-line
  parsing. Whatever it holds stays a value. A test checks this.
- **kknow checks the scope also on run, not only when it shows the menu.** If
  not, `run_command` with a foreign name in its arguments would bypass
  `targets`, `vaults` and `match`. These fields are the only limits on a
  command.
- **A run does not hold the vault lock.** kknow computes only the path under the
  lock. The external program runs as long as it needs to. An upload to the
  cloud that takes one minute must not delay the autosave of a note.

  The sync
  has the parts "plan — network — write" for the same reason. In Tauri this
  needs `#[tauri::command(async)]`. Without it, the command would run on the
  main thread, and the window would stop responding.
- **The TypeScript types of command results come from Rust.**
  `ui/src/bindings.ts` is generated with `ts-rs` by the test in
  `src-tauri/src/bindings.rs`, and `ui/src/api.ts` re-exports it. Before,
  `api.ts` repeated each struct by hand, and a renamed field gave the window a
  silent `undefined`. The mock imports the same types, so the compiler checks
  it too.
  - The same test writes `Commands`: a map from each command name in
    `tauri::generate_handler!` to `{ args; result }`. It reads the list from
    `lib.rs` and the signatures of the `#[tauri::command]` functions from the
    source with `syn` (a dev-dependency), and it takes the names of the types
    from `ts-rs`, so `ts(rename)` works. Before, `api.ts` called `invoke<T>`
    with a name string, and a renamed command or argument failed only at run
    time. Now `call` of `ui/src/command.ts` is the only caller of `invoke`
    outside the mock, and `tsc --noEmit` rejects a wrong name, a missing, extra
    or wrongly typed argument. `ui/src/command.check.ts` keeps lines with
    `@ts-expect-error` that prove it. A type that the generator cannot resolve
    fails the test and names the command. Tauri injects `State`, `AppHandle`
    and the like, so they are not arguments. `Request` marks a raw body.
  - The test fails when the file differs from the types. Write it again with
    `KKNOW_BLESS=1 cargo test -p kknow-desktop bindings`.
  - The crates have a `ts` feature, and only the dev-dependencies of
    `src-tauri` turn it on. The app binary has no `ts-rs`.
  - A field with `skip_serializing_if` needs `ts(optional)`: ts-rs does not
    read that serde attribute.
  - `api.ts` keeps by hand only what Rust does not have: `CommandTarget` (the
    command takes separate arguments) and `NoteView`, which joins a vault note
    and a standalone file.
- **An error goes to the window as a code, not as a text.** The core writes
  its errors in English, because the CLI and the MCP server print them as
  they are, and English is the language that every user and agent can read.
  The window has two languages, so a command fails with `{ code, params, message }`
  (`src-tauri/src/errors.rs`), and `describeError` (`ui/src/i18n.ts`) shows
  the `error.<code>` text from `locales/`. The English `message` is the
  fallback for a code without a text.
  - The map from the error types to codes lives in `src-tauri`, not in the
    crates: the codes are a contract with the window.
  - A test reads `errors.rs` and checks that each code has a text in each
    locale file. The mock (`ui/src/mock/core.ts`) fails with the same shape.
  - The `detail` value comes from the OS or a library (an I/O error, an S3
    reply). It stays in the language of its source.
- **Almost all commands are `#[tauri::command(async)]`.** A sync command runs
  on the main thread, so a slow disk, a lazy vault open or the network freezes
  the window. Only getters of memory stay sync (`list_vaults`,
  `get_settings` and a few more). The test
  `only_memory_getters_are_sync_commands` (`src-tauri/src/lib.rs`) reads the
  sources and fails on a new sync command that is not in its list.
- **On timeout kknow kills the whole group, not the process.**
  `sh -c 'work'` almost always runs the work as a separate process. If kknow
  killed only the shell, the work would stay alive and keep the pipe open. The
  wait for output would then continue for exactly the time that we tried to
  limit. The cost was the `libc` crate and one `unsafe` for `killpg`. The
  standard library has no process groups.

  Windows has no process groups at all, so a **job object** plays the part:
  the child joins it right after the start, a grandchild is born into it, and
  `TerminateJobObject` ends them all. This is why `kknow-run` has
  `windows-sys`. Without it the Windows run of a stopped `sleep 30` waited all
  30 seconds — the shell died, and `sleep` kept the pipe.
- **After the end of the process, the readers stop on silence, not on EOF.**
  The kill does not reach a process outside the group, and such a process can
  hold the write end of the pipe: a daemon that the command started in its own
  group, or, on macOS, a process that another thread started while std was
  between `pipe()` and `FD_CLOEXEC` (macOS has no `pipe2`). A wait for EOF
  then lasts as long as that process lives; on CI a stopped `sleep 30` once
  took all 30 seconds. So each reader asks its pipe before it reads: `poll` on
  unix, `PeekNamedPipe` on Windows. After the end, it reads while data comes
  and stops after 0.5 s of silence (`DRAIN`) or 5 s in all (`DRAIN_LIMIT`).
  Data that is already in the pipe still comes.
- **A broken commands file stays in its place.** kknow renames a vault registry
  with content that it cannot read to `.broken`. The app writes that file, and
  you lose nothing there. A person writes the commands file. It would be rude
  to remove their edit because of a missing bracket. kknow returns an error,
  and the file stays where it was.
- **Our own pattern matcher instead of `globset`.** The language is small (`*`,
  `?`, `**`), and we want to see the behaviour in tests next to the code. This
  is
  the same reason as for our own icons.
- **A command parameter is in the note, not in the manifest.** For
  `wiki-publish replace <id> <file>`, each file has a different page number.
  - In `commands.json`, this would need one command for each page.
  - A separate list would be a second registry. It would become different from
    the notes after the first rename.
  - The metadata of a note is the correct place for such data. It moves with
    the file, and you can see it in the editor.

  Thus the parameter comes as variables, and `requires` also decides where the
  menu item shows.
- **kknow reads metadata also from a comment, not only from frontmatter.**
  Frontmatter has a cost: everyone who opens the file outside kknow sees it. A
  `readme.md` in a repository would show the block on GitHub. A publish to
  Confluence would copy it onto the page.

  Thus a service line would appear
  where nobody wants it. Nobody sees `<!-- confluence: … -->`. kknow removes
  raw HTML from the preview, and other Markdown viewers do not render comments
  by definition.
- **Our own code parses the metadata, not a YAML library.** Notes have only flat
  `key: value` pairs. Nested mappings cannot go into an environment variable
  anyway. As before, we postponed full YAML parsing on purpose.
- **kknow reads the shell profile only on request.** It takes time. It also
  prints its own output into the same stream that kknow shows as the command
  output. During tests, `fish` complained about a missing `.cargo/env.fish`
  directly in the report. Thus `login` is off by default, and the template uses
  `fish`, which does not need it.

### No comments

Rust, TypeScript and CSS files have no comments, doc comments included. Two
tests enforce the rule, so a comment fails the build in CI:

- `tools/no-comments` (a workspace member, so `cargo test --workspace` runs
  it) scans every `.rs` and `.css` file with a small lexer. The lexer knows
  strings, raw strings, char literals and lifetimes, so `"http://"` or `'/'`
  is not a comment.
- `ui/tests/no-comments.test.ts` (part of `pnpm ui:test`) scans the
  TypeScript of `ui/` and `site/.vitepress/`. It reads comments from the
  TypeScript parser, because a regular expression literal such as `/\/\//`
  cannot be told from a comment without a parser. It keeps compiler
  directives: `// @ts-expect-error`, `// @ts-ignore`, `/// <reference ...>`
  and `/* @vite-ignore */`.

`pnpm comments:strip` removes all comments with the same two scanners. It
also removes the blank line that a removed comment leaves.

Some text that looks like documentation is data:

- The CLI help comes from `#[command(about = ..., long_about = ...)]` and
  `#[arg(help = ..., long_help = ...)]`. Clap does not read doc comments
  any more.
- `ui/src/bindings.ts` is generated without a header. The
  `bindings_match_the_rust_types` test fails when the file is out of date
  (`KKNOW_BLESS=1 cargo test -p kknow-desktop bindings` writes it again).

## Commands

Run everything **from the repository root**. `tauri` searches for
`src-tauri/tauri.conf.json` relative to the current directory.

```bash
pnpm install          # once; ui is included as a pnpm-workspace package
pnpm dev              # the app in development mode
pnpm ui:mock          # the interface in a browser without Tauri, on stubs
pnpm ui:e2e           # smoke tests of both windows on the stubs, in Chromium
pnpm ui:e2e:webkit    # the same in WebKit, the engine of the macOS window
pnpm build:app        # a ready kknow.app
pnpm install:app      # the same, installed into /Applications
pnpm build:msi        # on Windows: the MSI installer; there is no `app` bundle
```

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all
cargo run -p kknow-cli -- --vault testdata/vault stats
cargo run -p kknow-cli -- --vault testdata/vault themes
cargo run -p kknow-cli -- --vault testdata/vault sync --dry-run --bucket <name>
cargo run -p kknow-cli -- --vault testdata/vault commands --example
cargo run -p kknow-cli -- --vault testdata/vault run <command> <note>
```

The build puts the app into `target/release/bundle/macos/kknow.app`. The app
has no signature. Thus, at the first start from Finder, macOS asks you to
confirm (right-click → "Open").

`pnpm install:app` builds the app and installs it into `/Applications`
(`scripts/install-app.sh`). Without the installation, `open -a kknow ~/notes`,
"Open With" and Spotlight do not work. LaunchServices knows only an installed
app, not a bundle in `target`.

The script stops the previous version, but only
the one that runs from the install directory. A development build is in a
different location, and the script does not touch it. You can give the
directory as an argument. The tests of the script use this, so they do not
touch the real `/Applications`.

## Environment pitfalls

- **The Tauri `setup` hook runs inside the event loop.** Tauri calls it on
  `RunEvent::Ready`, that is, after the app starts to get events. "Open folder
  in app" on a cold start comes before `Ready`. The handler then finds a state
  that `setup` did not fill yet. This bug was difficult to find:
  1. The folder went into an empty temporary registry.
  2. The write to disk silently did not occur, because the registry had no
     file path yet.
  3. Then `setup` overwrote everything with the data that it read from disk.

  There was no error and no result. Thus kknow prepares everything that does
  not need Tauri (the registry, settings, argument parsing) **before**
  `tauri::Builder`. `setup` keeps only the work that needs the window.
- **The `.dmg` builds only from your own terminal.** The `bundle_dmg.sh` script
  styles the image window through Finder and AppleScript. Without permission to
  control Finder, it fails. Thus `pnpm build:app` builds only the `.app`. Run
  the full `pnpm build` (with `.dmg`) by hand.
- **macOS canonicalizes paths.** `/var/folders` is a symlink to
  `/private/var`, and notify returns resolved paths. You must canonicalize the
  root of the watcher. If not, no path will match. The duplicate check in the
  vault registry also depends on this.
- **The FSEvents subscription is not instant.** Tests need a pause between the
  watcher start and the first file write. If not, you see a race, not the
  behaviour of the code.
- **pnpm 11 does not read `pnpm.onlyBuiltDependencies` from package.json.** The
  settings are now in `pnpm-workspace.yaml`. The current key is `allowBuilds`.
- **The Russian stemmer does not restore the fleeting vowel.** «заметок» and
  «заметки» are different words for the search. Lemmatization is a separate
  task.
- **The keychain asks for permission from a build without a signature.** macOS
  gives the right to an entry to the binary that created it. Each build makes a
  new binary. In dev mode, the window asks for access to its own key. "Always
  Allow" applies until the next build. macOS asks for each storage address, so
  now it asks several times.
- **In tests, secrets are in memory.** Under `cfg(test)`, kknow uses a
  different `secrets::imp`. If not, `cargo test` would ask the person who runs
  it for permission and leave entries in their keychain.
- **Tests give the commands file from outside.** kknow puts the path to
  `commands.json` into `AppState` at startup. The command does not search for it
  in the settings. If not, `cargo test` would read the file of the person who
  runs it. The result would then depend on their scripts. This is the same
  reason as for the keychain.
- **A killed shell does not stop its children.** `child.kill()` sends a signal
  to one process. A `sleep` that this shell started stays alive and keeps the
  pipe open. We found this because a test with a one-second timeout ran for
  thirty seconds. That is exactly the time that the child slept.
- **Tauri tests cannot check the second window.** The mock runtime does not
  create windows. Unit tests cover the commands, and `ui:mock` checks the
  window itself.

## How to verify your work

The project has about 230 tests, and they cover all layers:

- parsing and the graph;
- Tauri commands on the mock runtime;
- an end-to-end test "file edit → watcher → search and graph";
- sync of two devices through the in-memory provider and through a folder;
- parsing and validation of themes;
- the vault registry and separate locks;
- commands with their variables, timeout and output truncation.

Tests do not use the network or the keychain. They use an in-memory provider
instead of S3, secrets in process memory, and the commands file in a temp
directory. Thus `cargo test` asks for nothing and leaves nothing. It does start
processes, but only `sh` with its own scripts in temp folders.

Tests against real S3 have the `#[ignore]` mark, so `cargo test` needs nothing.
To run them:

```bash
docker compose up -d
cargo test -p kknow-sync --test minio -- --ignored
```

After changes, run `cargo test --workspace` and
`cargo clippy --workspace --all-targets -- -D warnings`. Check the UI behaviour
in `pnpm ui:mock`. There the interface runs on stubs and does not need a built
app.

`pnpm ui:e2e` runs the smoke tests in `ui/e2e/`: Playwright starts the same
stubs on port 1430 and walks the main user paths through the DOM (edit and
save, history, tree edits and the trash, vaults, the palette, sync, files,
modes, the settings window). The tests find elements by markup ids and by the
strings of `locales/ru.json`, not by functions of the window code, so they stay valid
when the window code moves between modules. Each test gets a fresh page, and
thus a fresh copy of the stubs.

`tools/no-comments` and `ui/tests/no-comments.test.ts` fail on any comment in
the code ("No comments" gives the reasons).

`ui/tests/source-guards.test.ts` (part of `pnpm ui:test`) checks the layout of
the code, not its behaviour. It fails on an import cycle in `ui/src`, on a
store setter outside its owner, on a file with more than 800 lines, and on a
module-level `let` in `main.ts`. "Window code" gives the reasons.

The stub of the core is in `ui/src/mock/`. `core.ts` keeps `invoke`,
`Channel` and the dispatch. The handlers are in modules by domain (`vaults`,
`locks`, `notes`, `trash`, `proposals`, `settings`, `runs`, `sync`, `git`,
`files`). Each module exports an object `satisfies Handlers` of
`handlers.ts`, which types every handler from `Commands`: an unknown command or
a wrong argument fails `tsc`. The stub does not need to implement all
commands. Shared state is in `store.ts` (`session` holds the values that change)
and in `views.ts`. The modules do not import each other in a cycle.

The window checks "is this still the same note" after an `await` with a ticket
of `state.ts`. `state.noteTicket()` stores the vault ID and the note ID when the
wait starts, and `isCurrent()` is true only when both are unchanged. A note ID
is unique only in one vault, so a check of the note ID alone could apply the
result of one vault to a note with the same name in another vault.
`state.isOpen(vaultId, noteId)` is for code that already has both IDs. A guard
test rejects a bare `state.note?.id ===` in `ui/src`.

The lookup of a translation (plural form, fallback dictionary, `{{ name }}`) is
in `ui/src/translate.ts` without `import.meta`, DOM or `localStorage`. The app
(`i18n.ts`) and the e2e helpers (`e2e/window.ts`) use it, so a text in a test
is the text of the app. `sessionStorage` `kknow:mock:fail` with
`{"command", "code"}` makes one stub command fail with a coded error.

Two stub features exist for these tests. Events that the stub commands send
(now only `settings-changed`) go to every tab through a `BroadcastChannel`, as
`app.emit` sends them to every window: the settings window is another tab in
the browser. And `kknow:mock:sync` in `sessionStorage` sets up sync before the
page loads, because the settings tab has its own copy of the stubs.
