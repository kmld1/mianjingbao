// Run with the unbundled macOS qa-native build. Only a new synthetic database
// is touched. Exercise AppKit termination via NSRunningApplication.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fresh, launch } from "./macos-driver.mjs";
import { capture, configure, openPage } from "./macos-matrix.mjs";

const profile = process.argv.includes("--release") ? "release" : "debug";
const data = fresh(process.env.MJB_TEST_PARENT);
const folder = dirname(data);
const tool = join(folder, "quit-test");
const binary = realpathSync("apps/desktop/src-tauri/target/" + profile + "/mianjingbao-desktop");
execFileSync("xcrun", ["swiftc", "apps/desktop/tests/macos/Quit.swift", "-o", tool]);
const app = await launch(data, profile);
const quit = () => execFileSync(tool, [String(app.pid), binary], { timeout: 5000 });
const alive = (ms) => Promise.race([app.exited, wait(ms, "alive", { ref: false })]);

try {
  const expected = JSON.parse(readFileSync("apps/desktop/package.json","utf8")).version;
  assert.equal((await app.invoke("app_info")).version, expected, "QA binary version differs from source");
  await configure(app, "zh-CN", "light");
  await openPage(app, "analysis", 200);
  const { databasePath } = await app.invoke("library_status");
  assert.equal(realpathSync(databasePath), join(data, "library", "mianjingbao-v3.db"));
  const db = (sql) => execFileSync("/usr/bin/sqlite3", [databasePath, ".timeout 5000", sql],
    { encoding: "utf8" }).trim();
  assert.equal(db("SELECT count(*) FROM draft"), "0");
  db("CREATE TRIGGER deny_draft BEFORE INSERT ON draft BEGIN SELECT RAISE(ABORT,'synthetic storage error'); END;");
  await app.inPage(`
    const transfer = new DataTransfer();
    transfer.items.add(new File(["虚构简历"], "面试练习.txt", {type: "text/plain"}));
    document.querySelector("main .mjb-page").dispatchEvent(new DragEvent("drop",
      {bubbles:true, cancelable:true, dataTransfer:transfer}));
    return true;`);
  await app.until('!!document.querySelector("dialog[open] textarea")');
  await app.inPage(`
    const item = document.querySelector("dialog[open] textarea");
    item.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(item,"虚构未提交文本测试");
    item.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:item.value}));
    return true;`);
  await app.until('document.querySelector("dialog[open]")?.innerText.includes("保存失败")');
  quit();
  assert.equal(await alive(650), "alive", "Quit discarded an unsaved edit");
  await app.until('[...document.querySelectorAll("dialog[open]")].some(d=>d.innerText.includes("保留草稿并取消"))');
  if (process.argv.includes("--screenshots")) console.log(capture(app, folder, "quit-blocked"));
  await app.inPage(`
    [...document.querySelectorAll("dialog[open] button")].find(el=>el.innerText.trim()==="保留草稿并取消").click();
    return true;`);
  await app.until('document.querySelectorAll("dialog[open]").length === 1');
  assert.equal(await app.evaluate('document.querySelector("dialog[open] textarea")?.value'), "虚构未提交文本测试");
  assert.equal(db("SELECT count(*) FROM draft"), "0");
  console.log("PASS a failed write blocks native quit and cancelling retains the text");

  db("DROP TRIGGER deny_draft");
  quit();
  assert.equal(await alive(8000), 0, "Quit did not finish after storage recovered");
  const count = "SELECT count(*) FROM draft WHERE instr(content_json,'虚构未提交文本测试') > 0";
  assert.equal(db(count), "1");
  const reopened = await launch(data, profile);
  try {
    assert.equal(db(count), "1");
    console.log("PASS one draft after retry, graceful quit and native restart");
  } finally {
    await reopened.terminate();
  }
} finally {
  await app.terminate();
}
