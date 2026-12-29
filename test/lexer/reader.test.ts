import assert from "node:assert/strict";
import test from "node:test";
import { type Reader, readCommandLine, type Shell } from "../../src/lexer/reader.ts";
import { type Dialect, lex, type Segment } from "../../src/lexer.ts";

/** What the three shells share: the loop over the rules, substitutions, and the form of the result. */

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

test("every shell gives new objects with the same fields in the same order", () => {
  const fields = "raw words redirects precedingOperator stdin substitutions assigns dynamicCall called";
  for (const dialect of ["bash", "powershell", "cmd"] satisfies Dialect[]) {
    const [first] = lex("a b", dialect).segments;
    assert.deepEqual(Object.keys(first ?? {}), fields.split(" "));
    assert.deepEqual(Object.keys(first?.words[0] ?? {}), ["raw", "text", "quoted", "dynamic", "glob"]);
    assert.deepEqual(lex("a b", dialect).segments, [first]);
  }
});

test("the text of each command is kept as written", () => {
  const raw = (source: string, dialect: Dialect = "bash"): string[] =>
    lex(source, dialect).segments.map((s) => s.raw);
  assert.deepEqual(raw(" a 'b' && c # x\n d>f "), ["a 'b'", "c # x", "d>f"]);
  assert.deepEqual(raw("a; & b c", "powershell"), ["a", "& b c"]);
  assert.deepEqual(raw("a & b", "cmd"), ["a", "b"]);
  assert.deepEqual(
    lex("a 'b'c", "bash").segments[0]!.words.map((w) => w.raw),
    ["a", "'b'c"],
  );
});

test("too deep nesting is refused, not guessed", () => {
  assert.throws(() => lex("${".repeat(45_000), "bash"), RangeError);
});
