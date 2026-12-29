import type { Migration } from "../open.ts";
import { meta } from "./0001-meta.ts";
import { appAndRunner } from "./0002-app-and-runner.ts";
import { devices } from "./0003-devices.ts";
import { features } from "./0004-features.ts";
import { runs } from "./0005-runs.ts";
import { questions } from "./0006-questions.ts";
import { alerts } from "./0007-alerts.ts";

/**
 * In order: a database whose schema number is n has had the first n.
 *
 * When an update is undone, the version before reads what the owner took back from the tables of the
 * new one (`carryOver` in ../undo.ts). A migration that renames or removes one of these makes that
 * impossible, and then both programs stay off: the `id` of `devices`; the `device_id` of
 * `push_subscriptions`; the `code_hash` of `pairing_codes`; `id`, `kind`, `payload`, `sent_at`,
 * `withdrawn_at`, `claimed_at` and `answered_at` of `commands`; `id` and `answered_at` of `questions`. An update
 * also reads `version` and `beat_at` of `runner_status` there, to see whether the new runner works.
 */
export const MIGRATIONS: readonly Migration[] = [
  meta,
  appAndRunner,
  devices,
  features,
  runs,
  questions,
  alerts,
];
