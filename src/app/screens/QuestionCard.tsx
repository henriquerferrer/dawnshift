import { useQueryClient } from "@tanstack/react-query";
import { useHydrated } from "@tanstack/react-router";
import {
  type RefObject,
  type SubmitEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AnswerRequest, AnswerResult } from "../../core/contract.ts";
import { LONGEST_ANSWER, UNDO_FOR } from "../../core/limits.ts";
import type { OpenQuestion } from "../../core/questions.ts";
import { Button } from "../components/ui/Button.tsx";
import { Card } from "../components/ui/Card.tsx";
import { LOOKS } from "../components/ui/looks.ts";
import { Notice } from "../components/ui/Notice.tsx";
import { TextField } from "../components/ui/TextField.tsx";
import { answerQuestion, undoAnswer, waitingQuery } from "../functions/waiting.ts";

const MARK = /\s*\(recommended\)\s*$/i;
/** A longer question is set smaller, or it would push its answers off a phone's screen. */
const LONG = 120;

type Option = OpenQuestion["options"][number];
type Refusal = Exclude<AnswerResult, { ok: true } | { reason: "not_offered" }>;
/** Why an answer was not saved, beside what sent it. */
type Problem = { at: "options" | "text"; words: string };

/** An answer in the words that the card uses: the agent's mark is shown as a label instead. */
const shown = (answer: string, options: Option[]) =>
  options.some(({ label }) => label === answer) ? answer.replace(MARK, "") : answer;

const number = (value: number) => value.toLocaleString("en-US");

/** Safari does not focus a button that is tapped, and the focus could not be handed on. */
const takeFocus = ({ currentTarget }: { currentTarget: HTMLElement }) => currentTarget.focus();

/** Sets `focusLost` when the part goes while it has the focus, for what stays to take it. */
function useFocusGoing(focusLost: RefObject<boolean>, part: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = part.current;
    return () => {
      if (element?.contains(document.activeElement)) focusLost.current = true;
    };
  }, [focusLost, part]);
}

/** The reply was lost, so neither "saved" nor "not saved" is known. If it was, the list shows it. */
const NO_REPLY =
  "No reply came, so it may be that your answer was not saved. Check the connection, then try again.";

/** For an answer that came second to one that was undone before the page read it. */
const TAKEN_BACK: Problem = {
  at: "options",
  words: "Another device answered first and took it back. Your answer was not sent.",
};

/** A little more than the time to undo, so that the answer is normally sent and the card gone. */
const LATE = UNDO_FOR + 2000;

const SAID = {
  going: "Continuing in a few seconds.",
  late: "Your answer is saved. The run continues when the runner picks it up.",
  no_reply:
    "No reply came, so it may be that the answer was not taken back. Check the connection, then try again.",
  too_late: "It is too late to undo. The run continues with this answer.",
  // Refused, and then the list could not be read: another device may have undone it first.
  refused: "The answer could not be undone, and what became of it could not be read.",
};

const TOO_LATE = "It is too late to undo. The answer was sent, or the run was stopped.";

/** The same, for a question that is no longer in the list. */
const NOT_UNDONE = {
  no_reply:
    "This question is no longer open. No reply came to your Undo, so the answer may have been sent.",
  too_late: TOO_LATE,
  refused: TOO_LATE,
};

type Props = {
  question: OpenQuestion;
  /** Whether the question is still in the list. */
  open: boolean;
  /** Hears whether the card has something to tell the owner, and must stay. */
  onHold: (question: OpenQuestion, holds: boolean) => void;
  /** Set when the card goes while it has the focus. */
  focusLost: RefObject<boolean>;
};

/** A question of an agent, with its answers, or with the answer that it got. */
export function QuestionCard({ question, open, onHold, focusLost }: Props) {
  const { id, answer, options, prompt } = question;
  const queryClient = useQueryClient();
  const heading = useId();
  const label = useId();
  const [text, setText] = useState("");
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [refusal, setRefusal] = useState<Refusal>();
  /** The last answer sent from this page, whatever became of it. */
  const [mine, setMine] = useState<string>();
  /** Whether the reply to it was lost, and the list has not shown an answer since. */
  const [lost, setLost] = useState(false);
  const [undoing, setUndoing] = useState(false);
  /** What came of an Undo that did not work. */
  const [undo, setUndo] = useState<"no_reply" | "too_late" | "refused">();
  const answered = answer !== null;
  const late = useLate(answered);

  // An answer in the list settles what was not known, also for when it is undone later.
  if (answered && problem) setProblem(undefined);
  if (answered && lost) {
    setLost(false);
    if (answer !== mine) setRefusal({ ok: false, reason: "answered", answer });
  }
  if (!answered && undo) setUndo(undefined);

  const unsent = /\S/.test(text) && (!answered || (answer !== mine && answer !== text));
  // While a reply is on its way too, or a refusal could come to a card that is gone.
  const holds = busy || undoing || unsent || lost || refusal !== undefined || undo !== undefined;
  useEffect(() => onHold(question, holds), [onHold, question, holds]);

  const group = useRef<HTMLDivElement>(null);
  useFocusGoing(focusLost, group);
  const partLost = useRef(false);
  // Runs after the effects of the parts: here the next part did not take the focus.
  useLayoutEffect(() => {
    if (!partLost.current) return;
    partLost.current = false;
    group.current?.focus();
  });

  /** Shows what a reply said of the question, because the read that follows can fail. */
  function learn(now: OpenQuestion | undefined) {
    queryClient.setQueryData(
      waitingQuery.queryKey,
      (list) =>
        list && {
          ...list,
          questions: list.questions.flatMap((other) =>
            other.id !== id ? [other] : now ? [now] : [],
          ),
        },
    );
    // The question may have left the list already. Then the card is all that has it.
    onHold(now ?? question, true);
  }

  /** Reads the list again. False when that did not work: what the page shows may then be old. */
  async function readAgain(): Promise<boolean> {
    const reads = () => queryClient.getQueryState(waitingQuery.queryKey)?.dataUpdateCount;
    const before = reads();
    await queryClient.invalidateQueries({ queryKey: waitingQuery.queryKey });
    return reads() !== before;
  }

  async function send(request: AnswerRequest) {
    const at = "option" in request ? "options" : "text";
    const sent = "option" in request ? request.option : request.text;
    setBusy(true);
    setProblem(undefined);
    setRefusal(undefined);
    setLost(false);
    setMine(sent);
    try {
      const result = await answerQuestion({ data: request });
      // An answer whose reply was lost, sent again, is refused with itself.
      if (result.ok || (result.reason === "answered" && result.answer === sent)) {
        learn({ ...question, answer: sent });
      } else if (result.reason === "not_offered") {
        setProblem({ at, words: "This question no longer has that answer. Choose another." });
      } else {
        setRefusal(result);
        learn(result.reason === "answered" ? { ...question, answer: result.answer } : undefined);
      }
    } catch {
      setProblem({ at, words: NO_REPLY });
      setLost(true);
    }
    await readAgain();
    setBusy(false);
  }

  async function takeBack() {
    setUndoing(true);
    setUndo(undefined);
    // The owner has read it. Once this Undo works, it would say that another device took it back.
    setRefusal(undefined);
    try {
      if (await undoAnswer({ data: { id } })) {
        setMine(undefined);
        learn({ ...question, answer: null });
        await readAgain();
      } else setUndo((await readAgain()) ? "too_late" : "refused");
    } catch {
      setUndo("no_reply");
      await readAgain();
    }
    setUndoing(false);
  }

  const closed = refusal?.reason === "closed" || (!open && !busy && !undoing);
  const said = undo ?? (late ? "late" : "going");
  return (
    <section aria-labelledby={heading}>
      <Card>
        <p className="text-small text-muted wrap-anywhere">
          {question.project_id} · {question.feature_id} {question.feature_title}
        </p>
        <h2
          id={heading}
          className={`whitespace-pre-line wrap-anywhere ${
            prompt.length > LONG ? "text-reading font-semibold" : "text-heading"
          }`}
        >
          {prompt}
        </h2>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for the parts of a form */}
        <div
          ref={group}
          tabIndex={-1}
          role="group"
          aria-labelledby={label}
          className="flex flex-col gap-3.5"
        >
          {/* One notice that stays and changes its words, so that a screen reader hears them. */}
          <Notice
            kind={answered && !closed ? "done" : "information"}
            action={
              answered &&
              !closed &&
              (said === "going" || said === "no_reply") && (
                <Undo busy={undoing} onUndo={() => void takeBack()} focusLost={partLost} />
              )
            }
          >
            <span id={label} className="flex flex-col gap-1">
              {closed ? (
                <span className="whitespace-pre-line">
                  {undo ? (
                    NOT_UNDONE[undo]
                  ) : (
                    <WhyClosed
                      refusal={refusal}
                      answer={answer && shown(answer, options)}
                      lost={lost}
                    />
                  )}
                </span>
              ) : answered ? (
                <>
                  <span className="whitespace-pre-line">
                    {refusal && "Already answered: "}
                    <strong className="font-semibold">{shown(answer, options)}</strong>
                  </span>
                  <span>{SAID[said]}</span>
                </>
              ) : (
                <span>
                  The run is paused in the {LOOKS[question.stage].words} stage until you answer.
                </span>
              )}
            </span>
          </Notice>
          {closed ? (
            <>
              {unsent && (
                <div className="flex flex-col gap-1.5">
                  <p className="text-control font-semibold">What you wrote</p>
                  <p className="text-reading text-body whitespace-pre-line wrap-anywhere">{text}</p>
                </div>
              )}
              <Button onClick={() => onHold(question, false)}>Close</Button>
            </>
          ) : (
            !answered && (
              <Answers
                question={question}
                busy={busy}
                problem={problem ?? (refusal && !busy ? TAKEN_BACK : undefined)}
                text={text}
                onText={setText}
                writing={writing}
                onWriting={setWriting}
                onSend={send}
                onProblem={setProblem}
                focusLost={partLost}
              />
            )
          )}
        </div>
      </Card>
    </section>
  );
}

/**
 * Whether the answer has been there for so long that it should have been sent. Counted here, because
 * the clock of a phone may differ from the one that `send_at` is from.
 */
function useLate(answered: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!answered) return;
    const timer = setTimeout(() => setLate(true), LATE);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [answered]);
  return late;
}

type UndoProps = { busy: boolean; onUndo: () => void; focusLost: RefObject<boolean> };

function Undo({ busy, onUndo, focusLost }: UndoProps) {
  const button = useRef<HTMLButtonElement>(null);
  useFocusGoing(focusLost, button);
  return (
    <Button
      ref={button}
      busy={busy}
      onClick={(event) => {
        takeFocus(event);
        onUndo();
      }}
    >
      Undo
    </Button>
  );
}

type WhyClosedProps = { refusal: Refusal | undefined; answer: string | null; lost: boolean };

/** For a question that closed while the owner was busy with it. */
function WhyClosed({ refusal, answer, lost }: WhyClosedProps) {
  // Without an answer now, the one that came first was taken back.
  if (refusal?.reason === "answered" && answer) {
    return (
      <>
        Already answered: <strong className="font-semibold">{answer}</strong> Your answer was not
        sent.
      </>
    );
  }
  if (refusal?.reason === "closed")
    return "The run was stopped, which closed this question. Your answer was not sent.";
  if (lost) {
    return "This question is no longer open. No reply came to your answer, so it may have been sent.";
  }
  return "This question is no longer open. It was answered on another device, or the run was stopped. Your answer was not sent.";
}

type AnswersProps = {
  question: OpenQuestion;
  busy: boolean;
  problem: Problem | undefined;
  text: string;
  onText: (text: string) => void;
  writing: boolean;
  onWriting: (writing: boolean) => void;
  onSend: (request: AnswerRequest) => void;
  onProblem: (problem: Problem) => void;
  focusLost: RefObject<boolean>;
};

function Answers({
  question: { id, options },
  busy,
  problem,
  text,
  onText,
  writing,
  onWriting,
  onSend,
  onProblem,
  focusLost,
}: AnswersProps) {
  const part = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useFocusGoing(focusLost, part);
  // After Undo the first answer takes the focus.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    part.current?.querySelector("button")?.focus();
  }, [focusLost]);
  // A tap before the page has started would do nothing, and not say so.
  const off = !useHydrated() || busy;

  const recommended = options.find(({ label }) => MARK.test(label));
  const others = options.filter((option) => option !== recommended);

  function sendText(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const refuse = (words: string) => {
      onProblem({ at: "text", words });
      fieldOf(event.currentTarget)?.focus();
    };
    if (!/\S/.test(text)) return refuse("Write an answer first.");
    if (text.length > LONGEST_ANSWER) {
      return refuse(
        `An answer can have up to ${number(LONGEST_ANSWER)} characters. Yours has ${number(text.length)}.`,
      );
    }
    onSend({ id, text });
  }

  const option = ({ label, description }: Option) => (
    <Button
      key={label}
      kind={label === recommended?.label ? "main" : "other"}
      busy={off}
      onClick={(event) => {
        takeFocus(event);
        onSend({ id, option: label });
      }}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-1 text-left wrap-anywhere">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="min-w-0">
            {label === recommended?.label ? shown(label, options) : label}
          </span>
          {label === recommended?.label && (
            <span className="text-small font-medium">Recommended</span>
          )}
        </span>
        {description && <span className="text-small font-normal">{description}</span>}
      </span>
    </Button>
  );

  return (
    <div ref={part} className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-2">
        {recommended && option(recommended)}
        {others.map(option)}
        <Button
          aria-expanded={writing}
          busy={off}
          onClick={() => {
            onWriting(!writing);
            // The field is there once React is done with this press.
            if (!writing) requestAnimationFrame(() => fieldOf(form.current)?.focus());
          }}
        >
          <span className="flex-1 text-left">Write my own answer</span>
        </Button>
        {/* Always there, so that a screen reader hears it, but without words it takes no gap either. */}
        <div className={problem?.at === "options" ? "" : "-mt-2"}>
          <Notice kind="needs-you">{problem?.at === "options" && problem.words}</Notice>
        </div>
      </div>
      {writing && (
        <form ref={form} onSubmit={sendText} noValidate className="flex flex-col gap-3">
          <TextField
            label="Your own answer"
            name="text"
            multiline
            help="The agent reads it as you wrote it."
            value={text}
            onChange={({ currentTarget }) => onText(currentTarget.value)}
            error={problem?.at === "text" ? problem.words : undefined}
          />
          <Button
            type="submit"
            kind={recommended ? "other" : "main"}
            busy={off}
            onClick={takeFocus}
          >
            Send
          </Button>
        </form>
      )}
    </div>
  );
}

function fieldOf(form: HTMLFormElement | null): HTMLElement | undefined {
  const field = form?.elements.namedItem("text");
  return field instanceof HTMLElement ? field : undefined;
}
