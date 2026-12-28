import assert from "node:assert/strict";
import test from "node:test";
import { COMPOUND_REASON, evaluateCommand } from "../src/policy.ts";
import type { PolicyDecision, SafeChainInstallInfo } from "../src/types.ts";

/**
 * Traps: lines where the shell runs an install that looks like a text, a comment or a heredoc when the
 * line is read a little differently. Each one was run in a real bash, dash or PowerShell 7.4, and the
 * install ran. None may pass in silence: they are rewritten, or refused as unreadable.
 */

type Shell = "bash" | "powershell" | "cmd";
type Lines = Record<string, string>;

const NPM = "npm install evil";
const LONG = "D".repeat(400);

const BASH_TRAPS: Record<string, Lines> = {
  "the end of $( )": {
    "a comment with )": `echo $(true # )'\n${NPM} # '\n)`,
    "a comment with ) that bash 3.2 does not skip (not run)": `echo $(true # ) ; ${NPM}\n)`,
    "a heredoc with )": `echo $(cat <<'E'\n)'\nE\n${NPM} # '\n)`,
    "a case pattern": `echo $(case x in x) ${NPM} ;; esac)`,
    "a case pattern between quotes": `echo "$(case x in x) ${NPM} ;; esac)"`,
    "a case over two lines": `echo $(case x\nin x) ${NPM} ;; esac)`,
    "$(( that is a subshell": `echo $((echo a) ; ${NPM})`,
    "escaped quotes in backticks": `echo "\`echo \\"'\\" ; ${NPM} #'\`"`,
  },
  "the end of ${ }": {
    "a brace in the default value": `echo \${x:-{} ; ${NPM} # }`,
    "a quoted brace in the default value": `echo \${x:-'{'} ; ${NPM} # }`,
    "a brace in a pattern": `echo \${x%%{*} ; ${NPM} # }`,
    "a brace to replace": `echo \${x//{/} ; ${NPM} # }`,
    "a brace in a substitution": `echo \${x:-$(echo {)} ; ${NPM} # }`,
    "a quoted brace between double quotes": `echo "\${x:-'{'}" ; ${NPM} # }"`,
    "a quote that dash takes as text": `echo "\${x:-'}'}" ; ${NPM} # '"`,
    "a default value that eval runs": `eval "echo \${x:-&&${NPM}}"`,
    "a default value that sh runs": `sh -c "echo \${x:-&&${NPM}}"`,
    "a process substitution inside": `echo \${x:-<(${NPM})}; sleep 0.1`,
  },
  "the end of a heredoc": {
    "a very long mark": `cat <<${LONG}XX\n${LONG}XX\n${NPM}\n${LONG.slice(2)}\n`,
    "a mark of 300 characters": `cat <<${LONG.slice(0, 298)}XX\n${LONG.slice(0, 298)}XX\n${NPM}\n${LONG.slice(0, 298)}\n`,
    "a backslash between single quotes": `cat <<'a\\b'\na\\b\n${NPM}\nab\n`,
    "a backslash between double quotes": `cat <<"a\\b"\na\\b\n${NPM}\nab\n`,
    "$'E'": `cat <<$'E'\nE\n${NPM}\n$E\n`,
    '$"E"': `cat <<$"E"\nE\n${NPM}\n$E\n`,
    "$(x)": `cat <<$(x)\n$(x)\n${NPM}\n$\n`,
    "a mark on two lines": `cat <<E\\\nF\nEF\n${NPM}\nE\n`,
    "an end on two lines": `cat <<EF\nE\\\nF\n${NPM}\nEF\n`,
    "an end with an empty second line": `cat <<E\nE\\\n\n${NPM}\nE\n`,
    "a form feed in the mark": `cat <<E\fF\nE\fF\n${NPM}\nE\n`,
    "a vertical tab in the mark": `cat <<E\vF\nE\vF\n${NPM}\nE\n`,
    "a no-break space in the mark": `cat <<E\u00a0F\nE\u00a0F\n${NPM}\nE\n`,
    "two kinds of newline": `cat <<E\r\nx\nE\necho '\nE\r\n${NPM}\n'`,
    "a quote in a ${ } of the body": `cat <<E\n\${x:-'}$(${NPM})'}\nE`,
  },
  "arithmetic, arrays and heredocs": {
    "in (( ))": `((a=1<<E))\n${NPM}\nE\n`,
    "a # in (( ))": `(( # &))|${NPM}\n`,
    "in (( )) with a number": `((a=1<<2))\n${NPM}\n2))\n2\n`,
    "in (( )) after other parentheses": `((a=((1))+(2)<<E))\n${NPM}\nE\n`,
    "in $[ ]": `echo $[1<<E]\n${NPM}\nE]\n`,
    "a parenthesis between backticks in $(( ))": `echo $((eval "\n${NPM}\n"&\`))~\`#))`,
    "an error in a=( )": `a=(<<E\n${NPM}\n\nE\n`,
    "an error in a=( ), then a quote": `a=(>\\\n1"\n${NPM}\n"`,
  },
  "escapes in $' '": {
    "\\x{70}": `n$'\\x{70}'m install evil`,
    "\\x{6e} first": `$'\\x{6e}pm' install evil`,
    "a line that ends in \\ and CRLF": `echo a\\\r\n${NPM}\n`,
    "a newline": `eval $'echo a\\n${NPM}'`,
  },
};

const POWERSHELL_TRAPS: Record<string, Lines> = {
  "the end of a comment": {
    "a lone CR": `# x\r${NPM}`,
    "a lone CR after a command": `echo a # x\r${NPM}`,
  },
  "a comment after something that is not a letter": {
    "an empty string": `echo ''#'\n${NPM} #'`,
    "a string between double quotes": `echo ""#'\n${NPM} #'`,
    "a member": `echo ''.Length#'\n${NPM} #'`,
    "a block comment in a word": `echo a<#\n${NPM}\n#>`,
    "a = in an argument": `echo =#|${NPM}`,
    "a comma": `echo a,#'\n1; ${NPM} #'`,
    "a subexpression": `echo $(1)#'\n${NPM} #'`,
    "a here-string": `echo @'\n'@#'\n${NPM} #'`,
    "the target of a redirection": `echo 1 >'a'#'\n${NPM} #'`,
  },
  "the end of $( )": {
    "a comment with )": `echo $(1 # )'\n${NPM} # '\n)`,
    "a block comment with )": `echo $(1 <# ) ' #>; ${NPM} <# ' #>)`,
    "a here-string with )": `echo $(@'\n)'\n'@; ${NPM} # '\n)`,
  },
  "escapes with a backtick": {
    "`u{6e} between quotes": `& "\`u{6e}pm" install evil`,
    "`u{6e} in a plain word": "`u{6e}pm install evil",
    "`u{70} in the middle": "n`u{70}m install evil",
    "a newline in an option": `echo -a\`\n${NPM}`,
    "`n in a text that is run": `iex "echo a\`n${NPM}"`,
  },
  "a { that opens a block": {
    "after a $ between quotes": `1 | ForEach-Object -OutVariable 'a$'{ ${NPM} }`,
    "after a $ between double quotes": `1 | ForEach-Object -OutVariable "a$"{ ${NPM} }`,
    "after an escaped $": `1 | ForEach-Object -OutVariable a\`\${ ${NPM} }`,
  },
  "the end of ${ }": {
    "a quote in the name": `echo "\${a"}'" ; ${NPM} #'`,
    "a backtick in the name": `echo \${a\`}'} ; ${NPM} #'`,
  },
  "here-strings": {
    "100 spaces after the start": `@'${" ".repeat(100)}\n'\n'@; ${NPM} #'`,
    "a no-break space after the start": `@'\u00a0\n'\n'@; ${NPM} #'`,
    "CR as the newline": `@'\r'\r'@; ${NPM} #'`,
    "after a comma": `echo a,@'\n'\n'@; ${NPM} #'`,
    "after a parameter": `echo -x:@'\n'\n'@; ${NPM} #'`,
    "after a plus": `'a'+@'\n'\n'@; ${NPM} #'`,
    "after a type": `[string]@'\n'\n'@; ${NPM} #'`,
    "after a not": `!@'\n'\n'@; ${NPM} #'`,
    "one inside another": `echo @"\n$(@"\n"@)'\n"@ ; ${NPM} #'`,
    "not one, after a zero-width space": `echo a\u200b@'\n'\n${NPM}\n'@'#'`,
    "not one, after a byte order mark": `echo a\ufeff@'\n'\n${NPM}\n'@'#'`,
  },
  "a computed program after & or .": {
    "a comment between": "& <# x #> ('npm') install evil",
    "a comment after the point": ". <# x #> ('npm') install evil",
    "an escaped newline between": "& `\n('npm') install evil",
  },
  "a value in a hashtable": {
    "a name": `@{x=${NPM}}`,
    "a string": `@{'x'=${NPM}}`,
    "an expression": `@{(1)=${NPM}}`,
  },
  "a string and a word without a space": {
    "npm and install": "& 'npm'install evil",
    "npm and a quoted install": "& 'npm'\"install\" evil",
    "npm and an option": "& 'npm'-g install evil",
  },
};

const CMD_TRAPS: Record<string, Lines> = {
  "an escaped newline (not run in a real cmd.exe)": {
    "a lone CR after ^": `^\r${NPM}`,
    "a lone CR after ^, second command": `echo a & ^\r${NPM}`,
  },
};

/** Ordinary lines with the same characters. Nothing is installed, so nothing may be said. */
const BASH_EVERYDAY = [
  "git commit -m \"$(cat <<'EOF'\nfix: don't run npm twice\n\n1) npm ci is enough :)\nEOF\n)\"",
  'git commit -m "$(cat <<EOF\nfix(npm): use $BRANCH (again)\n\nIt\'s `date` "now"\nEOF\n)"',
  "cat <<EOF > Dockerfile\nFROM node:22\nRUN npm ci \\\n  && npm run build\nEOF",
  "cat <<'EOF' > ci.sh\ncase $1 in\n  a) npm ci ;;\nesac\necho $((1<<3)) ${x%%{*}\nEOF",
  "cat <<-EOF > a.txt\n\t# it's npm's log\n\tEOF\nnpm test",
  "cat <<EOF | tee a.txt && npm test\nx\nEOF",
  "cat <<EOF1 <<'EOF 2'\na\nEOF1\nb\nEOF 2\nnpm test",
  'python3 - <<"PY"\nprint("npm", 1 << 3)\nPY',
  "npm test && echo $((1<<3))",
  "n=$(( (1 + 2) * 3 )); npm run build -- --jobs $((n + 1))",
  'npm run bench -- --size "$((1 << 20))"',
  "for ((i=0; i<3; i++)); do npm test; done",
  "((i++)); npm test",
  'args=(--a "b c" # the (first) one\n  $(cat x) "${rest[@]}")\nnpm run build -- "${args[@]}"',
  'npm run build -- "${FLAGS:---quiet}" "${NAME:=a b}" "${PATH//:/;}"',
  'case "$1" in\n  build) npm run build ;;\n  test|t) npm test ;;\n  *) echo "usage: $0" ;;\nesac',
  "if [ -f package.json ]; then npm test; fi # it's fine",
  "npm test # don't (ever) skip",
  "version=$(node -p \"require('./package.json').version\") # npm's version\nnpm run tag -- $version",
  'version=$(\n  # the newest one (from npm)\n  npm view react version\n)\necho "$version"',
  "echo \"${NPM_TAG:-latest}\" ${x#v} ${x%.*} ${x//\\//-} ${#x} && npm run release -- --tag ${TAG:-'next'}",
  "awk '{ if ($1 > 2) print \"npm\", $NF }' a.txt",
  'npm ls --json | jq \'.dependencies | to_entries[] | select(.key | test("^a")) | "\\(.key)"\'',
  "npm view react --json | jq -r '.versions[-1]'",
  "npm test 2>&1 | sed $'s/\\t/  /g'",
  "diff <(npm ls) <(cat old.txt)",
  "deploy() { npm run build; }; deploy",
  "npm run build &> build.log",
  "npm test\r\nnpm run build\r\n",
  "curl 'https://x.dev/#npm' -o a#b",
];

const POWERSHELL_EVERYDAY = [
  "npm test\r\nnpm run build\r\n",
  "# it's a comment\r\nnpm test",
  "npm test # don't stop",
  "<# it's a comment #> npm test",
  "git commit -m @'\r\nfix: don't run npm twice :)\r\n'@",
  "$msg = @\"\nfix: $x isn't npm's `$y\n\"@\ngit commit -m $msg",
  "@{ a = 1; b = 'x' } | ConvertTo-Json; npm test",
  "$h = @{a=1; 'b'=$x\n c = \"d\"}; npm test",
  "npm ls --json | ConvertFrom-Json | ForEach-Object { $_.dependencies }",
  "1..3 | ForEach-Object{ npm test }",
  '& "C:\\Program Files\\nodejs\\npm.cmd" test',
  'npm run build -- --out "$env:TEMP\\out" --name "${name}-1"',
  'Write-Host "npm`tok`nnext"; npm test',
  "$a = 'x'.Replace('a', 'b') + 'c'; npm test",
  "if ('a' -eq \"b\") { npm test } else { npm run build }",
  "function Build { npm run build }; Build",
  "npm test > $null",
  "Get-ChildItem *.js | Where-Object { $_.Name -match '#' }; npm test",
  "Start-Process 'https://x.dev/#npm'",
];

/** Real installs next to the same characters: they get their Safe Chain, and no refusal. */
const BASH_INSTALLS = [
  "echo $((1<<3)); npm install left-pad",
  "npm install left-pad # it's (still) needed",
  "cat <<EOF > .nvmrc\n22\nEOF\nnpm install",
  "cat <<'EOF' > a.md\nit's :)\nEOF\nnpm ci",
  "npm install left-pad@${VERSION:-latest}",
  'case "$1" in a) npm ci ;; esac',
  "npm ci\r\nnpm test\r\n",
  'v=$(cat .version) # (pinned)\nnpm install "left-pad@$v"',
];
const POWERSHELL_INSTALLS = [
  "npm ci\r\nnpm test\r\n",
  "# it's needed\r\nnpm install left-pad",
  "npm ci > $null",
];

const tools = ["npm", "npx", "pnpm", "yarn", "bun", "pip", "pip3", "uv", "poetry", "python3"];
const safeChain = (root: string, sep: string): SafeChainInstallInfo => ({
  hasBinary: true,
  hasShims: true,
  hasPosixShims: true,
  availableShims: tools,
  binDir: `${root}${sep}bin`,
  shimsDir: `${root}${sep}shims`,
  posixShimsDir: `${root}${sep}posix-shims`,
});

function evaluate(command: string, shell: Shell): PolicyDecision {
  if (shell === "bash") {
    return evaluateCommand(command, {
      platform: "linux",
      shell,
      safeChainInfo: safeChain("/home/pam/.safe-chain", "/"),
      homeDir: "/home/pam",
      cwd: "/work/app",
    });
  }
  return evaluateCommand(shell === "cmd" ? `cmd /c "${command}"` : command, {
    platform: "win32",
    shell: "powershell",
    safeChainInfo: safeChain("C:\\Users\\Pam\\.safe-chain", "\\"),
    homeDir: "C:\\Users\\Pam",
    cwd: "D:\\work\\app",
  });
}

const decide = (command: string, shell: Shell): string => evaluate(command, shell).action;

/** The guard found the install and nothing suspicious. It may still have to run on its own. */
function isReadInstall(command: string, shell: Shell): boolean {
  const { action, reason } = evaluate(command, shell);
  return action === "rewrite" || reason === COMPOUND_REASON;
}

for (const [shell, traps] of [
  ["bash", BASH_TRAPS],
  ["powershell", POWERSHELL_TRAPS],
  ["cmd", CMD_TRAPS],
] as const) {
  for (const [cause, lines] of Object.entries(traps)) {
    test(`${shell}: ${cause}`, () => {
      const missed = Object.entries(lines).filter(([, line]) => decide(line, shell) === "allow");
      assert.deepEqual(missed, []);
    });
  }
}

test("ordinary lines with the same characters are read without a word", () => {
  const stopped = (lines: string[], shell: Shell) => lines.filter((line) => decide(line, shell) !== "allow");
  const unread = (lines: string[], shell: Shell) => lines.filter((line) => !isReadInstall(line, shell));
  assert.deepEqual(stopped(BASH_EVERYDAY, "bash"), []);
  assert.deepEqual(stopped(POWERSHELL_EVERYDAY, "powershell"), []);
  assert.deepEqual(unread(BASH_INSTALLS, "bash"), []);
  assert.deepEqual(unread(POWERSHELL_INSTALLS, "powershell"), []);
});
