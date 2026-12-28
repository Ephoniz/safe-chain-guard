import fs from "node:fs";
import path from "node:path";

/** The content of a settings file. It belongs to the agent and its user, so nothing in it is certain. */
export type Settings = Record<string, unknown>;

/** A missing or empty file has no settings yet. Anything else that is not a JSON object is an error. */
export function readSettings(filePath: string): Settings {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed as Settings;
}

/** Writes to a new file and renames it, so that a crash cannot leave half a file. Keeps the old one as `.bak`. */
export function writeSettings(filePath: string, settings: Settings): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const newFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const replacesFile = fs.existsSync(filePath);
  // Settings can hold tokens: keep the owner's permissions, and start private
  const mode = replacesFile ? fs.statSync(filePath).mode & 0o777 : 0o600;
  fs.writeFileSync(newFile, `${JSON.stringify(settings, null, 2)}\n`, { encoding: "utf8", mode });
  fs.chmodSync(newFile, mode);
  if (replacesFile) {
    try {
      fs.copyFileSync(filePath, `${filePath}.bak`);
    } catch {
      // The backup is a courtesy: not having one is no reason to stop
    }
  }
  fs.renameSync(newFile, filePath);
}
