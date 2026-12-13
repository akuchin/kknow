import variants from "../../../scripts/app-icons.json";
import type { AppIcon } from "../api";
import { t, type Key } from "../i18n";

const IDS = variants.map((variant) => variant.id as AppIcon);
const COLUMNS = 10;

let keepFocus = false;

export function iconGrid(current: AppIcon, onPick: (icon: AppIcon) => void): HTMLElement {
  const grid = document.createElement("div");
  grid.className = "icon-grid";
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", t("settings.appearance.appIcon"));

  const buttons = IDS.map((id) => iconButton(id, id === current));
  grid.append(...buttons);

  const select = (index: number): void => {
    keepFocus = true;
    onPick(IDS[index]);
  };
  const move = (to: number): void => {
    buttons[Math.min(Math.max(to, 0), IDS.length - 1)].focus();
  };

  buttons.forEach((button, index) => {
    button.onclick = () => select(index);
    button.onkeydown = (event) => {
      const steps: Record<string, number> = {
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
        ArrowUp: index - COLUMNS,
        ArrowDown: index + COLUMNS,
        Home: 0,
        End: IDS.length - 1,
      };
      if (event.key in steps) {
        event.preventDefault();
        move(steps[event.key]);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select(index);
      }
    };
  });

  if (keepFocus) {
    keepFocus = false;
    queueMicrotask(() => buttons[IDS.indexOf(current)]?.focus());
  }
  return grid;
}

function iconButton(id: AppIcon, selected: boolean): HTMLButtonElement {
  const name = t(`appIcon.${id}` as Key);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-choice";
  button.setAttribute("role", "radio");
  button.setAttribute("aria-checked", String(selected));
  button.setAttribute("aria-label", name);
  button.dataset.icon = id;
  button.title = name;
  button.tabIndex = selected ? 0 : -1;

  const image = document.createElement("img");
  image.src = `app-icons/${id}.png`;
  image.alt = "";
  button.append(image);
  return button;
}
