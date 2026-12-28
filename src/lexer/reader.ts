import type { LexResult, Segment, Word } from "./types.ts";

/**
 * Reads something that starts at the current position and returns true, or returns false and changes
 * nothing.
 */
export type Rule = (reader: Reader) => boolean;

/** What makes one shell different from the others. */
export interface Shell {
  /** Tried in this order at every position, until one of them reads something. */
  rules: Rule[];
  /** Last look at a complete word, before it is stored. */
  finishWord?: (word: Word, reader: Reader) => void;
  /** Its name for the null device, besides `NULL_DEVICES`. */
  nullDevice?: string;
}

interface OpenRedirect {
  op: string;
  /** `>`, not `<`. */
  writes: boolean;
  /** `>&`: a number after it is another stream, not a file. */
  copiesStream: boolean;
}

/** A bash heredoc whose body has not been reached yet. */
export interface Heredoc {
  delimiter: string;
  /** `<<-`: tabs at the start of its lines do not count. */
  stripTabs: boolean;
  /** The shell runs the `$(...)` in the body. */
  expands: boolean;
  /** Input of the command that the heredoc belongs to. */
  stdin: string[];
}

/** Letters, digits and `_` are not special in any shell. Reading a run of them at once is only faster. */
const LETTERS = /\w+/y;

const NULL_DEVICES = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "$null"];

/**
 * A position in the command line, and what has been read up to there. The rules of each shell decide
 * what the characters mean; this class puts the words, redirections and commands together.
 */
export class Reader {
  readonly source: string;
  position = 0;

  readonly segments: Segment[] = [];
  readonly functions: string[] = [];
  readonly problems: string[] = [];
  /** Only bash has them. */
  heredocs: Heredoc[] = [];

  /** The command that is being read. */
  segment = newSegment("");
  /** No word has started since the last operator. */
  atCommandStart = true;
  private segmentStart = 0;

  /** The word that is being read. It is there before its first character, so that a rule can mark it. */
  word = newWord();
  inWord = false;
  private wordStart = 0;

  /** The next word is the target of this redirection. */
  private openRedirect: OpenRedirect | null = null;
  private readonly shell: Shell;

  constructor(source: string, shell: Shell) {
    this.source = source;
    this.shell = shell;
  }

  get atEnd(): boolean {
    return this.position >= this.source.length;
  }

  get char(): string {
    return this.source.charAt(this.position);
  }

  get next(): string {
    return this.source.charAt(this.position + 1);
  }

  get redirectNeedsTarget(): boolean {
    return this.openRedirect !== null;
  }

  lookingAt(text: string): boolean {
    return this.source.startsWith(text, this.position);
  }

  /** What `pattern` (with the `y` flag) finds exactly at the current position. */
  match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.position;
    return pattern.exec(this.source);
  }

  /** Index of the next `text`, `from` that index on. Without one: the end of the source, and a problem. */
  findClosing(text: string, from: number, problem: string): number {
    const index = this.source.indexOf(text, from);
    if (index >= 0) return index;
    this.problems.push(problem);
    return this.source.length;
  }

  skipTo(index: number): void {
    this.position = Math.min(index, this.source.length);
  }

  skip(length: number): void {
    this.skipTo(this.position + length);
  }

  /** The newline itself is still to be read. */
  skipToLineEnd(): void {
    const newline = this.source.indexOf("\n", this.position);
    this.skipTo(newline < 0 ? this.source.length : newline);
  }

  /** Everything up to `end` belongs to the current word and means `text`. */
  takeTo(end: number, text = this.source.slice(this.position, end)): void {
    if (!this.inWord) {
      this.inWord = true;
      this.wordStart = this.position;
      this.atCommandStart = false;
    }
    this.word.text += text;
    this.skipTo(end);
  }

  /** The next `length` characters belong to the current word and mean `text`. */
  take(length: number, text?: string): void {
    this.takeTo(this.position + length, text);
  }

  /** Reads what comes next with the first rule that knows it. If none does, it is a letter of a word. */
  readWith(rules: Rule[]): void {
    const letters = this.match(LETTERS);
    if (letters) {
      this.take(letters[0].length, letters[0]);
      return;
    }
    for (const rule of rules) if (rule(this)) return;
    this.take(1);
  }

  endWord(): void {
    if (!this.inWord) return;
    const { word } = this;
    this.inWord = false;
    this.word = newWord();
    word.raw = this.source.slice(this.wordStart, this.position);
    if (word.raw === "[" || word.raw === "[[") word.glob = false; // the test command
    this.shell.finishWord?.(word, this);
    if (this.openRedirect) this.closeRedirect(this.openRedirect, word);
    else this.segment.words.push(word);
  }

  /** The current word was not an argument. Its `quoted` mark stays, and passes to the next word. */
  dropWord(): void {
    this.inWord = false;
    this.word = { ...newWord(), quoted: this.word.quoted };
  }

  /** In `2>log`, `2` names a stream. In `a2>log` or `'2'>log` it is part of an argument. */
  endWordBeforeRedirect(streamName: RegExp): void {
    const raw = this.source.slice(this.wordStart, this.position);
    if (this.inWord && !this.word.quoted && streamName.test(raw)) this.dropWord();
    else this.endWord();
  }

  startRedirect(redirect: OpenRedirect): void {
    if (this.openRedirect) this.problems.push("redirection without a target");
    this.openRedirect = redirect;
  }

  private closeRedirect({ op, writes, copiesStream }: OpenRedirect, target: Word): void {
    this.openRedirect = null;
    if (op === "<<<") {
      this.segment.stdin.push(target.text);
      return;
    }
    const toStream = copiesStream && /^(?:\d+-?|-)$/.test(target.text);
    const file = target.text.toLowerCase();
    const discarded = NULL_DEVICES.includes(file) || file === this.shell.nullDevice;
    this.segment.redirects.push({ op, target, writesFile: writes && !toStream && !discarded });
  }

  /** The command ends here, and `operator` joins it with the next one. */
  endSegment(operator: string): void {
    this.endWord();
    if (this.openRedirect) {
      this.openRedirect = null;
      this.problems.push("redirection without a target");
    }
    const { segment } = this;
    const empty = isEmpty(segment);
    if (!empty) {
      segment.raw = this.source.slice(this.segmentStart, this.position).trim();
      this.segments.push(segment);
    }
    // `a |<newline>b`: the pipe still applies to the next command
    const continues = empty && operator === "\n" && /^[&|]+$/.test(segment.precedingOperator);
    this.segment = newSegment(continues ? segment.precedingOperator : operator);
    this.atCommandStart = true;
  }

  startSegment(): void {
    this.segmentStart = this.position;
  }

  /** An operator of `length` characters: the end of a command and the start of the next one. */
  takeOperator(operator: string, length = operator.length): void {
    this.endSegment(operator);
    this.skip(length);
    this.startSegment();
  }
}

function newWord(): Word {
  return { raw: "", text: "", quoted: false, dynamic: false, glob: false };
}

export function newSegment(precedingOperator: string): Segment {
  return {
    raw: "",
    words: [],
    redirects: [],
    precedingOperator,
    stdin: [],
    substitutions: [],
    assigns: [],
    dynamicCall: false,
    called: false,
  };
}

function isEmpty({ words, redirects, stdin, substitutions, assigns, dynamicCall }: Segment): boolean {
  return !dynamicCall && [words, redirects, stdin, substitutions, assigns].every((list) => list.length === 0);
}

export function readCommandLine(source: string, shell: Shell): LexResult {
  const reader = new Reader(source, shell);
  while (!reader.atEnd) reader.readWith(shell.rules);
  reader.endSegment("");
  if (reader.heredocs.length > 0) reader.problems.push("unterminated heredoc");
  return { segments: reader.segments, functions: reader.functions, problems: reader.problems };
}
