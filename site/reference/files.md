# Files and folders

kknow keeps data in two places: in each vault and in the app config directory.

## In each vault

```text
<vault>/
  *.md                  your notes (also .markdown and .mdown)
  attachments/          pasted and dropped images
  .kknow/
    sync.json           the snapshot of the last sync
    remote.json         the storage address, the conflict policy, the interval;
                        for git: the address and the sign-in
    bookmarks.json      bookmarks
    threads/*.json      threads of the comments for the agent
    proposals/*.json    edits that agents proposed
    lock.json           the key of locked notes, wrapped by the password and
                        by the recovery code; no secret in plain text
    themes/*.json       themes of this vault
    trash/<entry>/…     deleted notes and folders
```

A note can be a `.md`, `.markdown` or `.mdown` file. kknow keeps the extension
of each note: it saves, renames, copies and syncs the same file. A new note
gets `.md`. If two files have the same name with different extensions, for
example `a.md` and `a.markdown`, kknow uses `.md` first, then `.markdown`, then
`.mdown`. It does not change or delete the other file. The command-line tool
prints a warning for it.

kknow skips all hidden folders, for example `.git` and `.obsidian`. S3 and
folder sync copy only `bookmarks.json`, `lock.json`, `threads/` and
`proposals/` from `.kknow/`. See [What sync copies](/features/sync#what-sync-copies-from-kknow).

With git sync, kknow adds `.kknow/remote.json`, `.kknow/sync.json` and the
trash (`.kknow/trash/`) to `.git/info/exclude`. The rest of `.kknow/` goes into the repository.

`remote.json` has no secret key or token. The window keeps them in the system
keychain. For an encrypted storage, `remote.json` has `"encrypted": true`, and
the data key is in the keychain too.

A [locked note](/features/locked-notes) is a `.md` file with the same name.
Its text is ciphertext between `-----BEGIN KKNOW LOCKED NOTE-----` and
`-----END KKNOW LOCKED NOTE-----`.

## In an encrypted storage

```text
<storage>/
  e/<name>…             encrypted notes, shared files and the manifest
  .kknow/
    key.json            the data key, wrapped by the passphrase and by the
                        recovery code; no secret in plain text
    manifest.json       a stub that stops older versions of kknow
```

See [Encryption](/features/encryption).

## App config directory

| Platform | Path |
|---|---|
| macOS, Linux | `$XDG_CONFIG_HOME/kknow/`, or `~/.config/kknow/` |
| Windows | `%APPDATA%\kknow\` |

The window and the CLI share this directory.

An app that you start from the Dock does not see variables from your shell
config. On macOS, it sees `XDG_CONFIG_HOME` only if you set it with
`launchctl setenv XDG_CONFIG_HOME <path>`. Without it, the app uses
`~/.config/kknow/`.

| File | Content |
|---|---|
| `vaults.json` | the vault list: names, paths, colors, labels |
| `settings.json` | language, theme, app icon, sidebar density, editor settings, the path to git |
| `keybindings.json` | your changed shortcuts |
| `commands.json` | custom commands |
| `files.json` | standalone files |
| `mcp.json` | MCP server: on or off, the port, the token |
| `themes/*.json` | shared themes |

### Move kknow to a different computer

Copy the app config directory to the same place on the new computer. Vaults
are separate folders: copy them too, and the paths in `vaults.json` must match.
The S3 secret keys and the encryption keys are in the system keychain. They do
not move with the folder.

### Move from the old macOS folder

Older versions kept the config in
`~/Library/Application Support/dev.kknow.desktop/`. When the window or the CLI
starts, kknow moves this folder to `~/.config/kknow/` one time. If
`~/.config/kknow/` already exists, kknow uses it and does not change the old
folder. If the move fails, kknow prints the reason and starts with an empty
folder. Move the old folder by hand.

## Remove kknow completely

1. Remove the app.
2. Remove the app config directory.
3. Optional: remove the `.kknow/` folder from each vault.

Your notes stay as they are.

With Homebrew, `brew uninstall --zap --cask kknow` also removes the config
directory and the caches.
