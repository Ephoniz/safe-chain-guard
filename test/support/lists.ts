/** Long lists are easier to read as text. */
export const words = (text: string): string[] => text.trim().split(/\s+/);

/** One item per line. */
export const lines = (text: string): string[] => text.trim().split(/\s*\n\s*/);

/** `numbered(3, (i) => \`f\${i}\`)` is "f0 f1 f2". */
export const numbered = (count: number, name: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => name(index)).join(" ");

/** For messages: cuts a long command in the middle. */
export const shorten = (command: string): string =>
  command.length > 200 ? `${command.slice(0, 120)} ... ${command.slice(-60)}` : command;
