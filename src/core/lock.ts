import Database from "better-sqlite3";

/**
 * Lets one program at a time hold the lock in the file `path`, for as long as its process lives: the
 * system lets go of it when that dies, however it dies. Throws `taken` when another one has it.
 */
export function holdLock(path: string, taken: string): void {
  const lock = new Database(path, { timeout: 0 });
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") {
      throw new Error(taken, { cause: error });
    }
    throw error;
  }
  // Also keeps `lock` in use: it would be closed, and the lock let go, once nothing refers to it.
  process.on("exit", () => lock.close());
}
