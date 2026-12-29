/**
 * What package managers do with their arguments.
 *
 * - `tools/managers.ts`: the facts, as lists of commands and options per package manager.
 * - `tools/subcommand.ts`: does this command line install something?
 * - `tools/redirecting-options.ts` and `tools/redirecting-settings.ts`: does it change where packages
 *   come from?
 * - `tools/plain-install.ts`: is it an install that Safe Chain can check in full?
 */
export { ALL_PACKAGE_MANAGERS, DIRECT_EXEC_TOOLS, PYTHON_MODULE_MANAGERS } from "./tools/managers.ts";
export { findNonRegistrySource, hasPlainArguments } from "./tools/plain-install.ts";
export { findUnsafeInstallFlag } from "./tools/redirecting-options.ts";
export { changesRegistryConfig, isUnsafeInstallVariable } from "./tools/redirecting-settings.ts";
export { detectSubcommand, isHelpOrVersionOnly, subcommandIndex } from "./tools/subcommand.ts";
