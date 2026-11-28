import { matchesSyllableFilter, type SyllableFilter } from "./syllabification.ts";
import { isWordCategoryContent } from "./word-category-content.ts";

export type QuickCandidate = {
  categorySymbolOnly?: boolean;
  id: string;
  category: string;
  syllableCount?: number;
  contentKind?: "word" | "sentence";
  phraseStructure?: string;
};

export type QuickFilterConfig = {
  activity: "recognition" | "articles" | "word-categories" | "naming" | "number-quantity" | "sentence-matching" | "size-comparison";
  selection: "all" | "categories" | "items";
  categoryNames: string[];
  itemIds: string[];
  distractorCount?: 1 | 2 | 3 | 4;
  sentenceOptionCount?: 2 | 4;
  recognitionSyllables?: SyllableFilter;
};

export function filterQuickCandidates<T extends QuickCandidate>(candidates: T[], config: QuickFilterConfig) {
  const allowedIds = config.selection === "items" ? new Set(config.itemIds) : null;
  const allowedCategories = config.selection === "categories" || config.activity === "word-categories" ? new Set(config.categoryNames) : null;
  // Sentence scenes belong to “Abbina la frase”: in “Trova la parola” they are
  // used only when the adult picks them explicitly.
  const excludeSentences = config.activity === "size-comparison" || (config.activity === "recognition" && config.selection !== "items");
  return candidates.filter((item) => !item.categorySymbolOnly && (!excludeSentences || item.contentKind !== "sentence") && (config.activity !== "word-categories" || isWordCategoryContent(item)) && (!allowedIds || allowedIds.has(item.id)) && (!allowedCategories || allowedCategories.has(item.category)) && (config.activity !== "recognition" || matchesSyllableFilter(item, config.recognitionSyllables)));
}

export function quickStartIsValid(config: QuickFilterConfig, candidateCount: number) {
  if (config.activity === "number-quantity") return true;
  if (config.activity === "recognition") return candidateCount >= (config.distractorCount ?? 3) + 1;
  if (config.activity === "sentence-matching") return candidateCount >= (config.sentenceOptionCount ?? 2);
  if (config.activity === "articles") return candidateCount >= 1;
  if (config.activity === "naming" || config.activity === "size-comparison") return candidateCount >= 1;
  return config.categoryNames.length >= 2 && config.categoryNames.length <= 4 && candidateCount >= 1;
}
