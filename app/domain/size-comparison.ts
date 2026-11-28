import { hasArtwork } from "./library-availability.ts";
import type { SessionPlanLibraryItem, SessionExercise } from "./session-compilation.ts";

export const sizes = ["size:large", "size:small"] as const;
export type SizeAnswer = typeof sizes[number];

export function sizeLabel(id: string) {
  if (id === "size:large") return "Grande";
  if (id === "size:small") return "Piccolo";
}

export function sizeInstruction(target: SizeAnswer) {
  return target === "size:large" ? "Tocca il più grande" : "Tocca il più piccolo";
}

export function sizeCandidates<T extends SessionPlanLibraryItem & { deleted?: boolean }>(library: T[], config: Pick<SessionExercise, "recognitionItemIds" | "recognitionCategories"> = {}) {
  const { recognitionItemIds: ids, recognitionCategories: categories } = config;
  return library.filter(item => !item.deleted && !item.categorySymbolOnly && item.contentKind !== "sentence" && hasArtwork(item)
    && (!ids?.length || ids.includes(item.id)) && (!categories?.length || categories.includes(item.category)));
}
