/**
 * What package managers do with their arguments.
 *
 * - `tools/managers.ts`: the facts, as lists of commands and options per package manager.
 * - `tools/subcommand.ts`: does this command line install something?
 * - `tools/redirects.ts`: does it change where packages come from?
 * - `tools/plain-install.ts`: is it an install that Safe Chain can check in full?
 */
export { ALL_PACKAGE_MANAGERS, DIRECT_EXEC_TOOLS, PYTHON_MODULE_MANAGERS } from "./tools/managers.ts";
export { findNonRegistrySource, isSimpleInstall } from "./tools/plain-install.ts";
export { changesRegistryConfig, findUnsafeInstallFlag, isUnsafeInstallVariable } from "./tools/redirects.ts";
export { detectSubcommand, isHelpOrVersionOnly, subcommandIndex } from "./tools/subcommand.ts";
