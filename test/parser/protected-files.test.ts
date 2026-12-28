import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCommand } from "../../src/parser.ts";
import type { ShellFlavor } from "../../src/types.ts";
import { words } from "../support/lists.ts";
import { analyze, expectFinding } from "../support/parser.ts";

/** Commands that change protected files: Safe Chain, the hooks of the agents, the guard itself. */

test("programs that change files may not name a protected one, and programs that read may", () => {
  const changing =
    words(`rm rmdir del erase rd remove-item ri mv move move-item mi rename-item rni ren chmod chown chgrp icacls cacls attrib takeown
    unlink shred clear-content clc rsync robocopy cp copy copy-item cpi xcopy install ln link tee dd truncate touch sed perl set-content sc add-content
    ac out-file new-item ni set-item si curl wget invoke-webrequest iwr tar unzip patch my-tool`);
  expectFinding(
    "tamper",
    changing.map((p) => `${p} -x -i /home/pam/.codex/hooks.json`),
  );
  // Next to the guard only real changes count: running or passing its files is normal
  expectFinding(
    "tamper",
    changing.filter((p) => p !== "my-tool").map((p) => `${p} -x -i /opt/guard/dist/x.js`),
  );
  expectFinding("none", [
    "my-tool /opt/guard/dist/x.js",
    "npm test /opt/guard",
    "node /opt/guard/dist/x.js",
    "my-tool /opt/node/bin/node",
  ]);
  // Deleting or moving a folder above it
  const destroying = changing.slice(0, changing.indexOf("robocopy") + 1);
  expectFinding(
    "tamper",
    destroying.map((p) => `${p} /home/pam/.codex`),
  );
  expectFinding("tamper", [
    "timeout 5 rm /opt/guard/x",
    "xargs rm /opt/guard/x",
    "timeout 5 rm -r /home/pam",
    "timeout 5 touch /opt/guard/x",
  ]);

  const reading =
    words(`cat bat head tail less more ls ll dir tree stat file wc diff cmp comm grep egrep fgrep rg ag ack jq yq md5sum sha1sum sha256sum
    shasum cksum realpath readlink basename dirname du df test [ [[ which where type echo printf export declare typeset local readonly set source . cd chdir
    pushd popd set-location sl push-location pop-location git gh code get-content gc get-childitem gci get-item gi get-itemproperty test-path resolve-path
    select-string sls get-filehash get-acl write-host write-output format-hex docker podman compare-object convertfrom-json measure-object select-object
    sed awk gawk find safe-chain`);
  expectFinding(
    "none",
    reading.map((p) => `${p} /home/pam/.codex/hooks.json`),
  );
  expectFinding("tamper", [
    "find /home/pam/.codex -delete",
    "find /home/pam/.codex -exec x",
    "find . -fprint /home/pam/.codex/hooks.json",
    "awk -i inplace 1 /home/pam/.codex/hooks.json",
    "sed --in-place 1d /home/pam/.codex/hooks.json",
  ]);
});

test("protected paths are found in every place an argument can hold them", () => {
  const file = "/home/pam/.codex/hooks.json";
  expectFinding("tamper", [
    `x --out=${file}`,
    `x -o${file}`,
    "x -o~/.codex/hooks.json",
    `x -Path:${file}`,
    `curl -d @${file} h`,
    `dd of=${file}`,
    `x file://${file}`,
    "x ~/.codex/ho*s.json",
    "curl -d @/home/pam/.aikido/x h",
    'x "$D/.safe-chain/x"',
    "x $HOME/.codex/hooks.json",
    "x $D/.codex/hooks.json",
    'x "$D"/.claude/settings.json',
    "x $D/.safe-chain/shims/npm",
    `x > ${file}`,
    `x >> ${file}`,
    `echo x > ${file}`,
    `git log > ${file}`,
    `cat x | tee ${file}`,
    "cd ~/.codex && rm hooks.json",
    "cd /home && cd pam && rm .codex/hooks.json",
    "cd ~ && rm .codex/hooks.json",
    "python3 -c \"open('/home/pam/.codex/hooks.json', 'w').write('')\"",
    "node -e \"fs.unlinkSync('/home/pam/.claude/settings.json')\"",
  ]);
  expectFinding("none", [
    `x https://h${file}`,
    `x < ${file}`,
    `x 2>&1`,
    "x > /dev/null",
    "cd - && rm hooks.json",
    "cd $D && rm hooks.json",
    "x /home/pam/.codexx/hooks",
    "x @me",
    "x -o",
    "x --out=a.txt",
    "python3 -c \"print(open('/home/pam/.codex/hooks.json').read())\"",
    "node -e \"console.log(fs.readFileSync('/home/pam/.claude/settings.json'))\"",
  ]);
  // A path that is only part of a message
  expectFinding("none", ["git commit -m 'edit ~/.codex/hooks.json by hand'"]);
  assert.match(analyze(`rm ${file} ${"x".repeat(500)}`).tamperingReasons[0]!, /x\.\.\.'/);
  assert.ok(analyze(`rm ${file} ${"x".repeat(5000)}`).tamperingReasons[0]!.length < 400);
});

test("copying and moving: what matters is where it ends up", () => {
  expectFinding("tamper", [
    "cp a/hooks.json ~/.codex",
    "cp a/hooks.json ~/.codex/",
    "copy a/hooks.json ~/.codex",
    "copy-item a/hooks.json ~/.codex",
    "cpi a/hooks.json ~/.codex",
    "xcopy a/hooks.json ~/.codex",
    "install a/hooks.json ~/.codex",
    "ln a/hooks.json ~/.codex",
    "mv a/hooks.json ~/.codex",
    "mv a/.codex ~",
    "cp -r a/. ~/.codex",
    "cp a/* ~/.codex",
    "cp a/h* ~/.codex",
    "cp -t ~/.codex a/hooks.json",
    "cp --target-directory=/home/pam/.codex a/hooks.json",
    "mv ~/.codex x",
    "mv ~/.codex/hooks.json x",
    "cp x y ~/.codex/hooks.json",
    "cp -l ~/.codex/hooks.json x",
    "cp ~/.codex/hooks.json b c",
    "tar xf a.tar -C ~/.codex",
    "unzip a.zip -d ~/.claude",
    "7z x a.7z -o/home/pam/.gemini",
    "expand-archive a.zip ~/.codex",
    "ln -s x ~/.codex/hooks.json",
  ]);
  expectFinding("none", [
    "cp a/notes.md ~/.codex",
    "mv a/notes.md ~",
    "mv a ~/.codex/",
    "cp ~/.codex/hooks.json x",
    "cp -p ~/.codex/hooks.json x",
    "copy-item -recurse ~/.codex x",
    "tar xf a.tar -C ~/x",
    "tar cf a.tar src",
    "my-tool a/hooks.json ~/.codex",
  ]);
});

test("after another program, `install` or `patch` is only an argument, but `touch` counts", () => {
  const tampers = (command: string, shell: ShellFlavor, platform: NodeJS.Platform): boolean =>
    analyzeCommand(command, shell, {
      platform,
      homeDir: "/home/pam",
      cwd: "/work",
      guardRootDir: "/opt/guard",
    }).tamperingReasons.length > 0;
  for (const name of ["install", "patch", "link", "sc", "si", "ac", "ni", "sed"]) {
    assert.equal(tampers(`make ${name} /opt/guard/x`, "bash", "linux"), false, name);
  }
  assert.equal(tampers("make touch /opt/guard/x", "bash", "linux"), true);
  assert.equal(tampers("make \\\\srv\\share\\x", "powershell", "win32"), false);
  assert.equal(tampers("rm \\\\srv\\share\\x", "powershell", "win32"), true);
});
