import { api, type NoteLabel, type SidebarDensity, type Theme } from "../api";
import { themeName, themeProblemText } from "../core-text";
import { describeError, t } from "../i18n";
import { heading, row, select } from "./controls";
import { patch, state, view } from "./state";
import { showError } from "./errors";
import { iconGrid } from "./icon-grid";

export async function renderAppearance(): Promise<void> {
  const page = document.createElement("div");
  page.className = "settings-page";
  page.append(heading(t("settings.section.appearance")));
  view.body.replaceChildren(page);

  let themes: Theme[] = [];
  let problems: string[] = [];
  try {
    const set = await api.listThemes();
    themes = set.themes;
    problems = set.problems.map(themeProblemText);
  } catch (error) {
    problems = [describeError(error)];
  }

  const options = [
    { value: "light", label: t("theme.light") },
    { value: "dark", label: t("theme.dark") },
    ...themes.map((theme) => ({ value: theme.id, label: themeName(theme) })),
  ];

  page.append(
    row(
      t("settings.appearance.theme"),
      select(options, state.settings!.theme, (value) => void patch({ theme: value })),
      t("settings.appearance.theme.detail"),
    ),
  );

  page.append(
    row(
      t("settings.appearance.appIcon"),
      iconGrid(state.settings!.appIcon, (icon) => void patch({ appIcon: icon })),
      t("settings.appearance.appIcon.detail"),
    ),
  );

  page.append(
    row(
      t("settings.appearance.noteLabel"),
      select(
        [
          { value: "title", label: t("settings.appearance.noteLabel.title") },
          { value: "file", label: t("settings.appearance.noteLabel.file") },
        ],
        state.settings!.noteLabel,
        (value) => void patch({ noteLabel: value as NoteLabel }),
      ),
      t("settings.appearance.noteLabel.detail"),
    ),
  );

  page.append(
    row(
      t("settings.appearance.density"),
      select(
        [
          { value: "compact", label: t("settings.appearance.density.compact") },
          { value: "normal", label: t("settings.appearance.density.normal") },
          { value: "comfortable", label: t("settings.appearance.density.comfortable") },
        ],
        state.settings!.sidebarDensity,
        (value) => void patch({ sidebarDensity: value as SidebarDensity }),
      ),
      t("settings.appearance.density.detail"),
    ),
  );

  const warnings = themes.flatMap((theme) => theme.warnings.map(themeProblemText));
  for (const problem of [...problems, ...warnings]) {
    const note = document.createElement("p");
    note.className = "settings-problem";
    note.textContent = problem;
    page.append(note);
  }

  const folder = document.createElement("button");
  folder.className = "ghost";
  folder.textContent = t("settings.appearance.folder.open");
  folder.onclick = () => void api.revealThemes().catch(showProblem);
  page.append(
    row(t("settings.appearance.folder"), folder, t("settings.appearance.folder.detail")),
  );

  page.append(heading(t("settings.appearance.themes")));
  if (themes.length === 0) {
    const empty = document.createElement("p");
    empty.className = "settings-row-detail";
    empty.textContent = t("settings.appearance.themes.none");
    page.append(empty);
  }
  for (const theme of themes) page.append(themeRow(theme));

  function showProblem(error: unknown): void {
    const note = document.createElement("p");
    note.className = "settings-problem";
    note.textContent = describeError(error);
    page.append(note);
  }
}

function themeRow(theme: Theme): HTMLElement {
  if (theme.source !== "vault") {
    const label = document.createElement("span");
    label.className = "settings-row-detail";
    label.textContent = t(
      theme.source === "global"
        ? "settings.appearance.source.global"
        : "settings.appearance.source.builtIn",
    );
    return row(themeName(theme), label);
  }

  const shared = theme.shadowsGlobal;
  const share = document.createElement("button");
  share.className = "ghost";
  share.textContent = t(shared ? "settings.appearance.update" : "settings.appearance.share");
  share.onclick = async () => {
    share.disabled = true;
    try {
      await api.shareTheme(theme.id);
      await renderAppearance();
    } catch (error) {
      share.disabled = false;
      share.title = describeError(error);
      showError(error);
    }
  };

  const source = t(shared ? "settings.appearance.source.both" : "settings.appearance.source.vault");
  const detail = t(shared ? "settings.appearance.update.detail" : "settings.appearance.share.detail");
  return row(`${themeName(theme)} · ${source}`, share, detail);
}
