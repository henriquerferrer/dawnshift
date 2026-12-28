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

/**
 * Keeps the focus in the card. When the part that has the focus is replaced, the next part takes it.
 * `target` is what gets it: the part itself, unless given. If no part follows, `focusLost` stays
 * true, and the screen sees to it.
 */
function useFocusHandover(
  focusLost: RefObject<boolean>,
  part: RefObject<HTMLElement | null>,
  target: () => HTMLElement | null | undefined = () => part.current,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is about the part coming and going
  useLayoutEffect(() => {
    const element = part.current;
    if (focusLost.current) {
      focusLost.current = false;
      target()?.focus();
    }
    return () => {
      if (element?.contains(document.activeElement)) focusLost.current = true;
    };
  }, []);
}

/** Safari does not focus a button that is tapped, and the focus could not be handed on. */
const takeFocus = ({ currentTarget }: { currentTarget: HTMLElement }) => currentTarget.focus();

type Props = {
  question: OpenQuestion;
  /** Whether the question is still in the list. */
  open: boolean;
  /** Hears whether the card has something of the owner's that was not sent, and must stay. */
  onHold: (question: OpenQuestion, holds: boolean) => void;
  focusLost: RefObject<boolean>;
};

/** A question of an agent, with its answers, or with the answer that it got. */
export function QuestionCard({ question, open, onHold, focusLost }: Props) {
  const { id, answer, options, prompt } = question;
  const queryClient = useQueryClient();
  const heading = useId();
  const [text, setText] = useState("");
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [refusal, setRefusal] = useState<Refusal>();
  /** The last answer from this page that was saved. */
  const [saved, setSaved] = useState<string>();

  const unsent = /\S/.test(text) && (answer === null || answer !== saved);
  const holds = unsent || (refusal !== undefined && answer === null);
  useEffect(() => onHold(question, holds), [onHold, question, holds]);

  const readAgain = () => queryClient.invalidateQueries({ queryKey: waitingQuery.queryKey });

  async function send(request: AnswerRequest) {
    const at = "option" in request ? "options" : "text";
    setBusy(true);
    setProblem(undefined);
    setRefusal(undefined);
    try {
      const result = await answerQuestion({ data: request });
      if (result.ok) setSaved("option" in request ? request.option : request.text);
      else if (result.reason === "not_offered") {
        setProblem({ at, words: "This question no longer has that answer. Choose another." });
      } else setRefusal(result);
      await readAgain();
    } catch {
      const words = "Your answer was not saved. Check the connection, then try again.";
      setProblem({ at, words });
    }
    setBusy(false);
  }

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
        {!open || refusal?.reason === "closed" ? (
          <Closed
            refusal={refusal}
            options={options}
            text={unsent ? text : ""}
            onClose={() => onHold(question, false)}
            focusLost={focusLost}
          />
        ) : answer !== null ? (
          <Answered
            id={id}
            words={shown(answer, options)}
            already={refusal !== undefined}
            onUndone={() => setRefusal(undefined)}
            readAgain={readAgain}
            focusLost={focusLost}
          />
        ) : (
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
            focusLost={focusLost}
          />
        )}
      </Card>
    </section>
  );
}

/** For an answer that came second to one that was undone before the page read it. */
const TAKEN_BACK: Problem = {
  at: "options",
  words: "Another device answered first and took it back. Your answer was not sent.",
};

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
  question: { id, options, stage },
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
  useFocusHandover(focusLost, part, () => part.current?.querySelector("button"));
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
      <Notice>The run is paused in the {LOOKS[stage].words} stage until you answer.</Notice>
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

/** A little more than the time to undo, so that the answer is normally sent and the card gone. */
const LATE = UNDO_FOR + 2000;

type AnsweredProps = {
  id: number;
  words: string;
  /** Whether the owner sent another answer, which came second. */
  already: boolean;
  onUndone: () => void;
  readAgain: () => Promise<void>;
  focusLost: RefObject<boolean>;
};

function Answered({ id, words, already, onUndone, readAgain, focusLost }: AnsweredProps) {
  const label = useId();
  const part = useRef<HTMLDivElement>(null);
  useFocusHandover(focusLost, part);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"going" | "not_undone" | "too_late" | "late">("going");

  // Undo goes, and the focus must not go with it.
  const withoutUndo = (next: "too_late" | "late") => {
    if (part.current?.contains(document.activeElement)) part.current.focus();
    setState(next);
  };
  // Counted here, because the clock of a phone may differ from the one that `send_at` is from.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, from when the answer is shown
  useEffect(() => {
    const timer = setTimeout(() => withoutUndo("late"), LATE);
    return () => clearTimeout(timer);
  }, []);

  async function undo() {
    setBusy(true);
    try {
      if (await undoAnswer({ data: { id } })) onUndone();
      else withoutUndo("too_late");
      await readAgain();
    } catch {
      setState("not_undone");
    }
    setBusy(false);
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the parts of a form
    <div ref={part} tabIndex={-1} role="group" aria-labelledby={label}>
      <Notice
        kind="done"
        action={
          (state === "going" || state === "not_undone") && (
            <Button
              busy={busy}
              onClick={(event) => {
                takeFocus(event);
                void undo();
              }}
            >
              Undo
            </Button>
          )
        }
      >
        <span id={label} className="flex flex-col gap-1">
          <span className="whitespace-pre-line">
            {already && "Already answered: "}
            <strong className="font-semibold">{words}</strong>
          </span>
          <span>{SAID[state]}</span>
        </span>
      </Notice>
    </div>
  );
}

const SAID = {
  going: "Continuing in a few seconds.",
  not_undone: "The answer could not be taken back. Check the connection, then try again.",
  too_late: "It is too late to undo. The run continues with this answer.",
  late: "Your answer is saved. The run continues when the runner picks it up.",
};

type ClosedProps = {
  refusal: Refusal | undefined;
  options: Option[];
  /** What the owner typed and did not send. */
  text: string;
  onClose: () => void;
  focusLost: RefObject<boolean>;
};

/** For a question that closed while the owner was busy with it. */
function Closed({ refusal, options, text, onClose, focusLost }: ClosedProps) {
  const label = useId();
  const part = useRef<HTMLDivElement>(null);
  useFocusHandover(focusLost, part);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the parts of a form
    <div
      ref={part}
      tabIndex={-1}
      role="group"
      aria-labelledby={label}
      className="flex flex-col gap-3.5"
    >
      <Notice>
        <span id={label} className="whitespace-pre-line">
          {refusal?.reason === "answered" ? (
            <>
              Already answered:{" "}
              <strong className="font-semibold">{shown(refusal.answer, options)}</strong>
            </>
          ) : refusal ? (
            "The run was stopped, which closed this question."
          ) : (
            "This question is no longer open. It was answered on another device, or the run was stopped."
          )}{" "}
          Your answer was not sent.
        </span>
      </Notice>
      {text && (
        <div className="flex flex-col gap-1.5">
          <p className="text-control font-semibold">What you wrote</p>
          <p className="text-reading text-body whitespace-pre-line wrap-anywhere">{text}</p>
        </div>
      )}
      <Button onClick={onClose}>Close</Button>
    </div>
  );
}
