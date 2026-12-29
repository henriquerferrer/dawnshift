import { type KeyboardEvent, useId, useRef } from "react";
import { Button } from "./Button.tsx";

type Props = {
  /** The words on the button that opens the dialog. */
  opener: string;
  /** The question. */
  title: string;
  /** What happens on confirming. Words only: Tab goes between the two buttons and nowhere else. */
  children: string;
  /** The words on the button that confirms: the action itself, not "OK". */
  confirm: string;
  onConfirm: () => void;
  /** What was confirmed is under way: the button that opens the dialog ignores presses. */
  busy?: boolean;
};

/**
 * A button that asks before it acts. The two are one control because Safari does not focus a button
 * that is tapped: without the opener at hand, focus would have nowhere to return to.
 */
export function ConfirmDialog({
  opener,
  title,
  children,
  confirm,
  onConfirm,
  busy = false,
}: Props) {
  const id = useId();
  const openerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  function open() {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.returnValue = "";
    dialog.showModal();
    cancelRef.current?.focus();
  }

  function closed() {
    openerRef.current?.focus();
    if (dialogRef.current?.returnValue === "confirm") onConfirm();
  }

  // A modal dialog keeps focus off the page, but not off the browser's own controls. With two
  // buttons, Tab in either direction is the other one.
  function keepFocus(event: KeyboardEvent) {
    if (event.key !== "Tab") return;
    event.preventDefault();
    const other = document.activeElement === cancelRef.current ? confirmRef : cancelRef;
    other.current?.focus();
  }

  return (
    <>
      <Button ref={openerRef} aria-haspopup="dialog" busy={busy} onClick={open}>
        {opener}
      </Button>
      <dialog
        ref={dialogRef}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        onClose={closed}
        onKeyDown={keepFocus}
        className="m-auto w-full max-w-dialog bg-transparent px-gutter text-ink backdrop:bg-ink/40"
      >
        <div className="flex flex-col gap-3 rounded-card bg-white p-5">
          <h2 id={`${id}-title`} className="text-heading">
            {title}
          </h2>
          <div id={`${id}-text`} className="text-reading text-body">
            {children}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Button ref={cancelRef} onClick={() => dialogRef.current?.close()}>
              Cancel
            </Button>
            <Button
              ref={confirmRef}
              kind="main"
              onClick={() => dialogRef.current?.close("confirm")}
            >
              {confirm}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
}
