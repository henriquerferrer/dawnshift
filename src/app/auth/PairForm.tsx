import { useHydrated } from "@tanstack/react-router";
import { type SubmitEvent, useState } from "react";
import type { PairRefusal } from "../../core/contract.ts";
import { Button } from "../components/ui/Button.tsx";
import { Notice } from "../components/ui/Notice.tsx";
import { TextField } from "../components/ui/TextField.tsx";
import { pair } from "./pair.ts";
import { returnAddress } from "./return-address.ts";

const REFUSED: Record<PairRefusal, string> = {
  wrong_code:
    "This code does not work. Check it, or run dawnshift pair again: a code works once, for 10 minutes.",
  too_many_tries: "Too many wrong codes. Wait a minute, then try again.",
};

type Problems = { code?: string; name?: string; other?: string };

/** `to` is the address the device asked for before it was sent here. */
export function PairForm({ to }: { to: string | undefined }) {
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  // Before this the browser itself would send the form, with the code in the address.
  const ready = useHydrated();

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const refuse = (found: Problems) => {
      setProblems(found);
      const field = form.elements.namedItem(found.code ? "code" : "name");
      if (!found.other && field instanceof HTMLElement) field.focus();
    };
    const typed = new FormData(form);
    const code = String(typed.get("code")).trim();
    // The server refuses control characters, and the field keeps a tab that was pasted into it.
    const name = String(typed.get("name"))
      .replace(/\p{Cc}+/gu, " ")
      .trim();
    if (!code) return refuse({ code: "Enter the code that dawnshift pair printed." });
    if (!name) return refuse({ name: "Enter a name for this device." });
    setBusy(true);
    try {
      const answer = await pair({ data: { code, name } });
      // A new document, so that everything is read again as a paired device. Back skips this page.
      if (answer.ok) return location.replace(returnAddress(to, location.origin));
      refuse({ code: REFUSED[answer.reason] });
    } catch {
      refuse({ other: "Dawnshift could not be reached. Try again." });
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      <p className="text-reading text-body">
        On the computer that runs Dawnshift, run <b className="font-semibold">dawnshift pair</b>. It
        prints a code of 8 characters.
      </p>
      <TextField
        label="Code"
        name="code"
        autoComplete="off"
        autoCapitalize="characters"
        maxLength={100}
        error={problems.code}
      />
      <TextField
        label="Name of this device"
        name="name"
        help="Such as iPhone. You see it in the list of paired devices."
        autoComplete="off"
        maxLength={60}
        error={problems.name}
      />
      <Notice kind="needs-you">{problems.other}</Notice>
      <Button kind="main" type="submit" busy={busy} disabled={!ready}>
        Pair this device
      </Button>
    </form>
  );
}
