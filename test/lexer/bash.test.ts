import assert from "node:assert/strict";
import test from "node:test";
import { decodeAnsiC } from "../../src/lexer/ansi-c.ts";
import { lex, type Segment } from "../../src/lexer.ts";
import { type Reading, readAll } from "./notation.ts";

/** How bash reads a line. notation.ts explains the short form. scripts/fuzz-parser.mjs compares with real shells. */

const READINGS: Reading[] = [
  ["a b", "[a] [b]"],
  ["a  \t b ", "[a] [b]"],
  ["a;b", "[a] / (;) [b]"],
  ["a & b", "[a] / (&) [b]"],
  ["a && b || c | d |& e", "[a] / (&&) [b] / (||) [c] / (|) [d] / (|&) [e]"],
  ["a;;b", "[a] / (;;) [b]"],
  ["a\nb", "[a] / (\\n) [b]"],
  ["a\r\nb", "[a] / (\\n) [b]"],
  ["a &\nb", "[a] / (&) [b]"],
  ["a |\n\n b", "[a] / (|) [b]"],
  ["a;\nb", "[a] / (\\n) [b]"],
  ["(a) b", "(() [a] / ()) [b]"],
  ["{ a; }", "({) [a]"],
  ["{a b}", "[{a] [b}]"],
  ["a{b", "[a{b]"],
  ["a }", "[a]"],
  ["f() { a; }", "({) [a] fn:f"],
  ["f ( ) { a; }", "({) [a] fn:f"],
  ["function f { a; }", "[function] [f] / ({) [a]"],
  ["a(b)", "[a]g / (() [b]"],
  ["'a b' \"c d\"", "[a b]q [c d]q"],
  ["a'b'\"c\"", "[abc]q"],
  ["''", "[]q"],
  ["'a", "[a]q ?unterminated quote"],
  ['"a', "[a]q ?unterminated quote"],
  ["a\\ b", "[a b]q"],
  ["a\\", "[a]q ?a backslash at the end"], // it swallows what an agent adds on the next line
  ["a\\\nb", "[ab]"],
  ["a\\\r\nb", "[ab] ?a backslash before a Windows newline"],
  ['"a\\\nb"', "[ab]q"],
  ['"a\\$b\\`\\"\\\\\\c"', '[a$b`"\\\\c]q'],
  ["$'a\\tb\\x41\\u0042\\103\\'c'", "[a\tbABC'c]q ?$'...' with an escaped quote ends elsewhere in plain sh"],
  ["$'\\U0001F600\\?\\\"\\q'", '[\ud83d\ude00?"q]q'],
  ["$'a", "[a]q ?unterminated quote"],
  ['$"a b"', "[a b]q"],
  ["\"$'a'\"", "[$'a']q"],
  ["$a $1 $@ $$", "[$a]d [$1]d [$@]d [$$]d"],
  ['"$a"', "[$a]qd"],
  ["a$", "[a$]"],
  ["$", "[$]"],
  ["$(a b) c", "[$(a b)]d [c] $<a b>"],
  ['"$(a "b)" c)"', '[$(a "b)" c)]qd $<a "b)" c>'],
  ["$(a (b) c)", "[$(a (b) c)]d $<a (b) c>"],
  ["$(a ')' b)", "[$(a ')' b)]d $<a ')' b>"],
  ["$(a \\) b)", "[$(a \\) b)]d $<a \\) b>"],
  ["$(a", "[$(a]d $<a> ?unterminated ( )"],
  ["$(a 'b)", "[$(a 'b)]d $<a 'b)> ?unterminated ( )"],
  ["${a} b", "[${a}]d [b]"],
  ["${a:-$(b)} c", "[${a:-$(b)}]d [c] $<b>"],
  ["${a:-`b`}", "[${a:-`b`}]d $<b>"],
  ["${a:-{x}} b", "[${a:-{x}}]d [b]"],
  ["${a:-\\}} b", "[${a:-\\}}]d [b]"],
  ["${a", "[${a]d ?unterminated ${ }"],
  ["`a \\`b\\`` c", "[`a \\`b\\``]d [c] $<a `b`>"],
  ["`a", "[`a]d $<a> ?unterminated backtick"],
  ['"`a`"', "[`a`]qd $<a>"],
  ["# a\nb", "(\\n) [b]"],
  ["a #b", "[a]"],
  ["a#b", "[a#b]"],
  ["a # 'x", "[a]"],
  ["a > f", "[a] >f!"],
  ["a >> f b", "[a] [b] >>f!"],
  ["a >| f", "[a] >|f!"],
  ["a 2>f", "[a] >f!"],
  ["a2>f", "[a2] >f!"],
  ["a {fd}>f", "[a] >f!"],
  ["'2'>f", "[2]q >f!"],
  ["a &>f", "[a] / (&>) >f!"],
  ["a >&2", "[a] >&2"],
  ["a 2>&1 b", "[a] [b] >&1"],
  ["a >&-", "[a] >&-"],
  ["a >&f", "[a] >&f!"],
  ["a <f", "[a] <f"],
  ["a <&3", "[a] <&3"],
  ["a <>f", "[a] <>f!"],
  ["a >/dev/null", "[a] >/dev/null"],
  ["a > /dev/stderr", "[a] >/dev/stderr"],
  ["a >", "[a] ?redirection without a target"],
  ["a > > f", "[a] >f! ?redirection without a target"],
  ["a <(b c)", "[a] [<(b c)]d $<b c>"],
  ["a >(b)", "[a] [>(b)]d $<b>"],
  ["a > f b", "[a] [b] >f!"],
  ["a <<E\nx\nE\nb", '[a] <"" <"x\\n" / (\\n) [b]'],
  ["a <<'E'\n$(x)\nE", '[a] <"" <"$(x)\\n"'],
  ["a <<E\n$(x) `y`\nE", '[a] <"" <"$(x) `y`\\n" / $<x> / $<y>'],
  ["a <<-E\n\tx\n\tE\nb", '[a] <"" <"x\\n" / (\\n) [b]'],
  ["a <<E b\nx\nE", '[a] [b] <"" <"x\\n"'],
  ['a <<"E F"\nx\nE F', '[a] <"" <"x\\n"'],
  ["a <<\\E\n$(x)\nE", '[a] <"" <"$(x)\\n"'],
  ["a <<E\nx", '[a] <"" <"x\\n" ?unterminated heredoc'],
  ["a <<", "[a] ?unreadable heredoc"],
  ["a <<A <<B\n1\nA\n2\nB", '[a] <"" <"" <"1\\n" <"2\\n"'],
  ["a <<E\r\nx\r\nE\r\nb", '[a] <"" <"x\\n" / (\\n) [b]'],
  ["a <<<x", '[a] <"x"'],
  ['a <<< "x y" b', '[a] [b] <"x y"'],
  ["a* b? [c] [ [[", "[a*]g [b?]g [[c]]g [[] [[[]"],
  ["{a,b} {1..3} {a} '{a,b}'x", "[{a,b}]g [{1..3}]g [{a}] [{a,b}x]q"],
  ['"{a,b}"', "[{a,b}]q"],
  ["=npm a=b =", "[=npm] [a=b] [=]"],
  ["a=b c", "[a=b] [c]"],
  ["!", "[!]"],
  ["@a", "[@a]"],
  ['$(a "b\\")" c) d', '[$(a "b\\")" c)]d [d] $<a "b\\")" c>'],
  ["${a:-\\{} b", "[${a:-\\{}]d [b]"],
  ["a <<E; b\n\tx\nE", '[a] <"" <"\\tx\\n" / (;) [b]'],
  ["a > f 2>g", "[a] >f! >g!"],
  ["a* >f b", "[a*]g [b] >f!"],
  ["$a>f b", "[$a]d [b] >f!"],
  ["a=$(b); c", "[a=$(b)]d $<b> / (;) [c]"],
  ["a <<E # x\nb\nE\nc", '[a] <"" <"b\\n" / (\\n) [c]'],
];

test("bash reads quotes, operators, redirections and substitutions like this", () => {
  assert.deepEqual(readAll(READINGS, "bash"), READINGS);
});

const words = (segment: Segment | undefined): string[] => (segment?.words ?? []).map((word) => word.text);

test("the commands inside a heredoc run before the next line", () => {
  const { segments } = lex("a <<A <<'B' | b\n$(x)\nA\n$(y)\nB\nc", "bash");
  assert.deepEqual(segments.map(words), [["a"], ["b"], [], ["c"]]);
  assert.deepEqual(segments[0]?.stdin, ["", "", "$(x)\n", "$(y)\n"]);
  assert.deepEqual(segments[2]?.substitutions, ["x"], "a quoted end mark leaves $(y) as text");
  assert.deepEqual(lex("a <<E", "bash").problems, ["unterminated heredoc"]);
});

test("the word before the parentheses is the name of a function", () => {
  assert.deepEqual(lex("a; f( ) { b; }", "bash").functions, ["f"]);
  assert.deepEqual(lex("() b", "bash").functions, []);
  assert.deepEqual(lex("f(b)", "bash").functions, []);
});

test("the escapes of $'...' are decoded as bash does it", () => {
  assert.equal(decodeAnsiC("\\x6e\\160\\u006d \\U0000006e"), "npm n");
  assert.equal(decodeAnsiC("\\n\\t\\r\\\\\\'\\\"\\?"), "\n\t\r\\'\"?");
  assert.equal(decodeAnsiC("\\x6ee\\1601\\u6e"), "nep1n", "a code ends after its last digit");
  assert.equal(decodeAnsiC("a\\UFFFFFFFFb"), "ab", "not a character");
});
