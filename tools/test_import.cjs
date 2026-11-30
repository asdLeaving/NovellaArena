// Run with node --test tools/test_import.cjs. Uses the browser APIs built into Node 20+.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const browser = { window: {}, navigator: {}, Blob, TextEncoder };
const source = fs.readFileSync(path.join(__dirname, "../assets/import-files.js"), "utf8");
vm.runInNewContext(source, browser);
const { save, parseLibraryIndex, updateLibraryIndex } = browser.window.ArenaImportFiles;

test("updating the library index preserves unrelated entries and replaces changed titles and references", () => {
  const index = parseLibraryIndex('\ufeff{"titles":{"texts/旧稿.txt":"旧标题","texts/保留.txt":"保留标题"},"references":{"prompts/保留.txt":"保留参考"}}');
  updateLibraryIndex(index, new Map([
    ["texts/旧稿.txt", "\ufeff\r\n牺牲阳极\r\n一\r\n正文"],
    ["texts/无标题.txt", "第一章\n正文"],
    ["prompts/新题.txt", "（《前一个标题》，收入《文集》）\n要求"],
  ]));
  assert.equal(index.titles["texts/旧稿.txt"], "牺牲阳极");
  assert.equal(index.titles["texts/保留.txt"], "保留标题");
  assert.equal(index.titles["texts/无标题.txt"], undefined);
  assert.equal(index.references["prompts/新题.txt"], "前一个标题");
  assert.equal(index.references["prompts/保留.txt"], "保留参考");
  updateLibraryIndex(index, new Map([["texts/旧稿.txt", "一\n正文"], ["prompts/新题.txt", "不再使用参考作品"]]));
  assert.equal(index.titles["texts/旧稿.txt"], undefined);
  assert.equal(index.references["prompts/新题.txt"], undefined);
  assert.throws(() => parseLibraryIndex("{broken"), /library-index.json/);
  assert.throws(() => parseLibraryIndex('{"titles":[],"references":{}}'), /library-index.json/);
});

test("a catalog write failure rolls back text, prompt and title index together", async () => {
  const catalog = '{"models":[],"topics":[],"entries":[]}';
  const oldIndex = '{"titles":{"texts/原稿.txt":"旧标题"},"references":{}}';
  const stored = new Map([["data/catalog.json", new Blob([catalog])], ["texts/原稿.txt", new Blob(["原稿\r\n"])], ["data/library-index.json", new Blob([oldIndex])]]);
  let fail = true;
  function directory(prefix) {
    return {
      getDirectoryHandle(name) { return directory(prefix + name + "/"); },
      removeEntry(name) { stored.delete(prefix + name); },
      getFileHandle(name, { create }) {
        const key = prefix + name;
        if (!stored.has(key)) {
          if (!create) throw new DOMException("Missing", "NotFoundError");
          stored.set(key, new Blob([]));
        }
        return {
          getFile() { return stored.get(key); },
          createWritable() {
            if (fail && key === "data/catalog.json") throw new Error("write interrupted");
            let content;
            return {
              write(value) { content = new Blob([value]); },
              close() { stored.set(key, content); },
              abort() { return Promise.resolve(); }
            };
          }
        };
      }
    };
  }
  const root = directory("");
  const build = async () => {
    const index = await browser.window.ArenaImportFiles.readLibraryIndex(root);
    const files = new Map([["texts/原稿.txt", "修订"], ["prompts/新题.txt", "提示"]]);
    files.set("data/library-index.json", JSON.stringify(updateLibraryIndex(index, files)));
    files.set("data/catalog.json", catalog + "\n");
    return files;
  };
  await assert.rejects(save(root, build), /write interrupted/);
  assert.equal(await stored.get("texts/原稿.txt").text(), "原稿\r\n");
  assert.equal(await stored.get("data/catalog.json").text(), catalog);
  assert.equal(await stored.get("data/library-index.json").text(), oldIndex);
  assert.equal(stored.has("prompts/新题.txt"), false);
  fail = false;
  await save(root, build);
  assert.equal(await stored.get("texts/原稿.txt").text(), "修订");
  assert.equal(await stored.get("prompts/新题.txt").text(), "提示");
  assert.equal(JSON.parse(await stored.get("data/library-index.json").text()).titles["texts/原稿.txt"], "修订");
});
