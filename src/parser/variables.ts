/** Variables set by the command, which can change where a later install goes. */
import { isUnsafeInstallVariable } from "../tools.ts";
import { mentionsPackageManager } from "./names.ts";
import { type Assignment, type ProgramCall, parseAssignment } from "./program-call.ts";
import { ITEM_SETTERS, VARIABLE_SETTERS } from "./programs.ts";

export class Variables {
  /** The first one that changes the registry, the proxy or what is loaded into an install. */
  firstUnsafe: string | null = null;
  changesPath = false;
  /** One of them holds the name of a package manager: `p=npm`. */
  holdsManager = false;

  note(call: ProgramCall): void {
    const assignments = findAssignments(call);
    for (const { name, value } of assignments) {
      const variable = name.replace(/^env:/i, "");
      if (variable.toUpperCase() === "PATH") this.changesPath = true;
      else if (this.firstUnsafe === null && isUnsafeInstallVariable(variable, value))
        this.firstUnsafe = variable;
    }
    // Thousands of variables can share one long value: read it once
    const values = new Set(assignments.map((assignment) => assignment.value));
    this.holdsManager ||= [...values].some((value) => mentionsPackageManager(value));
  }
}

function findAssignments(call: ProgramCall): Assignment[] {
  const { segment, env, name, argTexts } = call;
  // PowerShell: `$x = ...`
  const assigned = segment.raw.slice(0, 400).replace(/^[^=]*=/, "");
  const found = [...segment.assigns.map((variable) => ({ name: variable, value: assigned })), ...env];
  if (VARIABLE_SETTERS.has(name)) {
    found.push(...argTexts.map(parseAssignment).filter((assignment) => assignment !== null));
  }
  if (ITEM_SETTERS.has(name) || /^\[(?:System\.)?Environment\]/i.test(call.program?.text ?? "")) {
    const value = argTexts.join(" ");
    found.push(...argTexts.filter((arg) => /^env:/i.test(arg)).map((arg) => ({ name: arg, value })));
  }
  return found;
}
