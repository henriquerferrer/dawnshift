// What a demo has in place of the real world: a made-up project, stages that follow a script, and
// answers for all that the loop asks of git, GitHub, containers and push services. Nothing in here
// starts a program, opens a connection or writes a file.
import { setTimeout as sleep } from "node:timers/promises";
import { clock } from "../../core/clock.ts";
import type { Feature, Question } from "../../core/contract.ts";
import { type Db, write } from "../../core/db/open.ts";
import { saveFeatures } from "../../core/features.ts";
import type { ProjectName } from "../../core/project.ts";
import { mergedAfter } from "../../core/runs.ts";
import type { Context, StageRunner, Stages } from "../loop/engine.ts";
import type { Outside } from "../main.ts";

export const PROJECT: ProjectName = { id: "bakery", name: "Corner Bakery, a made-up project" };

/** What happens to the run of a feature. Without any of these it goes straight to the end. */
type Script = {
  /** What the builder asks. */
  question?: Question;
  /** What the builder is stuck on until the owner presses Retry. */
  stuckOn?: string;
  /** What the first review finds. */
  findings?: readonly [string, ...string[]];
  /** What the check says when it fails the first time, and why the fixer finds nothing wrong. */
  failedCheck?: { says: string; reason: string };
};

type Item = {
  id: string;
  title: string;
  waitsFor?: string;
  /** The item file below its heading. */
  text: string;
  script: Script;
};

const ITEMS: readonly Item[] = [
  {
    id: "F1.1",
    title: "Customers can order a cake for a later day",
    text: `Asked for by most customers who call.

## Spec
- **Surface:** the order page, and the list that the bakers print each morning.
- **Out of scope:** paying in advance.

## Acceptance
- a cake can be ordered for tomorrow up to four weeks ahead.
- the morning list shows the cakes of that day.`,
    script: {
      question: {
        text: "How late may a customer order a cake for the next day? The bakers print their list at six in the morning, and the item does not say when orders close.",
        options: [
          {
            label: "Until 18:00 the day before (Recommended)",
            description: "The bakers can still buy what is missing.",
          },
          {
            label: "Until midnight",
            description: "More orders, and now and then a cake that cannot be made.",
          },
          { label: "Two days ahead", description: "Nobody can order for the next day." },
        ],
      },
      findings: [
        "The last day to order is counted in the time zone of the server. A customer who orders just after midnight gets the wrong day.",
        "The morning list leaves out a cake that was ordered twice by the same customer.",
      ],
      failedCheck: {
        says: "The check test failed on GitHub. Its log ends like this:\nstarting the test shop\nerror: port 4000 did not open within 30 seconds",
        reason:
          "The test shop did not start in time, before any test had run. Nothing in the changes has to do with that.",
      },
    },
  },
  {
    id: "F1.2",
    title: "The shop can close for a holiday",
    text: `## Spec
- **Surface:** the settings of the shop, and the order page.

## Acceptance
- on a closed day nothing can be ordered, and the order page says why.`,
    script: {
      // About as long as an agent may make one, for a look at how that reads on a phone.
      question: {
        text: "What should happen to orders that customers have already placed for a day on which the shop then turns out to be closed? The item says that nothing can be ordered for a closed day, but there can be orders from before the owner chose that day, and some of them may have paid for theirs already.",
        options: [
          {
            label: "Keep those orders, and warn the owner about each before closing (Recommended)",
            description:
              "The owner sees the list of orders for that day first, and decides for each of them whether to bake it all the same or to call the customer. Nothing is sent to a customer without the owner.",
          },
          {
            label: "Move each of those orders to the next day on which the shop is open again",
            description:
              "Customers get an email with the new day and can cancel from there. A cake for a birthday would come too late, so some of them will want to call the shop anyway.",
          },
          {
            label: "Cancel those orders, and send each customer an email with an apology",
            description:
              "The quickest way for the shop. A payment that was made goes back within a few days, and the customer has to find another bakery for that day.",
          },
          {
            label: "Refuse to close the shop on a day that has orders already",
            description:
              "The owner has to call each customer and cancel the order by hand before the day can be closed. There are no surprises, but it is slow work before a long holiday.",
          },
        ],
      },
    },
  },
  {
    id: "F1.3",
    title: "A receipt goes out by email",
    text: `## Spec
- **Surface:** the email that goes out after an order.

## Acceptance
- the receipt has the number of the order, the price and the tax.`,
    script: {
      stuckOn:
        "The project does not say which tax goes on a cake and which on coffee, so the receipt cannot be right. Add the two rates to the settings of the shop, then try again.",
    },
  },
  {
    id: "F1.4",
    title: "Customers can cancel an order",
    waitsFor: "F1.1",
    text: `## Spec
- **Surface:** the email that confirms an order.

## Acceptance
- a link in the email cancels the order until the day before.`,
    script: {},
  },
];

const scriptOf = (featureId: string) => ITEMS.find(({ id }) => id === featureId)?.script ?? {};

/** The features as they are after the runs so far. */
function features(db: Db): Feature[] {
  const merged = mergedAfter(db, PROJECT.id, 0);
  return ITEMS.map(({ id, title, waitsFor, text }) => {
    const isDone = merged.includes(id);
    const waits = !isDone && waitsFor !== undefined && !merged.includes(waitsFor);
    const status = isDone ? "done" : "todo";
    return {
      id,
      title,
      group: isDone ? "done" : waits ? "not_ready" : "ready",
      reason: waits ? `waits for ${waitsFor}` : null,
      body: `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\n---\n\n# ${id} — ${title}\n\n${text}\n`,
    };
  });
}

/** The world outside the loop, made up. */
export function scripted(db: Db): Outside {
  const refresh = async () => {
    // Read and saved at once, so that no merge comes between.
    const list = write(db, () => {
      const list = features(db);
      saveFeatures(db, PROJECT.id, { features: list });
      return list;
    });
    return { id: PROJECT.id, features: list };
  };
  return {
    // No agent works here, so there is no container to look at.
    check: async () => {},
    refresh,
    remove: async () => {},
    close: async ({ pr_number }) => ({ kind: "closed", number: pr_number }),
    sender: () => async () => {
      throw new Error("a demo sends no alerts");
    },
    doctor: async () => {
      throw new Error("a demo has nothing to look at");
    },
    begin: () => void refresh(),
  };
}

/** The stages. Each try of one takes `pause` milliseconds. */
export function scriptedStages(pause: number): Stages {
  const work = (ctx: Context) => sleep(pause, undefined, { signal: ctx.signal });
  const has = (ctx: Context, stage: string, kind: string) =>
    ctx.events().some((event) => event.stage === stage && event.kind === kind);

  const build: StageRunner = async (run, ctx) => {
    const { question, stuckOn } = scriptOf(run.feature_id);
    const isBack = has(ctx, "build", "answer") || has(ctx, "build", "retry");
    if (!isBack) ctx.note("A builder starts on the feature");
    await work(ctx);
    if (question && !ctx.answer()) return { kind: "asked", toolUseId: "toolu_demo", question };
    if (stuckOn && !isBack) return { kind: "stuck", reason: stuckOn };
    ctx.note(
      "The builder is done",
      "It does what the item asks for, with a test for each line under Acceptance.",
    );
    return { kind: "done" };
  };

  const review: StageRunner = async (run, ctx) => {
    ctx.note("A reviewer looks at the work");
    await work(ctx);
    const { findings } = scriptOf(run.feature_id);
    return findings && !has(ctx, "review", "findings")
      ? { kind: "findings", findings }
      : { kind: "done" };
  };

  const fix: StageRunner = async (run, ctx) => {
    ctx.note("A fixer starts on what was found");
    await work(ctx);
    const { failedCheck } = scriptOf(run.feature_id);
    const found = ctx.events().findLast(({ kind }) => kind === "findings");
    if (failedCheck && found?.stage === "checks") {
      return { kind: "nothing_to_fix", reason: failedCheck.reason };
    }
    ctx.note("The fixer is done", "Each of the problems is put right, with a test that shows it.");
    return { kind: "done" };
  };

  const publish: StageRunner = async (run, ctx) => {
    await work(ctx);
    ctx.save({ pr_number: 40 + run.id, pushed_at: clock.now() });
    return { kind: "done" };
  };

  const checks: StageRunner = async (run, ctx) => {
    const { failedCheck } = scriptOf(run.feature_id);
    const runsAgain = has(ctx, "fix", "nothing_to_fix");
    if (runsAgain) ctx.note("The failed check is run again");
    await work(ctx);
    if (failedCheck && !runsAgain) return { kind: "findings", findings: [failedCheck.says] };
    if (runsAgain) ctx.note("The check passed this time");
    return { kind: "merging" };
  };

  const merge: StageRunner = async (_, ctx) => {
    await work(ctx);
    return { kind: "merged" };
  };

  return { build, review, fix, publish, checks, merge };
}
