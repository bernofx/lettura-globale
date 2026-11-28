import { Check, X } from "lucide-react";
import { useContext, useEffect, useRef } from "react";
import { fingerCard } from "../../../domain/finger-counting";
import { speakWord } from "../../../shared/audio";
import { RewardActiveContext } from "../../../shared/hooks";
import type { Exercise } from "../../../shared/types";
import { AnswerFeedback, HelpDock, SessionProgress, SessionTools } from "../session-chrome";
import type { SessionViewProps } from "../session-view";

type Props = Pick<SessionViewProps, "mode" | "total" | "currentIndex" | "onNext" | "onChoose" | "onHelp" | "answerState" |
  "wrongAnswerId" | "remoteConnected" | "soundEffects" | "onToggleSound" | "onExit" | "canPrevious" | "canForward" |
  "onPrevious" | "onForward"> & { exercise: Exercise; previewLabel?: string };

export function FingerCountingSession({ exercise, previewLabel, mode, total, currentIndex, onNext, onChoose, onHelp,
  answerState, wrongAnswerId, remoteConnected, ...tools }: Props) {
  const target = fingerCard(exercise.promptId);
  const rewardActive = useContext(RewardActiveContext);
  const advance = useRef(onNext);
  useEffect(() => { advance.current = onNext; }, [onNext]);
  useEffect(() => {
    if (answerState !== "correct" || remoteConnected || rewardActive) return;
    const timer = window.setTimeout(() => advance.current(), 750);
    return () => window.clearTimeout(timer);
  }, [answerState, remoteConnected, rewardActive]);

  return <div className="session-screen finger-counting-session">
    <div className="session-header">
      <div><span className="mode-tag">{previewLabel ?? (mode === "test" ? "Valutazione" : "Insegnamento")}</span><strong>{exercise.title}</strong></div>
      <SessionProgress currentIndex={currentIndex} total={total} />
      <SessionTools {...tools} protectedExit={!previewLabel} />
    </div>
    <div className="session-body">
      <button className="finger-prompt" type="button" aria-label={`Riascolta: ${target?.spoken}`}
        onClick={() => target && speakWord(target.spoken)}><strong>{target?.digit}</strong><small>Tocca la mano corretta</small></button>
      <div className="finger-board">
        <div className={`answer-grid finger-grid hands-${exercise.optionIds.length}`}>
          {exercise.optionIds.map(id => {
            const card = fingerCard(id);
            if (!card) return null;
            const correct = answerState === "correct" && id === target?.id;
            const wrong = id === wrongAnswerId;
            return <button type="button" key={id} data-answer-id={id} aria-label={card.description}
              className={`answer-card ${correct ? "correct" : wrong ? "wrong" : ""}`} disabled={answerState === "correct"}
              onClick={() => onChoose(id)}>
              {/* Bundled, versioned assets also work from the offline cache. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={card.image} width={480} height={480} alt="" draggable={false} />
              {correct && <i className="choice-mark correct-mark" aria-hidden="true"><Check /></i>}
              {wrong && <i className="choice-mark wrong-mark" aria-hidden="true"><X /></i>}
            </button>;
          })}
        </div>
      </div>
      <AnswerFeedback state={answerState}>{answerState === "wrong" ? "Riprova" : answerState === "correct" ? "Ben fatto!" : ""}</AnswerFeedback>
    </div>
    {!previewLabel && <HelpDock onHelp={onHelp} />}
  </div>;
}
