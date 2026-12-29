import type { Migration } from "../open.ts";
import { meta } from "./0001-meta.ts";
import { appAndRunner } from "./0002-app-and-runner.ts";
import { devices } from "./0003-devices.ts";
import { features } from "./0004-features.ts";
import { runs } from "./0005-runs.ts";
import { questions } from "./0006-questions.ts";
import { alerts } from "./0007-alerts.ts";

/** In order: a database whose schema number is n has had the first n. */
export const MIGRATIONS: readonly Migration[] = [
  meta,
  appAndRunner,
  devices,
  features,
  runs,
  questions,
  alerts,
];
