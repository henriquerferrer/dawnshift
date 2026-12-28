import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLinkProps } from "@tanstack/react-router";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { OpenQuestion, StuckRun } from "../../core/questions.ts";
import { buttonLook } from "../components/ui/Button.tsx";
import { EmptyState } from "../components/ui/EmptyState.tsx";
import { ListRow } from "../components/ui/ListRow.tsx";
import { Tag } from "../components/ui/Tag.tsx";
import { waitingQuery } from "../functions/waiting.ts";
import { PROJECT } from "../route-data.ts";
import { QuestionCard } from "./QuestionCard.tsx";

/** What needs the owner: a question to answer here, or a stuck run to look at. */
export function Waiting() {
  const { questions, stuck } = useSuspenseQuery(waitingQuery).data;
  // Questions whose card has something to tell the owner, or may soon. It stays when they close.
  const [held, setHeld] = useState<OpenQuestion[]>([]);
  const hold = useCallback(
    (question: OpenQuestion, holds: boolean) =>
      setHeld((all) => [
        ...all.filter(({ id }) => id !== question.id),
        ...(holds ? [question] : []),
      ]),
    [],
  );
  const closed = held.filter(({ id }) => !questions.some((question) => question.id === id));

  const focusLost = useRef(false);
  const top = useRef<HTMLDivElement>(null);
  // Runs after the effects of the cards: here nothing took the place of what had the focus.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    top.current?.closest("main")?.querySelector("h1")?.focus();
  });

  return (
    <div ref={top} className="flex flex-col gap-6">
      {/* One list, so that a card keeps what was typed into it when its question closes. */}
      {[...closed, ...questions].map((question) => (
        <QuestionCard
          key={question.id}
          question={question}
          open={!closed.includes(question)}
          onHold={hold}
          focusLost={focusLost}
        />
      ))}
      {stuck.length > 0 && (
        <ul>
          {stuck.map((run) => (
            <StuckRow key={run.id} run={run} />
          ))}
        </ul>
      )}
      {questions.length + closed.length + stuck.length === 0 && (
        <EmptyState
          action={
            <Link {...PROJECT} className={buttonLook("other")}>
              Open the project
            </Link>
          }
        >
          Nothing needs you right now.
        </EmptyState>
      )}
    </div>
  );
}

function StuckRow({ run }: { run: StuckRun }) {
  const { href, onClick } = useLinkProps({ to: "/runs/$id", params: { id: String(run.id) } });
  return (
    <ListRow
      {...(href && { href })}
      {...(onClick && { onClick })}
      title={`${run.feature_id} ${run.feature_title}`}
      detail={
        <>
          {run.project_id}
          <span className="mt-1 block text-control text-body">{run.reason}</span>
        </>
      }
      end={<Tag name="stuck" />}
    />
  );
}
