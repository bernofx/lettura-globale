import { ExerciseChoices } from "../../shared/ui/exercise-choices";
import { useState } from "react";
import { NumericField } from "../../components/numeric-field";
import { exerciseSummary } from "../../domain/exercise-summary";
import type { Exercise } from "../../shared/types";
import { CheckLine } from "../../shared/ui/form-controls";
import { BuilderModal } from "./builder-modal";

type HandSettings = { distractorCount: 1 | 2 | 3 | 4; autoPronounce: boolean };

export function FingerCountingFields({ distractorCount, autoPronounce, onChange }: HandSettings & {
  onChange: (change: Partial<HandSettings>) => void;
}) {
  return <>
    <ExerciseChoices compact label="Numero di distrattori" selected={distractorCount}
      values={[[1, "1"], [2, "2"], [3, "3"], [4, "4"]] as const}
      onSelect={count => onChange({ distractorCount: count })} />
    <CheckLine checked={autoPronounce} onChange={checked => onChange({ autoPronounce: checked })}
      title="Pronuncia il numero" detail="Legge la cifra all’inizio del turno." />
  </>;
}

export function FingerCountingBuilder({ exercise, editNotice, onClose, onSave }: {
  exercise?: Exercise; editNotice?: string; onClose: () => void; onSave: (exercise: Exercise) => void;
}) {
  const [title, setTitle] = useState(exercise?.title ?? "");
  const [rounds, setRounds] = useState(exercise?.rounds ?? 6);
  const [settings, setSettings] = useState<HandSettings>({
    distractorCount: exercise?.distractorCount ?? 2, autoPronounce: exercise?.autoPronounce ?? true,
  });
  const draft: Exercise = { id: exercise?.id ?? "", kind: "finger-counting", title: title.trim() || "Numeri con le dita",
    rounds, ...settings, presentation: "images", optionIds: [], updatedAt: exercise?.updatedAt ?? "" };
  return <BuilderModal heading="Numeri con le dita" exercise={exercise} editNotice={editNotice} onClose={onClose} onSave={onSave}
    title={title} onTitleChange={setTitle} titlePlaceholder="Numeri con le dita" summary={exerciseSummary(draft, () => undefined)}
    build={() => ({ ...draft, id: draft.id || crypto.randomUUID(), updatedAt: new Date().toISOString() })}>
    <label>Numero di turni<NumericField min={1} max={50} value={rounds} onValueChange={setRounds} /></label>
    <FingerCountingFields {...settings} onChange={change => setSettings(previous => ({ ...previous, ...change }))} />
  </BuilderModal>;
}
