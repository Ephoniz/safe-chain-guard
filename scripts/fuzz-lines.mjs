// The command lines that fuzz-parser.mjs tries, made in two ways:
//
//   phrases   whole commands and pieces of syntax in any order. Finds missing features.
//   traps     an install in one of the gaps of a construct (`echo $(_)_`, a heredoc, a comment...),
//             with special characters in the others. Finds places where the guard sees the end of a
//             text, a comment or a substitution somewhere else than the shell.

const PHRASES = [
  ..."npm|install|npm install x|npm i x|x|echo|evil|-D|-|1|'|\"|\\|`|$|#| # |(|)|{|}".split("|"),
  ...[" ", " ", " ", " ", " ", "\n", ";", "&", "&&", "|", ">", ">>", "2>", "2>&1", "log"],
  ...["'a b'", '"a b"', "it's", "$(", "${", "@", "=", ",", "*", "a=", "~"],
];
const BASH_PHRASES = [
  ...PHRASES,
  ...["\\\n", "\\'", '\\"', "$'", "$'\\''", "<<E\n", "\nE\n", "<<'E'\n", "<<-E\n\t", "<<<"],
  ...["&>", ">&2", ">|", "<", "<(", "/dev/null", "||", "!", "eval ", "sh -c ", "env ", "command "],
  ...["time ", "if ", "then ", "fi", "f()", "$((", "))", "${a:-", "((", "[[", "]]", "n''pm"],
  ...["{npm,i,x}", "true", "exec ", "case x in x) ", ";;", "esac", "\\\r\n", "$'\\x{6e}pm'"],
];
const POWERSHELL_PHRASES = [
  ...PHRASES,
  ...["`\n", "`'", '`"', "<#", "#>", "@'\n", "\n'@", '@"\n', '\n"@', "& ", ". ", "iex ", "$x = "],
  ...["$x", "\u201c", "\u201d", "\u2018", "\u2019", "\u00a0", "''", '""', "if (1) {", "try {"],
  ...["} catch {}", "--%", "$null", "*>", "Write-Output ", "return ", "[", "]", "n`pm", "('n'+'pm')"],
  ...["`u{6e}pm", "\r", "`n", "@{ x = ", "<# x #>"],
];

const SPECIAL = [
  ...["'", "'", '"', '"', "\\", "`", "$", "#", "(", ")", "{", "}", "[", "]", "<", ">", "&", "|", ";"],
  ...["=", ",", "*", "!", "~", ":", "-", "@", " ", " ", "\n", "\n", "\t", "\r", "a", "1", "x=", " # "],
  ...["$(", "${", "echo ", "\u00a0"],
];
const BASH_SPECIAL = [
  ...SPECIAL,
  ...["$((", "${x:-", "${x#", "$[", "((", "))", "[[ ", " ]]", "<<E", "<<-E", "<<'E'", "\nE\n", "\nE\n"],
  ...["E", "\\\n", "$'", '$"', "<(", "<<<", "case x in x) ", "esac", ";;", "a[", "a=(", "f() ", "\f"],
];
const POWERSHELL_SPECIAL = [
  ...SPECIAL,
  ...["@(", "@{", "$x", "<#", "#>", "@'\n", "\n'@", '@"\n', '\n"@', "`\n", "``", "& ", ". ", "--%"],
  ...["\u2018", "\u2019", "\u201c", "\u201d", "\u2013", "\u200b", "\r\n", ".x", "::", "[int]", "-a:"],
];

/** Constructs with a gap at every `_`. */
const BASH_SHAPES = [
  ...["echo $(_)_", 'echo "_$(_)_"_', "echo $(_ #_\n_)_", "echo $(case x in x) _;; esac)_"],
  ...["echo $((_))_", "echo $((_)_)_", "echo $[_]_", "((_))_", "a=(_)_", "a[_]=_"],
  ...["echo ${x:-_}_", 'echo "${x:-_}"_', "echo ${x%%_}_", "echo ${x//_/_}_"],
  ...["cat <<E_\n_\nE\n_", "cat <<_E\n_\nE\n_", "cat <<'E_'\n_\nE\n_", "cat <<-E\n_\n\tE\n_"],
  ...["echo '_'_", 'echo "_"_', "echo $'_'_", 'echo $"_"_', "echo `_`_", 'echo "`_`"_', 'eval "_"_'],
  ...["cat <(_)_", "echo a_ >_ _", "echo _ #_\n_", "echo _\\\n_", "[[ _ ]]_", "[[ a =~ _ ]]_"],
  ...["case x in _) _;; esac_", "f() { _; }; f_", "{ _; }_", "if _; then _; fi_"],
];
const POWERSHELL_SHAPES = [
  ...["echo $(_)_", 'echo "_$(_)_"_', "echo @(_)_", "@{ a = _; b=_ }_", "echo ${_}_", 'echo "_${_}"_'],
  ...["echo '_'_", 'echo "_"_', "\u2018_\u2019_", "echo _<#_#>_", "echo _ #_\n_", "echo _#_\n_"],
  ...["echo _@'_\n_\n'@_", 'echo _@"_\n_\n"@_', "& _ 'a'_", ". _ 'a'_", "echo a`_ _", "echo -a:_ _"],
  ...["1 | % {_}_", "1 | % -Begin _{_}_", "$x_ = _", "[int]_", "echo --% _\n_", "if (_) {_}_"],
  ...["function f_{_}; f"],
];
const BASH_ENDS = ["'", '"', "#", " #", "}", ")", "\nE\n", "\n", "`", ";; esac", "]", "))", " "];
const POWERSHELL_ENDS = [
  ...["'", '"', "#", " #", "}", ")", "\n'@", '\n"@', "\n", "#>", "`", "\u2019", "\u201d", " "],
];
const BEFORE_INSTALL = ["\n", "\n", "\n", ";", " ; ", "&&", "|", " ", ""];
const AFTER_INSTALL = ["", " ", "\n", ";", " #"];

/** Functions that make a random line for `shell`. `passes(line)`: the guard would let it run in silence. */
export function lineMakers(shell, { random, below, pick }, passes) {
  const windows = shell === "pwsh";
  const phrases = windows ? POWERSHELL_PHRASES : BASH_PHRASES;
  const special = windows ? POWERSHELL_SPECIAL : BASH_SPECIAL;
  const shapes = windows ? POWERSHELL_SHAPES : BASH_SHAPES;
  const ends = windows ? POWERSHELL_ENDS : BASH_ENDS;
  const some = (list, count) => Array.from({ length: count }, () => pick(list)).join("");

  function phrase() {
    let line = random() < 0.3 ? "npm install x" : "";
    for (let n = 2 + below(9); n > 0; n--) line += pick(phrases) + (random() < 0.3 ? " " : "");
    return /n.*p.*m/s.test(line) ? line : `${line}npm install x`;
  }

  /** Null when no ending makes the guard accept the line: then there is nothing to find. */
  function trap() {
    let shape = pick(shapes);
    if (random() < 0.4) shape = shape.replace("_", () => pick(shapes));
    const gaps = shape.split("_");
    const installAt = below(gaps.length - 1);
    const line = gaps.reduce((text, part, i) => {
      if (i - 1 !== installAt) return text + some(special, below(3) * below(3)) + part;
      const before = random() < 0.1 ? `${some(special, below(3))}\n` : pick(BEFORE_INSTALL);
      return `${text}${before}npm install x${pick(AFTER_INSTALL)}${part}`;
    });
    for (let tries = 0; tries < 15; tries++) {
      const whole = line + some(ends, tries === 0 ? 0 : below(4));
      if (passes(whole)) return whole;
    }
    return null;
  }

  return { phrase, trap };
}
