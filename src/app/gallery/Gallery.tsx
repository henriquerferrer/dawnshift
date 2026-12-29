import { type ReactNode, useState } from "react";
import { Stage, Status } from "../../core/contract.ts";
import { Button } from "../components/ui/Button.tsx";
import { Card } from "../components/ui/Card.tsx";
import { ConfirmDialog } from "../components/ui/ConfirmDialog.tsx";
import { EmptyState } from "../components/ui/EmptyState.tsx";
import { ListRow } from "../components/ui/ListRow.tsx";
import { Notice } from "../components/ui/Notice.tsx";
import { Skeleton } from "../components/ui/Skeleton.tsx";
import { StageIcon } from "../components/ui/StageIcon.tsx";
import { Tag } from "../components/ui/Tag.tsx";
import { TextField } from "../components/ui/TextField.tsx";

const NAMES = [...Stage.options, ...Status.options];
const nothing = () => {};

/** Each shared control in each of its states. `e2e/gallery.spec.ts` holds the list. */
export function Gallery() {
  return (
    <main className="mx-auto flex max-w-column flex-col gap-10 px-gutter py-8 wide:px-gutter-wide">
      <h1 className="text-title">Shared controls</h1>

      <Control name="Button">
        <State name="Main">
          <Button kind="main">Start</Button>
        </State>
        <State name="Other">
          <Button>Not now</Button>
        </State>
        <State name="Main, disabled">
          <Button kind="main" disabled>
            Start F1.9
          </Button>
        </State>
        <State name="Other, disabled">
          <Button disabled>Check again</Button>
        </State>
        <State name="Main, busy">
          <Button kind="main" busy>
            Starting
          </Button>
        </State>
        <State name="Other, busy">
          <Button busy>Checking</Button>
        </State>
        <State name="Busy once pressed">
          <SaveOnce />
        </State>
      </Control>

      <Control name="Card">
        <State name="With content">
          <Card>
            <h3 className="text-heading">May the run edit the invite test?</h3>
            <p className="text-reading text-body">
              The new index makes an old test fail, because it creates the same invite twice.
            </p>
            <Notice>The run is paused until you answer.</Notice>
          </Card>
        </State>
      </Control>

      <Control name="ConfirmDialog">
        <State name="Closed, opens on press">
          <StopRun />
        </State>
        <State name="Busy">
          <ConfirmDialog
            opener="Stopping"
            title="Stop this run?"
            confirm="Stop the run"
            onConfirm={nothing}
            busy
          >
            A copy of the work so far is kept on the Mac mini.
          </ConfirmDialog>
        </State>
      </Control>

      <Control name="EmptyState">
        <State name="With a sentence">
          <EmptyState>Nothing needs you right now.</EmptyState>
        </State>
        <State name="With an action">
          <EmptyState action={<Button>Open the project</Button>}>No runs yet.</EmptyState>
        </State>
      </Control>

      <Control name="ListRow">
        <State name="Plain">
          <ul>
            <ListRow
              icon={<StageIcon name="review" />}
              title="The review found two problems"
              detail="Both are in the invite form."
              end={<span className="text-small text-muted">13:44</span>}
            />
          </ul>
        </State>
        <State name="Link">
          <ul>
            <ListRow
              href="#run"
              title="Run 12"
              detail="Merged yesterday"
              end={<Tag name="merged" />}
            />
          </ul>
        </State>
        <State name="Button">
          <ul>
            <ListRow onClick={nothing} title="Write my own answer" />
          </ul>
        </State>
        <State name="Opens in place, closed">
          <ul>
            <ListRow onClick={nothing} expanded={false} title="F1.9 Questions and answers" />
          </ul>
        </State>
        <State name="Opens in place, open">
          <ul>
            <ListRow onClick={nothing} expanded title="F1.10 The Waiting screen" />
          </ul>
        </State>
        <State name="Long">
          <ul>
            <ListRow
              onClick={nothing}
              icon={<StageIcon name="waiting_answer" />}
              title="Invitations that were sent twice to the same address keep only the newest link"
              detail="dawnshift/invitations-sent-twice-keep-only-the-newest-link-run-1284"
              end={<Tag name="waiting_answer" />}
            />
          </ul>
        </State>
      </Control>

      <Control name="Notice">
        <State name="Information">
          <Notice>Reconnecting. This is what was here before.</Notice>
        </State>
        <State name="Done, with an action">
          <Notice kind="done" action={<Button>Undo</Button>}>
            <strong>Yes, edit the test.</strong> Continuing in a few seconds.
          </Notice>
        </State>
        <State name="Needs you, with an action">
          <Notice kind="needs-you" action={<Button>Retry</Button>}>
            The runs could not be read.
          </Notice>
        </State>
      </Control>

      <Control name="Skeleton">
        <State name="Loading">
          <Skeleton label="Loading the runs" />
        </State>
      </Control>

      <Control name="StageIcon" compact>
        {NAMES.map((name) => (
          <State key={name} name={name}>
            <StageIcon name={name} />
          </State>
        ))}
      </Control>

      <Control name="Tag" compact>
        {NAMES.map((name) => (
          <State key={name} name={name}>
            <Tag name={name} />
          </State>
        ))}
      </Control>

      <Control name="TextField">
        <State name="Empty">
          <TextField label="Your answer" />
        </State>
        <State name="Filled">
          <TextField label="Device name" defaultValue="My phone" />
        </State>
        <State name="With help">
          <TextField label="Code" help="Run dawnshift pair on the Mac mini to get one." />
        </State>
        <State name="Refused">
          <TextField
            label="Pairing code"
            defaultValue="K7QP-22MX"
            help="Run dawnshift pair on the Mac mini to get one."
            error="That code has been used. Ask for a new one."
          />
        </State>
        <State name="Several lines">
          <TextField label="Your own answer" multiline help="The run reads this as you wrote it." />
        </State>
        <State name="Disabled">
          <TextField label="Project" defaultValue="caduceus" disabled />
        </State>
      </Control>
    </main>
  );
}

function Control({
  name,
  compact = false,
  children,
}: {
  name: string;
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={name} className="flex flex-col gap-4 border-t border-line pt-6">
      <h2 className="text-heading">{name}</h2>
      <div className={compact ? "grid grid-cols-2 gap-4 wide:grid-cols-4" : "flex flex-col gap-6"}>
        {children}
      </div>
    </section>
  );
}

function State({ name, children }: { name: string; children: ReactNode }) {
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-small text-muted">{name}</figcaption>
      <div>{children}</div>
    </figure>
  );
}

function StopRun() {
  const [confirmed, setConfirmed] = useState(0);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ConfirmDialog
        opener="Stop"
        title="Stop this run?"
        confirm="Stop the run"
        onConfirm={() => setConfirmed(confirmed + 1)}
      >
        A copy of the work so far is kept on the Mac mini.
      </ConfirmDialog>
      <span className="text-small text-muted">Confirmed {confirmed} times</span>
    </div>
  );
}

function SaveOnce() {
  const [pressed, setPressed] = useState(0);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button busy={pressed > 0} onClick={() => setPressed(pressed + 1)}>
        {pressed > 0 ? "Saving" : "Save"}
      </Button>
      <span className="text-small text-muted">Pressed {pressed} times</span>
    </div>
  );
}
