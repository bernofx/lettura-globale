import { useState } from "react";
import { NumericField } from "../../components/numeric-field";
import { sizeCandidates } from "../../domain/size-comparison";
import { exerciseSummary } from "../../domain/exercise-summary";
import type { Exercise, LibraryItem, QuickSelection } from "../../shared/types";
import { FullTextItemPicker } from "../library/full-text-item-picker";
import { BuilderModal } from "./builder-modal";

export function SizeComparisonBuilder({ exercise, library, editNotice, onClose, onSave }: {
  exercise?: Exercise; library: LibraryItem[]; editNotice?: string; onClose: () => void; onSave: (draft: Exercise) => void;
}) {
  const [title, setTitle] = useState(exercise?.title ?? "");
  const [rounds, setRounds] = useState(exercise?.rounds ?? 6);
  const [ids, setIds] = useState(exercise?.recognitionItemIds ?? []);
  const [categories, setCategories] = useState(exercise?.recognitionCategories ?? []);
  const [source, setSource] = useState<QuickSelection>(ids.length ? "items" : categories.length ? "categories" : "all");
  const available = sizeCandidates(library);
  const labels = [...new Set(available.map(item => item.category))].sort((a,b) => a.localeCompare(b, "it"));
  const fields = { recognitionItemIds: source === "items" ? ids : [], recognitionCategories: source === "categories" ? categories : [] };
  const ready = (source !== "items" || ids.length > 0) && (source !== "categories" || categories.length > 0)
    && sizeCandidates(available, fields).length > 0;
  const draft: Exercise = { ...fields, id: exercise?.id ?? "", title: title.trim() || "Grande e Piccolo", kind: "size-comparison",
    promptId: "", optionIds: [], presentation: "images", rounds, updatedAt: exercise?.updatedAt ?? "" };
  const build = () => ({ ...draft, id: draft.id || crypto.randomUUID(), updatedAt: new Date().toISOString() });
  return <BuilderModal exercise={exercise} editNotice={editNotice} heading="Grande e Piccolo" onClose={onClose} onSave={onSave}
    title={title} onTitleChange={setTitle} titlePlaceholder="Grande e Piccolo" build={build} saveDisabled={!ready}
    summary={exerciseSummary(draft, id => available.find(item => item.id === id)?.word)}>
    <label>Numero di turni<NumericField value={rounds} onValueChange={setRounds} min={1} max={50} /></label>
    <div className="builder-mode" role="group" aria-label="Immagini da usare">
      {([["all", "Tutte le immagini"], ["categories", "Categorie specifiche"], ["items", "Immagini puntuali"]] as const).map(([key, label]) =>
        <button type="button" key={key} className={source === key ? "selected" : ""} aria-pressed={source === key} onClick={() => setSource(key)}>{label}</button>)}
    </div>
    {source === "categories" && <div className="filter-chips">{labels.map(category =>
      <button type="button" key={category} aria-pressed={categories.includes(category)} className={categories.includes(category) ? "selected" : ""}
        onClick={() => setCategories(current => current.includes(category) ? current.filter(name => name !== category) : [...current, category])}>{category}</button>)}</div>}
    {source === "items" && <FullTextItemPicker items={available} selectedIds={ids} onChange={setIds} multiple presentation="images" placeholder="Cerca le immagini da confrontare…" />}
    {!ready && <p className="field-note" role="status">Scegli una categoria o una scheda con almeno un’immagine disponibile.</p>}
  </BuilderModal>;
}
