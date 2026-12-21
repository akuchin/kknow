import type { NoteView } from "../api";

export function breadcrumbParts(view: NoteView, vaultName: string | undefined): string[] {
  const slash = view.id.lastIndexOf("/");
  const folders = slash > 0 ? view.id.slice(0, slash).split("/") : [];
  if (view.file) return folders.slice(-1);
  return [vaultName, ...folders].filter((part): part is string => Boolean(part));
}
