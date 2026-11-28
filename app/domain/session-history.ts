import type { SessionActivity } from "./session-compilation";
import { fingerCard } from "./finger-counting.ts";
import { sizeLabel, sizeInstruction, type SizeAnswer } from "./size-comparison.ts";
import type { AttemptEvent, HelpEventRecord, SessionMode } from "./session-events";
import { quantityAnswerLabel } from "./quantity-exercise.ts";

export type HistoryImageSnapshot = {
  itemId?: string;
  word: string;
  category: string;
  emoji?: string;
  image?: string;
  imageKey?: string;
  remoteImageId?: string;
};

export type SessionHistoryResponse = {
  answerId: string;
  label: string;
  correct: boolean;
  firstAttempt: boolean;
  createdAt: string;
};

export type SessionHistoryItem = {
  id: string;
  exerciseId: string;
  exerciseTitle: string;
  kind: SessionActivity;
  presentation?: "images" | "words";
  target?: HistoryImageSnapshot;
  options: HistoryImageSnapshot[];
  responses: SessionHistoryResponse[];
  helpLabels: string[];
  firstCorrect: boolean;
  quantityErrorless?: boolean;
};

export type SessionHistoryRecord = {
  id: string;
  childId: string;
  therapistId: string;
  title: string;
  source: "sequence" | "quick";
  mode: SessionMode;
  presentation: "images" | "words" | "mixed";
  startedAt: string;
  completedAt: string;
  comment: string;
  items: SessionHistoryItem[];
  deletedAt?: string;
};

export function historyItemUsesArtwork(item: Pick<SessionHistoryItem, "kind" | "presentation">) {
  return item.kind === "size-comparison" || item.kind === "articles" || item.kind === "naming" || item.kind === "sentence-matching" || (item.kind === "recognition" && item.presentation !== "words");
}

type HistoryExercise = {
  id: string;
  sourceExerciseId?: string;
  title: string;
  kind?: SessionHistoryItem["kind"];
  presentation?: "images" | "words";
  sizeTarget?: SizeAnswer;
  promptId?: string;
  optionIds: string[];
};

type HistoryLibraryItem = HistoryImageSnapshot & { image?: string };

function snapshotImage(item?: HistoryLibraryItem): HistoryImageSnapshot | undefined {
  if (!item) return undefined;
  return {
    itemId: item.itemId,
    word: item.word,
    category: item.category,
    emoji: item.emoji,
    image: item.image?.startsWith("data:") ? undefined : item.image,
    imageKey: item.imageKey,
    remoteImageId: item.remoteImageId,
  };
}

export function buildSessionHistoryItems(
  sessionId: string,
  plan: HistoryExercise[],
  attempts: AttemptEvent[],
  helps: HelpEventRecord[],
  library: HistoryLibraryItem[],
): SessionHistoryItem[] {
  const itemMap = new Map(library.map((item) => [item.itemId, item]));
  const exerciseMap = new Map<string, HistoryExercise>();
  plan.forEach((exercise) => {
    exerciseMap.set(exercise.id, exercise);
    exerciseMap.set(exercise.sourceExerciseId ?? exercise.id, exercise);
  });
  const turnsByItemId = new Map(plan.map((turn, index) => [`${sessionId}:${turn.id}:${index}`, turn]));
  const sessionAttempts = attempts.filter((attempt) => attempt.sessionId === sessionId);
  const groups = new Map<string, AttemptEvent[]>();
  sessionAttempts.forEach((attempt) => {
    const key = attempt.sessionItemId ?? attempt.id;
    groups.set(key, [...(groups.get(key) ?? []), attempt]);
  });

  return [...groups.entries()].map(([id, responses]) => {
    const first = responses[0];
    const exercise = turnsByItemId.get(id) ?? exerciseMap.get(first.exerciseId);
    const targetId = first.wordId ?? exercise?.promptId;
    const itemHelps = helps.filter((help) => help.sessionId === sessionId && (
      help.sessionItemId === first.sessionItemId || (!first.sessionItemId && help.exerciseId === first.exerciseId && help.wordId === targetId)
    ));
    const optionIds = first.optionIds?.length ? first.optionIds : exercise?.optionIds?.length ? exercise.optionIds : targetId ? [targetId] : [];
    const image = snapshotImage(targetId ? itemMap.get(targetId) : undefined);
    const sizeTarget = exercise?.kind === "size-comparison" ? exercise.sizeTarget : undefined;
    const handTarget = exercise?.kind === "finger-counting" ? fingerCard(targetId) : undefined;
    const handOptions = handTarget && optionIds.flatMap(id => {
      const card = fingerCard(id);
      return card ? [{ word: card.label, category: "Numeri", image: card.image }] : [];
    });
    return {
      id,
      exerciseId: first.exerciseId,
      exerciseTitle: exercise?.title ?? "Esercizio archiviato",
      kind: exercise?.kind ?? "recognition",
      presentation: exercise?.presentation,
      quantityErrorless: first.quantityErrorless || undefined,
      target: handTarget ? { word: handTarget.digit, category: "Numeri" } : sizeTarget && image ? { ...image, word: `${sizeInstruction(sizeTarget)} · ${image.word}` } : image,
      options: handOptions ?? (sizeTarget && image ? optionIds.map(id => ({ ...image, word: sizeLabel(id) ?? id })) : optionIds.map((optionId) => snapshotImage(itemMap.get(optionId))).filter((item): item is HistoryImageSnapshot => Boolean(item))),
      responses: responses.map((attempt) => ({
        answerId: attempt.answerId,
        label: fingerCard(attempt.answerId)?.label ?? sizeLabel(attempt.answerId) ?? itemMap.get(attempt.answerId)?.word ?? quantityAnswerLabel(attempt.answerId) ?? attempt.answerId,
        correct: attempt.correct,
        firstAttempt: attempt.firstAttempt,
        createdAt: attempt.createdAt,
      })),
      helpLabels: itemHelps.map((help) => help.label),
      firstCorrect: Boolean(responses.find((attempt) => attempt.firstAttempt)?.correct),
    };
  }).sort((a, b) => (a.responses[0]?.createdAt ?? "").localeCompare(b.responses[0]?.createdAt ?? ""));
}
