import assert from "node:assert/strict";
import test from "node:test";
import { decodeAnsiC } from "../src/lexer/ansi-c.ts";
import { type Reader, readCommandLine, type Shell } from "../src/lexer/reader.ts";
import { type Dialect, lex, type Segment } from "../src/lexer.ts";

/** The pieces of the lexer on their own. test/lexer.test.ts has the reading of each shell. */

const words = (segment: Segment | undefined): string[] => (segment?.words ?? []).map((word) => word.text);

test("a shell is a list of rules: the first one that reads something wins", () => {
  const shell: Shell = {
    rules: [
      function doubleComma(reader: Reader): boolean {
        if (!reader.lookingAt(",,")) return false;
        reader.takeOperator(",,");
        return true;
      },
      function comma(reader: Reader): boolean {
        if (reader.char !== ",") return false;
        reader.endWord();
        reader.skip(1);
        return true;
      },
    ],
    finishWord(word, reader) {
      if (word.raw === "bad") reader.problems.push("a bad word");
    },
  };
  const { segments, problems } = readCommandLine("a-1,b,,bad", shell);
  assert.deepEqual(segments.map(words), [["a-1", "b"], ["bad"]]);
  assert.deepEqual(
    segments.map((segment) => [segment.raw, segment.precedingOperator]),
    [
      ["a-1,b", ""],
      ["bad", ",,"],
    ],
  );
  assert.deepEqual(problems, ["a bad word"]);
});

test("a substitution ends where the shell's own rules say", () => {
  const inside = (source: string, dialect: Dialect): string[] =>
    lex(source, dialect).segments.flatMap((segment) => segment.substitutions);
  assert.deepEqual(inside("a $(b (c) ')' \")\" $(d)) e)", "bash"), ["b (c) ')' \")\" $(d)"]);
  assert.deepEqual(inside("a $(b # it's\n) c", "bash"), ["b # it's\n"]);
  assert.deepEqual(inside("a $(b <<'E'\nit's :)\nE\n) c", "bash"), ["b <<'E'\nit's :)\nE\n"]);
  assert.deepEqual(inside("a $(b <# it's :) #>) c", "powershell"), ["b <# it's :) #>"]);
  assert.deepEqual(inside("a $(@'\nit's :)\n'@) c", "powershell"), ["@'\nit's :)\n'@"]);
  assert.deepEqual(
    inside("a $((1 << (2 + 3))) $((b[$(c)])) d", "bash"),
    ["c"],
    "arithmetic holds no command",
  );
});

test("the escapes of $'...'", () => {
  assert.equal(decodeAnsiC("\\x6e\\160\\u006d \\U0000006e"), "npm n");
  assert.equal(decodeAnsiC("\\n\\t\\r\\\\\\'\\\"\\?"), "\n\t\r\\'\"?");
  assert.equal(decodeAnsiC("\\x6ee\\1601\\u6e"), "nep1n", "a code ends after its last digit");
  assert.equal(decodeAnsiC("a\\UFFFFFFFFb"), "ab", "not a character");
});

test("every shell gives new objects with the same fields in the same order", () => {
  const fields = "raw words redirects precedingOperator stdin substitutions assigns dynamicCall called";
  for (const dialect of ["bash", "powershell", "cmd"] satisfies Dialect[]) {
    const [first] = lex("a b", dialect).segments;
    assert.deepEqual(Object.keys(first ?? {}), fields.split(" "));
    assert.deepEqual(Object.keys(first?.words[0] ?? {}), ["raw", "text", "quoted", "dynamic", "glob"]);
    assert.deepEqual(lex("a b", dialect).segments, [first]);
  }
});

test("bash heredocs: the commands inside run before the next line", () => {
  const { segments } = lex("a <<A <<'B' | b\n$(x)\nA\n$(y)\nB\nc", "bash");
  assert.deepEqual(segments.map(words), [["a"], ["b"], [], ["c"]]);
  assert.deepEqual(segments[0]?.stdin, ["", "", "$(x)\n", "$(y)\n"]);
  assert.deepEqual(segments[2]?.substitutions, ["x"], "a quoted end mark leaves $(y) as text");
  assert.deepEqual(lex("a <<E", "bash").problems, ["unterminated heredoc"]);
});

test("bash functions: the word before the parentheses is the name", () => {
  assert.deepEqual(lex("a; f( ) { b; }", "bash").functions, ["f"]);
  assert.deepEqual(lex("() b", "bash").functions, []);
  assert.deepEqual(lex("f(b)", "bash").functions, []);
});

test("PowerShell: an assignment is only read where a command can start", () => {
  const assigns = (source: string): string[][] =>
    lex(source, "powershell").segments.map((segment) => segment.assigns);
  assert.deepEqual(assigns("$x = a"), [["x"]]);
  assert.deepEqual(assigns("& $x = a"), [["x"]]);
  assert.deepEqual(assigns("a $x = b"), [[]]);
  assert.deepEqual(assigns("> f $x = a"), [[]]);
  assert.deepEqual(assigns("a | $x = b"), [[], ["x"]]);
});

test("too deep nesting is refused, not guessed", () => {
  assert.throws(() => lex("${".repeat(45_000), "bash"), RangeError);
});
