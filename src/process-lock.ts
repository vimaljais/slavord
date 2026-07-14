import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

export function acquireProcessLock(name: string): () => void {
  const runtimeDirectory = resolve(".runtime");
  const path = resolve(runtimeDirectory, `${name}.pid`);
  mkdirSync(runtimeDirectory, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const descriptor = openSync(path, "wx");
      writeFileSync(descriptor, String(process.pid));
      closeSync(descriptor);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          if (readFileSync(path, "utf8").trim() === String(process.pid)) {
            unlinkSync(path);
          }
        } catch {
          // The lock was already removed.
        }
      };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
        throw error;
      }
      const existingPid = readExistingPid(path);
      if (existingPid !== undefined && isRunning(existingPid)) {
        throw new Error(`Another ${name} process is already running with PID ${existingPid}.`);
      }
      unlinkSync(path);
    }
  }
  throw new Error(`Could not acquire the ${name} process lock.`);
}

function readExistingPid(path: string): number | undefined {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}