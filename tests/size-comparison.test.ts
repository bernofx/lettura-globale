import test from "node:test";
import assert from "node:assert/strict";
import { compileSessionPlan, type SessionExercise } from "../app/domain/session-compilation.ts";
import { validateSharedExercises } from "../app/domain/shared-preview-validation.ts";
import { sizeCandidates, sizes } from "../app/domain/size-comparison.ts";
import { buildSessionHistoryItems } from "../app/domain/session-history.ts";
import { progressAttemptLookup } from "../app/domain/progress-data.ts";
import { buildProgressCsv } from "../app/domain/progress-csv.ts";

const model: SessionExercise = { id: "model", kind: "size-comparison", title: "Grande e Piccolo", rounds: 7, optionIds: [], updatedAt: "" };
const words = ["pera", "banana", "girasole"].map((word, i) => ({ id: String(i), word, category: i === 2 ? "Natura" : "Cibi", emoji: "●" }));
const library = [...words, { ...words[0], id: "symbol", categorySymbolOnly: true }, { ...words[0], id: "scene", contentKind: "sentence" as const },
  { ...words[0], id: "deleted", deleted: true }, { ...words[0], id: "blank", emoji: "" }];
const compile = (config: Partial<SessionExercise>) => compileSessionPlan([{ ...model, ...config }], library, { articleFor: () => null, random: () => .28 });

test("grandezze: immagini idonee, tutte o filtrate, cicli completi e due consegne bilanciate", () => {
  assert.deepEqual(sizeCandidates(library), words);
  const plan = compile({});
  assert.equal(plan.length, 7);
  for (const i of [0,3]) assert.equal(new Set(plan.slice(i,i+3).map(t => t.promptId)).size, 3);
  assert.ok([3,4].includes(plan.filter(t => t.sizeTarget === sizes[0]).length));
  for (const turn of plan) assert.deepEqual([...turn.optionIds].sort(), [...sizes]);
  for (const turn of compile({ recognitionCategories: ["Natura"] })) assert.equal(turn.promptId, "2");
  for (const turn of compile({ recognitionItemIds: ["0"] })) assert.equal(turn.promptId, "0");
  assert.equal(compile({ recognitionItemIds: ["deleted"] }).length, 0);
  assert.equal(validateSharedExercises([model], library), null);
  assert.equal(validateSharedExercises([{ ...model, recognitionCategories: ["Vuota"] }], library)?.code, "empty_exercise");
});

test("lo storico conserva la consegna del singolo turno, le posizioni e la correzione; il CSV misura la grandezza", () => {
  const plan = compile({ recognitionItemIds: ["2"], rounds: 2 });
  const first = plan[0];
  const answers = [sizes.find(id => id !== first.sizeTarget)!, first.sizeTarget!];
  const attempts = answers.map((answerId, i) => ({
    id: String(i), exerciseId: model.id, sessionId: "run", sessionItemId: "run:" + first.id + ":0", wordId: first.promptId,
    optionIds: first.optionIds, answerId, correct: i === 1, firstAttempt: i === 0, mode: "test" as const, createdAt: "2026-11-01",
  }));
  const [entry] = buildSessionHistoryItems("run", plan, attempts, [], words.map(item => ({ ...item, itemId: item.id })));
  assert.match(entry.target!.word, new RegExp(first.sizeTarget === "size:small" ? "più piccolo" : "più grande"));
  assert.deepEqual(entry.options.map(o => o.word), first.optionIds.map(id => id === "size:large" ? "Grande" : "Piccolo"));
  assert.equal(entry.firstCorrect, false);
  assert.deepEqual(entry.responses.map(r => r.correct), [false, true]);
  assert.equal(progressAttemptLookup([], [])(attempts[0]).wordId, undefined);
  const csv = buildProgressCsv(attempts);
  assert.match(csv, /"Competenza";"Tutte";"Grande e Piccolo";"1";"0"/);
  assert.doesNotMatch(csv, /"Parola";"girasole"/);
});
