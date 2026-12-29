import { clock } from "../../core/clock.ts";
import type { Feature } from "../../core/contract.ts";
import type { Db } from "../../core/db/open.ts";
import { saveFeatures } from "../../core/features.ts";
import { listFeatures } from "./features.ts";
import { readProject } from "./project.ts";

const REFRESH_EVERY = 10 * 60_000;

/** The project's id, and its features as they are now. */
export type Fresh = { id: string; features: Feature[] };

/** Reads the project's features and saves them. A failure is saved as well, and then thrown. */
export async function refresh(db: Db, dir: string): Promise<Fresh> {
  const project = readProject(dir);
  const readAt = clock.now();
  try {
    const features = await listFeatures(project);
    saveFeatures(db, project.id, { features, readAt });
    return { id: project.id, features };
  } catch (error) {
    saveFeatures(db, project.id, { reason: (error as Error).message });
    throw error;
  }
}

/** Refreshes now and every ten minutes. Returns a way to stop. */
export function keepFresh(db: Db, dir: string): () => void {
  const again = () => {
    refresh(db, dir).catch((error: Error) => console.error(error.message));
  };
  again();
  const timer = setInterval(again, REFRESH_EVERY);
  return () => clearInterval(timer);
}
