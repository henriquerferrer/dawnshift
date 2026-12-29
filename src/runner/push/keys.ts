import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateVAPIDKeys } from "web-push";
import { z } from "zod";

/** What a push service knows this copy of Dawnshift by, in base64url. */
const Keys = z.object({
  publicKey: z.string().regex(/^B[\w-]{86}$/),
  privateKey: z.string().regex(/^[\w-]{43}$/),
});
export type Keys = z.infer<typeof Keys>;

/** The keys in the data folder `dir`, made there when it has none. The app gets the public one alone. */
export function pushKeys(dir: string): Keys {
  const path = join(dir, "push-keys.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return makeKeys(path);
  }
  try {
    return Keys.parse(JSON.parse(text));
  } catch {
    // Without the cause, which could show the private key.
    throw new Error(`cannot use ${path}: it does not hold a pair of keys`);
  }
}

function makeKeys(path: string): Keys {
  const keys = generateVAPIDKeys();
  // Under its own name only when it is whole: a runner that dies here leaves nothing half written.
  const draft = `${path}.new`;
  writeFileSync(draft, `${JSON.stringify(keys)}\n`, { mode: 0o600 });
  renameSync(draft, path);
  return keys;
}
