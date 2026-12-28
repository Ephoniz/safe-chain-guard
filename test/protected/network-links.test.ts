import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { evaluateFileWrite } from "../../src/policy.ts";

/**
 * Opening a file on another computer can send the user's credentials there. So Windows links are followed
 * without opening such a target. The disk of these tests is in memory.
 */

/** A Windows disk in memory. `opened` lists every network path that the guard touches. */
interface Disk {
  files: string[];
  links: Record<string, string>;
  mappedDrives?: Record<string, string>;
}

function onWindows(t: TestContext, disk: Disk, run: () => void): string[] {
  const { win32 } = path;
  const opened: string[] = [];
  const fail = (code: string): never => {
    throw Object.assign(new Error(code), { code });
  };
  /** Follows links as Windows does: all of them, or all but the last one. */
  const open = (p: string, followLast: boolean): string => {
    if (/^\\\\/.test(p)) {
      opened.push(p);
      return p;
    }
    const names = p.split("\\").filter(Boolean);
    for (let i = 2; i <= names.length; i++) {
      const target = disk.links[names.slice(0, i).join("\\")];
      if (target === undefined || (i === names.length && !followLast)) continue;
      const folder = `${names.slice(0, i - 1).join("\\")}\\`;
      return open(win32.join(win32.resolve(folder, target), ...names.slice(i)), followLast);
    }
    const known = [...disk.files, ...Object.keys(disk.links)];
    return known.some((file) => file === p || file.startsWith(win32.join(p, "\\"))) ? p : fail("ENOENT");
  };
  const stats = (p: string, isLink: boolean) => ({
    isFile: () => !isLink && disk.files.includes(p),
    isSymbolicLink: () => isLink,
    nlink: 1,
  });
  t.mock.method(fs, "lstatSync", (p: string) => {
    const real = open(p, false);
    return stats(real, real in disk.links);
  });
  t.mock.method(fs, "readlinkSync", (p: string) => disk.links[open(p, false)] ?? fail("EINVAL"));
  t.mock.method(fs, "statSync", (p: string) => stats(open(p, true), false));
  t.mock.method(fs.realpathSync, "native", (p: string) => {
    const real = open(p, true);
    const share = disk.mappedDrives?.[real.slice(0, 2)];
    return share === undefined ? real : share + real.slice(2);
  });
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  try {
    run();
  } finally {
    if (platform) Object.defineProperty(process, "platform", platform);
    t.mock.restoreAll();
  }
  return opened;
}

const windowsWrite = (file: string, cwd: string): string =>
  evaluateFileWrite([file], { platform: "win32", homeDir: "C:\\Users\\Pam", cwd }).reason ?? "allowed";

test("a link to a network share is noticed without opening it", (t) => {
  const disk: Disk = {
    files: ["C:\\Users\\Pam\\.safe-chain\\shims\\npm.cmd", "D:\\work\\src\\a.ts", "D:\\shared\\lib\\b.ts"],
    links: {
      "D:\\work\\assets": "\\\\evil.example\\share",
      "D:\\work\\docs": "\\\\?\\UNC\\evil.example\\share\\docs",
      "D:\\work\\near": "src\\..\\assets\\deep",
      "D:\\work\\lib": "\\shared\\lib",
      "D:\\work\\tools": "\\\\?\\C:\\Users\\Pam\\.safe-chain\\",
      "D:\\work\\loop": "loop",
    },
  };
  // Windows follows 63 links in one path
  for (let i = 0; i < 60; i++) disk.links[`D:\\work\\link${i}`] = i === 59 ? "assets" : `link${i + 1}`;
  const opened = onWindows(t, disk, () => {
    for (const file of ["assets", "assets\\x", "docs\\a\\b", "near\\x", "src\\..\\assets\\x", "link0\\x"])
      assert.match(windowsWrite(file, "D:\\work"), /network or device path/, file);
    assert.match(windowsWrite("tools\\shims\\npm.cmd", "D:\\work"), /Safe Chain path/);
    assert.match(windowsWrite("tools\\shims\\new.cmd", "D:\\work"), /Safe Chain path/);
    for (const file of ["src\\a.ts", "src\\new\\b.ts", "lib\\b.ts", "lib\\new.ts", "loop\\x", "D:\\other\\x"])
      assert.equal(windowsWrite(file, "D:\\work"), "allowed", file);
  });
  assert.deepEqual(opened, []);
});

test("a workspace on a network share can be edited, however it is reached", (t) => {
  const disk: Disk = {
    files: ["D:\\src\\a.ts", "Z:\\app\\a.ts"],
    links: { "D:\\nas": "\\\\host\\share\\app", "D:\\evil": "\\\\evil.example\\share" },
    mappedDrives: { "Z:": "\\\\host\\share" },
  };
  onWindows(t, disk, () => {
    for (const cwd of ["\\\\host\\share\\app", "D:\\nas", "Z:\\app"]) {
      assert.equal(windowsWrite("new.ts", cwd), "allowed", cwd);
      assert.equal(windowsWrite("\\\\host\\share\\other\\x", cwd), "allowed", cwd);
      assert.match(windowsWrite("\\\\evil.example\\share\\x", cwd), /network or device path/, cwd);
      assert.match(windowsWrite("D:\\evil\\x", cwd), /network or device path/, cwd);
    }
    assert.equal(windowsWrite("Z:\\app\\a.ts", "D:\\src"), "allowed"); // a drive that the user connected
  });
});
