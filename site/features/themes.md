# Themes and language

## Built-in themes

kknow has three built-in themes: **Paper**, **Gruvbox dark** and **Gruvbox
light**. A new install starts with Paper: warm paper colors, headings in the
text color, and the system font, as in Gruvbox. A saved choice stays as it
is. Select a theme in the gear menu in the status bar, or in
**Settings → Appearance**.

The light and dark base themes are always available. They need no theme file.

### The font of the notes

The variable `font-reading` sets the font of the note text in Read mode,
preview and live preview. A theme that does not set it uses `font-text`, so
the built-in themes do not set it. The app has the serif font Literata, so a
theme can set `"font-reading": "\"Literata\", serif"` and it works with no
network.

```json
{
  "name": "Georgia",
  "base": "light",
  "variables": { "font-reading": "Georgia, serif" }
}
```

All themes use the same note sizes: 18 px text, a column of up to 860 px, and
the same heading sizes in the preview and in the editor.

## Your own theme

A theme is a JSON file with values for the style variables. It is not a
stylesheet.

```json
{
  "name": "Sepia",
  "base": "light",
  "variables": { "bg": "#f6efe0", "text": "#3f3527", "accent": "#9c5b28" }
}
```

`base` selects the built-in theme to start from: `light` or `dark`. kknow
applies your variables on top of it, so you set only the colors you want to
change.

Put the file in one of two places:

| Place | Who sees the theme |
|---|---|
| `<vault>/.kknow/themes/<name>.json` | only this vault |
| the shared `themes/` folder | all vaults |

On macOS and Linux, the shared folder is `~/.config/kknow/themes/`, or
`$XDG_CONFIG_HOME/kknow/themes/`.
**Settings → Appearance** has a button that opens it. A vault theme has a
**Make shared** button that copies it there.

To change a built-in theme, put a file with its name (`paper.json`, `gruvbox.json`
or `gruvbox-light.json`) into the shared folder or into a vault.

## Safety

kknow accepts colors, font names and color functions. It rejects `url(…)` and
all other values that use the network. A theme can come from another person's
vault, and you have no reason to trust it.

A typo in a variable name does not break the theme. `kknow themes` reports it:

```bash
kknow --vault ~/notes themes
```

## App icon

Open **Settings → Appearance** and pick the color of the app icon from 20
variants: blue, orange, terracotta, tangerine, coral, burnt orange, teal,
violet, graphite, green, indigo night, sky, raspberry, pink, mustard, burgundy,
emerald, slate blue, sunset and ocean. The default is slate blue.

The glyph and the shape are the same in all variants. Only the background
color changes. The icon changes at once, with no restart. The app keeps the
choice in `settings.json`, so it is the same in every vault and with every
theme.

The Dock (macOS) and the taskbar and the window title (Windows, Linux) show
the icon that you pick. Finder, Launchpad, the Start menu and the `.exe` file
show the default slate blue icon, because the system reads it from the
installed app. Some Linux Wayland docks also show the installed icon.

## Interface language

The interface has two languages: Russian (the default) and English. Change it
in the gear menu or in **Settings → General**. kknow does not follow the system
language: you select it, and kknow keeps it.

The labels are in the `locales/` folder of the repository, one i18next JSON
file per language. To add a language:

1. Copy `locales/ru.json` to `locales/<code>.json` and translate it.
2. Add the code to `LOCALES` in `src-tauri/src/i18n.rs`.
3. Run `pnpm ui:test`. It checks that the file has all keys and placeholders.

The window also translates the messages of the core: errors, problems in
the themes, keys and commands files, and the names of the built-in themes and
commands. The CLI output is in English.

## Keyboard shortcuts

You can change any shortcut. See
[Keyboard shortcuts → Change a shortcut](/reference/shortcuts#change-a-shortcut).
