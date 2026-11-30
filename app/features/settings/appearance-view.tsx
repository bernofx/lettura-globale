import { Check, Volume2 } from "lucide-react";
import { RewardSoundtrackLibraryItem } from "../../components/reward-soundtrack-library-item";
import { appearancePresetId, appearancePresets, interfaceStyles, type AppearanceSettings, type ControlShape, type InterfaceStyle, type NavigationLayout, type ThemePalette } from "../../domain/appearance";
import { ExerciseChoices } from "../../shared/ui/exercise-choices";
import { type SoundCue, soundOptions, type SoundPreferences } from "../../domain/sound-preferences";
import { playSoundCue } from "../../shared/audio";
import { PageHeader, PanelHeading, SectionHeading } from "../../shared/ui/headings";

export function AppearanceView({ settings, onChange, interfaceStyle, onInterfaceStyleChange, navigationLayout, onNavigationLayoutChange }: { settings: AppearanceSettings; onChange: (settings: AppearanceSettings) => void; interfaceStyle: InterfaceStyle; onInterfaceStyleChange: (style: InterfaceStyle) => void; navigationLayout: NavigationLayout; onNavigationLayoutChange: (layout: NavigationLayout) => void }) {
  const presetId = appearancePresetId(settings);
  const palettes: Array<{ id: ThemePalette; label: string }> = [{ id: "violet", label: "Viola" }, { id: "brand", label: "Icona" }, { id: "ocean", label: "Mare" }, { id: "forest", label: "Natura" }, { id: "sunset", label: "Arancio" }, { id: "berry", label: "Bacca" }, { id: "slate", label: "Ardesia" }];
  const shapes: Array<{ id: ControlShape; label: string; detail: string }> = [{ id: "square", label: "Geometrico", detail: "Angoli quasi netti" }, { id: "compact", label: "Compatto", detail: "Angoli definiti" }, { id: "soft", label: "Morbido", detail: "Equilibrato" }, { id: "round", label: "Rotondo", detail: "Controlli più curvi" }];
  return <div className="page appearance-page"><PageHeader eyebrow="PERSONALIZZAZIONE" title="Aspetto" description="Personalizza colori e forme dell’applicazione." /><InterfaceStylePicker value={interfaceStyle} onChange={onInterfaceStyleChange} /><NavigationLayoutPicker value={navigationLayout} onChange={onNavigationLayoutChange} /><section className="appearance-layout"><div className="appearance-controls"><section className="panel"><PanelHeading eyebrow="TEMI PREDEFINITI" title="Scegli una combinazione" /><div className="theme-preset-grid">{appearancePresets.map((preset) => <button type="button" key={preset.id} className={presetId === preset.id ? "selected" : ""} onClick={() => onChange(preset.settings)} aria-pressed={presetId === preset.id}><span className={`theme-swatch palette-${preset.settings.palette}`}><i /><i /><i /></span><strong>{preset.name}</strong><small>{preset.description}</small>{presetId === preset.id && <Check />}</button>)}</div></section><section className="panel"><PanelHeading eyebrow="PERSONALIZZA IL TEMA" title="Colori e forme" description="Parti dal tema scelto e cambia solo la palette o la forma dei controlli." /><span className="choice-label">Palette</span><div className="palette-picker">{palettes.map((palette) => <button type="button" key={palette.id} className={`${palette.id} ${settings.palette === palette.id ? "selected" : ""}`} onClick={() => onChange({ ...settings, palette: palette.id })} aria-pressed={settings.palette === palette.id}><i />{palette.label}</button>)}</div><span className="choice-label shape-label">Forma dei controlli</span><div className="shape-picker">{shapes.map((shape) => <button type="button" key={shape.id} className={`${shape.id} ${settings.shape === shape.id ? "selected" : ""}`} onClick={() => onChange({ ...settings, shape: shape.id })} aria-pressed={settings.shape === shape.id}><span /><strong>{shape.label}</strong><small>{shape.detail}</small></button>)}</div></section></div><aside className="panel appearance-preview"><span className="eyebrow">ANTEPRIMA DAL VIVO</span><h2>Trova la parola</h2><p>Quale parola corrisponde all’immagine?</p><div className="preview-word-card"><span aria-hidden="true">🍎</span><strong>MELA</strong></div><div className="preview-actions"><button className="primary-button" type="button"><Volume2 />Ascolta</button><button className="ghost-button" type="button">Continua</button></div><small>Aspetto sincronizzato con l’account.</small></aside></section></div>;
}

function NavigationLayoutPicker({ value, onChange }: { value: NavigationLayout; onChange: (layout: NavigationLayout) => void }) {
  return <section className="panel navigation-layout-panel">
    <PanelHeading eyebrow="MENU PRINCIPALE" title="Disposizione del menu" description="Vale su tablet e computer e solo per questo dispositivo. Sul telefono il menu resta a scomparsa." />
    <ExerciseChoices compact label="Tipo di menu" selected={value.mode} onSelect={(mode) => onChange({ ...value, mode })}
      values={[["sidebar", "Laterale"], ["dock", "Barra di icone"]]} />
    {value.mode === "dock" && <ExerciseChoices compact label="Posizione della barra" selected={value.dockPosition} onSelect={(dockPosition) => onChange({ ...value, dockPosition })}
      values={[["top", "In alto"], ["bottom", "In basso"]]} />}
  </section>;
}

function StylePreview({ style }: { style: InterfaceStyle }) {
  return <span className={`interface-style-preview preview-${style}`} aria-hidden="true"><i /><b /><b /><b /></span>;
}

function InterfaceStylePicker({ value, onChange }: { value: InterfaceStyle; onChange: (style: InterfaceStyle) => void }) {
  const selected = interfaceStyles.find((style) => style.id === value);
  return <section className="panel interface-style-panel">
    <PanelHeading eyebrow="STILE DELL’INTERFACCIA" title="Come appare tutta l’app" description="Lo stile cambia impaginazione, caratteri e forme. I temi qui sotto ne cambiano i colori." />
    <div className="interface-style-grid" role="group" aria-label="Stile dell’interfaccia">
      {interfaceStyles.map((style) => <button type="button" key={style.id} className={value === style.id ? "selected" : ""} onClick={() => onChange(style.id)} aria-pressed={value === style.id}>
        <StylePreview style={style.id} />
        <strong>{style.name}</strong><small>{style.description}</small>
        {value === style.id && <Check aria-hidden="true" />}
      </button>)}
    </div>
    {selected && <div className="interface-style-detail"><StylePreview style={selected.id} /><small>{selected.description}</small></div>}
  </section>;
}

export function SoundSettingsPanel({ sounds, onChange }: { sounds: SoundPreferences; onChange: (sounds: SoundPreferences) => void }) {
  const cues: Array<{ id: SoundCue; label: string; detail: string }> = [
    { id: "wrong", label: "Risposta errata", detail: "Quando una risposta non è corretta" },
    { id: "correct", label: "Risposta corretta", detail: "Quando una risposta è corretta" },
    { id: "finish", label: "Fine esercizio nella sequenza", detail: "Alla fine dell’ultimo turno di ciascun esercizio" },
    { id: "select", label: "Selezione in Numero quantità", detail: "Quando un oggetto viene selezionato o deselezionato" },
  ];
  return <section className="panel library-area sound-settings" aria-labelledby="library-exercise-sounds"><SectionHeading id="library-exercise-sounds" title="Suoni degli esercizi" description="Scegli i suoni della sessione. Le preferenze si sincronizzano con gli altri dispositivi." /><div className="sound-settings-list">{cues.map((cue) => <div className="sound-setting" key={cue.id}><div><strong>{cue.label}</strong><small>{cue.detail}</small></div><div className="sound-setting-actions"><select aria-label={`Suono per ${cue.label}`} value={sounds[cue.id]} onChange={(event) => onChange({ ...sounds, [cue.id]: event.target.value })}>{soundOptions[cue.id].map((option) => <option value={option.id} key={option.id}>{option.label}</option>)}</select><button type="button" className="ghost-button" onClick={() => playSoundCue(cue.id, true, true, sounds[cue.id])} aria-label={`Ascolta ${cue.label}`}><Volume2 size={18} />Ascolta</button></div></div>)}<RewardSoundtrackLibraryItem /></div></section>;
}
