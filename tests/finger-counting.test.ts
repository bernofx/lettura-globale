import test from "node:test";
import assert from "node:assert/strict";
import { compileSessionPlan, type SessionExercise } from "../app/domain/session-compilation.ts";
import { fingerCards, fingerCard } from "../app/domain/finger-counting.ts";
import { buildSessionHistoryItems } from "../app/domain/session-history.ts";
import { validateSharedExercises } from "../app/domain/shared-preview-validation.ts";
import { buildProgressCsv } from "../app/domain/progress-csv.ts";
import { remoteExerciseControls } from "../app/domain/remote-controller.ts";

const model: SessionExercise = { id: "model", kind: "finger-counting", title: "Numeri con le dita", rounds: 50, optionIds: [], updatedAt: "" };

test("ogni ciclo contiene le cinque cifre e ogni turno una sola risposta corretta, anche con quattro distrattori", () => {
  for (const distractorCount of [1, 2, 3, 4] as const) {
    const exercise = { ...model, distractorCount, autoPronounce: false };
    const plan = compileSessionPlan([exercise], [], { articleFor: () => null, random: () => 0.18 });
    assert.equal(plan.length, 50);
    for (let i = 0; i < plan.length; i++) {
      const turn = plan[i];
      assert.ok(turn.optionIds.includes(turn.promptId!));
      assert.equal(turn.optionIds.length, distractorCount + 1);
      assert.equal(new Set(turn.optionIds).size, distractorCount + 1);
      assert.ok(turn.optionIds.every(id => fingerCard(id)));
      assert.equal(turn.autoPronounce, false);
      if (i > 0) assert.notEqual(turn.promptId, plan[i - 1].promptId);
      if (i % 5 === 0) assert.deepEqual(plan.slice(i, i + 5).map(item => item.promptId).sort(), fingerCards.map(card => card.id));
    }
    assert.equal(validateSharedExercises([exercise], []), null);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
  }
  assert.equal(remoteExerciseControls(model.kind).shuffle, true);
});

test("lo storico e il CSV distinguono la cifra dal gesto selezionato anche senza più il modello", () => {
  const [turn] = compileSessionPlan([{ ...model, rounds: 1 }], [], { articleFor: () => null });
  const answers = [turn.optionIds.find(id => id !== turn.promptId)!, turn.promptId!];
  const attempts = answers.map((answerId, i) => ({
    id: String(i), sessionId: "session", sessionItemId: `session:${turn.id}:0`, exerciseId: model.id,
    wordId: turn.promptId, optionIds: turn.optionIds, answerId, correct: i === 1, firstAttempt: i === 0,
    mode: "test" as const, createdAt: "2026-11-01",
  }));
  const items = buildSessionHistoryItems("session", [turn], attempts, [], []);
  assert.equal(items[0].firstCorrect, false);
  assert.equal(items[0].target?.word, fingerCard(turn.promptId)?.digit);
  assert.deepEqual(items[0].options.map(option => option.image), turn.optionIds.map(id => fingerCard(id)!.image));
  const csv = buildProgressCsv(attempts, { histories: [{ id: "session", items }] });
  assert.ok(csv.includes(`"Competenza";"Tutte";"Numeri con le dita";"1";"0"`));
  assert.ok(csv.includes(`"Numeri con le dita";"${items[0].target?.word}";"${fingerCard(answers[0])!.label}";"No";"Sì"`));
  assert.ok(!csv.includes('"Parola";'));
});
