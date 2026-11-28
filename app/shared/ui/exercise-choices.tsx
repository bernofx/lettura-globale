export function ExerciseChoices<T extends string | number>({ label, values, selected, onSelect, compact }: {
  compact?: boolean; label: string; values: ReadonlyArray<readonly [T, string]>; selected: T; onSelect: (value: T) => void;
}) {
  return <fieldset className="recognition-choices"><legend>{label}</legend>
    <div className={compact ? "builder-mode recognition-modes compact-choices" : "builder-mode recognition-modes"}>
      {values.map(([value, text]) => <button type="button" key={value} aria-pressed={selected === value}
        className={selected === value ? "selected" : ""} onClick={() => onSelect(value)}>{text}</button>)}
    </div>
  </fieldset>;
}
