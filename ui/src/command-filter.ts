export type CommandGroup = "note" | "selection" | "general";

export interface Orderable {
  id: string;
  label: string;
  group: CommandGroup;
}

export const RECENT_COMMANDS_LIMIT = 5;

const GROUP_ORDER: CommandGroup[] = ["note", "selection", "general"];

const CONSECUTIVE_BONUS = 4;
const WORD_START_BONUS = 6;

function startsWord(text: string, index: number): boolean {
  return index === 0 || /[^\p{L}\p{N}]/u.test(text[index - 1]);
}

export function fuzzyScore(label: string, query: string): number | null {
  const text = label.toLowerCase();
  const wanted = query.toLowerCase().replace(/\s+/g, "");
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const letter of wanted) {
    const at = text.indexOf(letter, from);
    if (at < 0) return null;
    score += 1;
    if (at === previous + 1) score += CONSECUTIVE_BONUS;
    if (startsWord(text, at)) score += WORD_START_BONUS;
    previous = at;
    from = at + 1;
  }
  return score;
}

export function orderCommands<T extends Orderable>(
  commands: T[],
  query: string,
  recentIds: string[],
): { recent: T[]; rest: T[] } {
  const grouped = GROUP_ORDER.flatMap((group) => commands.filter((command) => command.group === group));

  if (query.trim()) {
    const scored = grouped.flatMap((command, index) => {
      const score = fuzzyScore(command.label, query);
      return score === null ? [] : [{ command, score, index }];
    });
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    return { recent: [], rest: scored.map((entry) => entry.command) };
  }

  const recent = recentIds
    .flatMap((id) => grouped.filter((command) => command.id === id))
    .slice(0, RECENT_COMMANDS_LIMIT);
  const shown = new Set(recent);
  return { recent, rest: grouped.filter((command) => !shown.has(command)) };
}

export function rememberCommand(recentIds: string[], id: string): string[] {
  return [id, ...recentIds.filter((each) => each !== id)].slice(0, RECENT_COMMANDS_LIMIT);
}

export function parseRecent(text: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string").slice(0, RECENT_COMMANDS_LIMIT)
      : [];
  } catch {
    return [];
  }
}
