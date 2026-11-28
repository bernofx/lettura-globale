import { shuffled } from "../../shared/utils";
import { sizeCandidates } from "../../domain/size-comparison";
import { env } from "cloudflare:workers";
import { mergeOfficialLibrary } from "../../shared/state-hydration";
import { readOfficialCatalog } from "../../server/official-catalog";
import type { BackendState, Exercise } from "../../shared/types";
import { snapshotCategorySymbols } from "../../domain/category-images";
import { and, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import { getDb } from "../../../db";
import { sharedLaunches, userStates } from "../../../db/schema";
import { getChatGPTUser } from "../../chatgpt-auth";
import { matchesSyllableFilter } from "../../domain/syllabification";
import { hasArtwork } from "../../domain/library-availability";
import { isWordCategoryContent, wordCategoryNames } from "../../domain/word-category-content";
import { sharedLaunchExpiresAt } from "../../domain/shared-launch-policy";
import { deduplicateLibraryPlaceholders } from "../../domain/library-deduplication";
import { remapExerciseReferences } from "../../domain/exercise-library-references";
import { validateSharedExercises } from "../../domain/shared-preview-validation";
import { publicExerciseSnapshot, shareableContent } from "../../domain/shared-launch-content";

type LaunchKind = "exercise" | "sequence";

export async function GET() {
  const user = await getChatGPTUser();
  if (!user) return Response.json({ error: "authentication_required" }, { status: 401 });
  const db = getDb();
  const row = (await db.select({ payload: userStates.payload }).from(userStates).where(eq(userStates.userId, user.userId)).limit(1))[0];
  if (!row) return Response.json({ links: [] });
  const content = shareableContent(JSON.parse(row.payload), user.adultProfileId);
  if (!content) return Response.json({ error: "adult_authentication_required" }, { status: 401 });
  const rows = await db.select({
    token: sharedLaunches.token,
    kind: sharedLaunches.kind,
    contentId: sharedLaunches.contentId,
    payload: sharedLaunches.payload,
    createdAt: sharedLaunches.createdAt,
    expiresAt: sharedLaunches.expiresAt,
  }).from(sharedLaunches).where(and(
    eq(sharedLaunches.ownerUserId, user.userId),
    isNull(sharedLaunches.revokedAt),
    gt(sharedLaunches.expiresAt, Date.now()),
  ));
  const visible = content.seesAllSequences ? rows : rows.filter(row => row.kind === "sequence"
    ? content.sequences.has(row.contentId) : content.exercises.has(row.contentId));
  return Response.json({ links: visible.map(({ payload, ...row }) => {
    let title = row.kind === "sequence" ? "Sequenza condivisa" : "Esercizio condiviso";
    try { title = String((JSON.parse(payload) as { title?: unknown }).title ?? title); } catch { /* keep the safe fallback */ }
    return { ...row, title };
  }).sort((left, right) => right.createdAt - left.createdAt) });
}

export async function POST(request: Request) {
  const user = await getChatGPTUser();
  if (!user) return Response.json({ error: "authentication_required" }, { status: 401 });

  let input: { kind?: LaunchKind; id?: string; revision?: number };
  try { input = await request.json(); } catch { return Response.json({ error: "invalid_json" }, { status: 400 }); }
  if ((input.kind !== "exercise" && input.kind !== "sequence") || (typeof input.id !== "string" || !input.id.trim())) return Response.json({ error: "invalid_launch" }, { status: 400 });
  if (input.revision !== undefined && (!Number.isSafeInteger(input.revision) || input.revision < 1)) return Response.json({ error: "invalid_revision" }, { status: 400 });

  const db = getDb();
  const row = (await db.select({ payload: userStates.payload, revision: userStates.revision }).from(userStates).where(eq(userStates.userId, user.userId)).limit(1))[0];
  if (!row) return Response.json({ error: "content_not_found" }, { status: 404 });
  if (input.revision !== undefined && input.revision !== row.revision) return Response.json({ error: "share_revision_conflict" }, { status: 409 });

  let state: BackendState;
  try { state = JSON.parse(row.payload) as BackendState; } catch { return Response.json({ error: "invalid_saved_state" }, { status: 500 }); }
  const content = shareableContent(state, user.adultProfileId);
  if (!content) return Response.json({ error: "adult_authentication_required" }, { status: 401 });
  let sequence;
  const selectedExercises: Exercise[] = [];
  if (input.kind === "sequence") {
    sequence = content.sequences.get(input.id);
    if (!sequence || sequence.deleted || !sequence.exerciseIds?.length) return Response.json({ error: "content_not_found" }, { status: 404 });
    for (const id of sequence.exerciseIds) {
      const exercise = content.exercises.get(id);
      if (!exercise || exercise.deleted || (exercise.sequenceId && exercise.sequenceId !== sequence.id)) {
        return Response.json({ error: "incomplete_exercise" }, { status: 422 });
      }
      selectedExercises.push(exercise);
    }
  } else {
    const exercise = content.exercises.get(input.id);
    const parent = exercise?.sequenceId ? content.sequences.get(exercise.sequenceId) : undefined;
    if (!exercise || exercise.deleted || (exercise.sequenceId && (parent?.deleted || !parent?.exerciseIds?.includes(exercise.id)))) {
      return Response.json({ error: "content_not_found" }, { status: 404 });
    }
    selectedExercises.push(exercise);
  }
  const official = env.DB ? await readOfficialCatalog(env.DB) : [];
  const library = mergeOfficialLibrary(state.library ?? [], official);
  const repaired = deduplicateLibraryPlaceholders(library);
  for (let index = 0; index < selectedExercises.length; index++) selectedExercises[index] = remapExerciseReferences(selectedExercises[index], repaired.replacements);
  const availableLibrary = repaired.items.filter((item) => !item.deleted);
  const availableById = new Map(availableLibrary.map((item) => [item.id, item]));
  const targetLibrary = availableLibrary.filter((item) => !item.categorySymbolOnly);
  const referencedIds = new Set<string>();
  for (const exercise of selectedExercises) {
    if (exercise.kind === "articles") exercise.articleItemIds?.forEach((id) => referencedIds.add(id));
    else if (exercise.kind === "word-categories") {
      exercise.categoryNames = wordCategoryNames(availableLibrary, exercise.categoryNames ?? []);
      if (exercise.categoryItemIds?.length) {
        exercise.categoryItemIds = exercise.categoryItemIds.filter((id) => !availableById.has(id) || isWordCategoryContent(availableById.get(id)!));
        if (!exercise.categoryItemIds.length) return Response.json({ error: "incomplete_exercise", exerciseId: exercise.id, reason: "empty_exercise" }, { status: 422 });
      }
      if (exercise.categoryShowSymbols) {
        const symbols = snapshotCategorySymbols(exercise.categoryNames, state.categorySymbols);
        exercise.categorySymbolIds = symbols;
        Object.values(symbols).forEach((id) => referencedIds.add(id));
      }
      if (exercise.categoryItemIds?.length) exercise.categoryItemIds.forEach((id) => referencedIds.add(id));
      else availableLibrary.filter((item) => isWordCategoryContent(item) && exercise.categoryNames?.includes(item.category)).forEach((item) => referencedIds.add(item.id));
    }
    else if (exercise.kind === "naming") {
      if (exercise.namingItemIds?.length) exercise.namingItemIds.forEach((id) => referencedIds.add(id));
      else targetLibrary.filter((item) => hasArtwork(item) && (!exercise.namingCategories?.length || exercise.namingCategories.includes(item.category ?? ""))).forEach((item) => { if (item.id) referencedIds.add(item.id); });
    }
    else if (exercise.kind === "size-comparison") {
      const pool = sizeCandidates(targetLibrary, exercise);
      if (!pool.length) return Response.json({ error: "incomplete_exercise", exerciseId: exercise.id, reason: "empty_exercise" }, { status: 422 });
      const ids = shuffled(pool.map(item => item.id)).slice(0, exercise.rounds ?? 6);
      exercise.recognitionItemIds = ids;
      ids.forEach(id => referencedIds.add(id));
    }
    else if (exercise.kind === "number-quantity" || exercise.kind === "finger-counting") {
      // These activities use bundled artwork.
    }
    else if (exercise.kind === "sentence-matching") {
      if (exercise.sentenceItemIds?.length) exercise.sentenceItemIds.forEach((id) => referencedIds.add(id));
      else targetLibrary.forEach((item) => { if (item.id && item.contentKind === "sentence") referencedIds.add(item.id); });
    }
    else if (exercise.recognitionMode === "random") {
      if (exercise.promptId) referencedIds.add(exercise.promptId);
      exercise.recognitionTargetIds?.forEach((id) => { if (typeof id === "string") referencedIds.add(id); });
      if (!exercise.promptId && exercise.recognitionItemIds?.length) exercise.recognitionItemIds.forEach((id) => referencedIds.add(id));
      else targetLibrary.filter((item) => (exercise.presentation === "words" || hasArtwork(item)) && (!exercise.recognitionCategories?.length || exercise.recognitionCategories.includes(item.category ?? "")) && matchesSyllableFilter(item, exercise.recognitionSyllables)).forEach((item) => { if (item.id) referencedIds.add(item.id); });
    } else {
      if (exercise.promptId) referencedIds.add(exercise.promptId);
      exercise.optionIds?.forEach((id) => referencedIds.add(id));
    }
  }

  const sharedLibrary = availableLibrary.filter((item) => item.id && referencedIds.has(item.id));
  const issue = validateSharedExercises(selectedExercises, sharedLibrary);
  if (issue) return Response.json({ error: "incomplete_exercise", exerciseId: issue.exerciseId, reason: issue.code }, { status: 422 });
  const token = crypto.randomUUID();
  const payload = JSON.stringify({
    schemaVersion: 1,
    kind: input.kind,
    title: sequence?.title ?? String(selectedExercises[0].title ?? "Anteprima esercizio"),
    exercises: selectedExercises.map(publicExerciseSnapshot),
    library: sharedLibrary,
  });
  const now = Date.now();
  // The media remain owned by the private library, so cleanup only removes the
  // obsolete public snapshot. Revoked rows are kept briefly for diagnostics.
  await db.delete(sharedLaunches).where(and(
    eq(sharedLaunches.ownerUserId, user.userId),
    or(lte(sharedLaunches.expiresAt, now), and(isNotNull(sharedLaunches.revokedAt), lte(sharedLaunches.revokedAt, now - 7 * 24 * 60 * 60 * 1000))),
  ));
  const expiresAt = sharedLaunchExpiresAt(now);
  await db.insert(sharedLaunches).values({ token, ownerUserId: user.userId, kind: input.kind, contentId: input.id, payload, expiresAt, revokedAt: null, createdAt: now, updatedAt: now });
  return Response.json({ token, expiresAt }, { status: 201 });
}
