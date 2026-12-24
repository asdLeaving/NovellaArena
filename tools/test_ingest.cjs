// Run with node --test tools/test_ingest.cjs. Exercise the actual import page scripts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "ingest.html"), "utf8");
const settled = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };

function element(id = "", tag = "div") {
  const classes = new Set();
  return {
    id, tag, value: "", textContent: "", dataset: {}, attrs: {}, listeners: {}, children: [], disabled: false,
    classList: {
      add(k) { classes.add(k); }, remove(k) { classes.delete(k); }, contains(k) { return classes.has(k); },
      toggle(k, yes) { if (yes === undefined) yes = !classes.has(k); yes ? classes.add(k) : classes.delete(k); },
    },
    addEventListener(k, f) { this.listeners[k] = f; }, setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; }, closest() { return this; }, contains(n) { return this.children.includes(n); },
    querySelectorAll() { return this.children; }, querySelector() { return this.children.find(n => n.classList.contains("on")); },
    focus() {}, click() {},
  };
}

function browser({ stored, storage = new Map(), supported = true } = {}) {
  const emptyCatalog = JSON.stringify({ models: [], topics: [], entries: [] });
  stored ||= new Map([
    ["index.html", new Blob(["index"])], ["data/catalog.json", new Blob([emptyCatalog])],
    ["data/library-index.json", new Blob(['{"titles":{"texts/保留.txt":"保留标题"},"references":{}}'])],
  ]);
  const state = { stored, storage, pickerCalls: 0, cancel: false, failPath: null, writes: [], fetchCalls: 0 };
  const nodes = {};
  for (const match of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const node = nodes[match[2]] = element(match[2], match[1]);
    for (const k of (match[0].match(/class="([^"]*)"/)?.[1] || "").split(/\s+/).filter(Boolean)) node.classList.add(k);
  }
  for (const id of ["harness", "effort", "grade", "promptGrade", "modelVisibility"]) {
    const content = html.match(new RegExp('<div[^>]*id="' + id + '"[^>]*>([\\s\\S]*?)</div>'))[1];
    for (const match of content.matchAll(/<button([^>]*)>/g)) {
      const button = element("", "button");
      button.attrs["data-value"] = match[1].match(/data-value="([^"]*)"/)[1];
      nodes[id].children.push(button);
    }
  }
  const fields = Object.values(nodes).filter(n => ["input", "textarea"].includes(n.tag));
  for (const group of ["harness", "effort", "grade", "promptGrade", "modelVisibility"]) fields.push(...nodes[group].children);
  nodes.panel.querySelectorAll = () => fields;
  function directory(prefix = "") {
    return {
      name: "NovellaArena",
      getDirectoryHandle(name) { return directory(prefix + name + "/"); },
      removeEntry(name) { stored.delete(prefix + name); },
      getFileHandle(name, options = {}) {
        const file = prefix + name;
        if (!stored.has(file)) {
          if (!options.create) throw new DOMException("Missing", "NotFoundError");
          stored.set(file, new Blob([]));
        }
        return {
          getFile() { return stored.get(file); },
          createWritable() {
            if (state.failPath === file) throw new Error("write interrupted");
            let value;
            return {
              write(content) { value = new Blob([content]); },
              async close() { if (state.writeWait) await state.writeWait; stored.set(file, value); state.writes.push(file); }, abort() { return Promise.resolve(); },
            };
          },
        };
      },
    };
  }
  const context = vm.createContext({
    Blob, DOMException, AbortController, setTimeout, clearTimeout, navigator: {}, location: { pathname: "/ingest.html" },
    sessionStorage: { getItem(k) { return storage.get(k) || null; }, setItem(k, v) { storage.set(k, v); }, removeItem(k) { storage.delete(k); } },
    document: { getElementById(id) { assert.ok(nodes[id], "Unknown field " + id); return nodes[id]; } },
    window: { addEventListener() {}, ...(supported ? { async showDirectoryPicker() {
      state.pickerCalls++;
      if (state.cancel) throw new DOMException("Cancelled", "AbortError");
      return directory();
    } } : {}) },
    async fetch() {
      state.fetchCalls++;
      return { ok: true, async text() { return emptyCatalog; } };
    },
  });
  for (const script of ["models.js", "import-files.js", "ingest.js"]) vm.runInContext(fs.readFileSync(path.join(root, "assets", script), "utf8"), context);
  return {
    state, nodes,
    async select(files, drop = false) {
      if (drop) nodes.drop.listeners.drop({ preventDefault() {}, dataTransfer: { files } });
      else { nodes.file.files = files; nodes.file.listeners.change(); }
      await settled();
    },
    choose(id, value) {
      const button = nodes[id].children.find(n => n.attrs["data-value"] === value);
      assert.ok(button, id + ": " + value);
      nodes[id].listeners.click({ target: button });
      nodes.panel.listeners.click();
    },
    async save() { await nodes.save.listeners.click(); },
    async bulk() { await nodes.saveAll.listeners.click(); },
    async skip() { await nodes.skip.listeners.click(); },
    async json(file) { return JSON.parse(await stored.get(file).text()); },
  };
}

const work = (topic, model = "Claude-Opus-5.5", title = "牺牲阳极") => ({
  name: topic + "_" + model + "_2611291121.txt", async text() { return title + "\r\n\r\n一\r\n正文"; },
});

test("hyphenated versions reuse dotted model columns and keep the manuscript filename", async () => {
  const h = browser();
  const file = work("次篇", "claude-opus-5-5");
  await h.select([work("首篇"), file, work("末篇", "deepseek-v4-1-flash-1017")]);
  await h.save();
  assert.match(h.nodes.preview.textContent, /Claude Opus 5\.5/);
  assert.equal(h.nodes.releaseWrap.classList.contains("hidden"), true);
  await h.bulk();
  const catalog = await h.json("data/catalog.json");
  assert.equal(catalog.models.length, 2);
  const entry = catalog.entries.find(e => e.topic === "次篇");
  assert.equal(entry.model, "Claude Opus 5.5");
  assert.equal(entry.file, "texts/" + file.name);
  assert.equal(catalog.entries.find(e => e.topic === "末篇").model, "DeepSeek V4.1 Flash 1017");
});

test("multi-select saves one manuscript at a time, reuses the destination and merges title indexes", async () => {
  assert.match(html, /<input[^>]*id="file"[^>]*\bmultiple\b/);
  assert.doesNotMatch(html, /下载导入包|id="export"/);
  const h = browser();
  const first = work("科技乌托邦"), second = work("第二题", "DeepSeekV4.1Flash1017", "第二篇标题");
  await h.select([first, second]);
  assert.match(h.nodes.queueStatus.textContent, /待处理 2 篇/);
  h.choose("grade", "B");
  h.nodes.prompt.value = "（《参考作品》，收入《文集》）\n创作要求";
  await h.save();
  let catalog = await h.json("data/catalog.json");
  assert.equal(catalog.entries.length, 1);
  assert.equal(catalog.entries[0].grade, "B");
  assert.match(h.nodes.preview.textContent, /第二题/);
  assert.equal(h.nodes.prompt.value, "");
  h.choose("grade", "A");
  await h.save();
  catalog = await h.json("data/catalog.json");
  assert.equal(catalog.entries.length, 2);
  assert.equal(catalog.entries[1].grade, "A");
  assert.equal(catalog.entries[1].harness, "opencode");
  assert.equal(catalog.entries[1].effort, "max");
  const index = await h.json("data/library-index.json");
  assert.equal(index.titles["texts/" + first.name], "牺牲阳极");
  assert.equal(index.titles["texts/" + second.name], "第二篇标题");
  assert.equal(index.titles["texts/保留.txt"], "保留标题");
  assert.equal(index.references["prompts/科技乌托邦.txt"], "参考作品");
  assert.equal(h.state.pickerCalls, 1);
  assert.equal(h.nodes.save.disabled, true);
  assert.match(h.nodes.queueStatus.textContent, /已加入 2 篇 · 待处理 0 篇/);
  assert.equal(h.state.storage.size, 0);
});

test("multi-drop rejects bad files, appends new selections and allows skipping without a write", async () => {
  const h = browser();
  await h.select([{ name: "bad.txt" }, work("首篇"), work("跳过"), { ...work("读失败"), async text() { throw new Error("read failed"); } }], true);
  assert.match(h.nodes.queueWarnings.textContent, /bad.txt/);
  assert.match(h.nodes.queueWarnings.textContent, /读取失败/);
  h.choose("grade", "A");
  await h.select([work("追加")]);
  await h.save();
  assert.match(h.nodes.preview.textContent, /跳过/);
  await h.skip();
  assert.match(h.nodes.preview.textContent, /追加/);
  await h.save();
  assert.equal((await h.json("data/catalog.json")).entries.length, 2);
  assert.equal(h.state.stored.has("texts/" + work("跳过").name), false);
  assert.match(h.nodes.queueStatus.textContent, /本批 5 篇 · 已加入 2 篇 · 待处理 0 篇 · 已跳过 3 篇/);
});

test("cancelled or failed saves retain the current file and roll back the title index before retry", async () => {
  const h = browser();
  const first = work("首篇"), second = work("次篇");
  await h.select([first, second]);
  h.state.cancel = true;
  await h.save();
  assert.match(h.nodes.queueStatus.textContent, /待处理 2 篇/);
  h.state.cancel = false;
  h.state.failPath = "data/catalog.json";
  const originalIndex = await h.state.stored.get("data/library-index.json").text();
  await h.save();
  assert.match(h.nodes.message.textContent, /导入未完成/);
  assert.equal(await h.state.stored.get("data/library-index.json").text(), originalIndex);
  assert.equal(h.state.stored.has("texts/" + first.name), false);
  assert.match(h.nodes.preview.textContent, /首篇/);
  h.state.failPath = null;
  await h.save();
  assert.match(h.nodes.preview.textContent, /次篇/);
});

test("reload restores the entire remaining queue and the current per-file choices", async () => {
  const h = browser();
  await h.select([work("首篇"), work("次篇"), work("末篇")]);
  await h.save();
  h.choose("grade", "C");
  const restored = browser({ stored: h.state.stored, storage: h.state.storage });
  await settled();
  assert.match(restored.nodes.preview.textContent, /次篇/);
  assert.match(restored.nodes.queueStatus.textContent, /已加入 1 篇 · 待处理 2 篇/);
  await restored.save();
  const catalog = await restored.json("data/catalog.json");
  assert.equal(catalog.entries.length, 2);
  assert.equal(catalog.entries[1].grade, "C");
  assert.match(restored.nodes.preview.textContent, /末篇/);
});

test("reimport refreshes the title at an existing custom path and preserves catalog preferences", async () => {
  const h = browser();
  const file = work("重导", "Claude-Opus-5.5", "修订标题");
  h.state.stored.set("data/catalog.json", new Blob([JSON.stringify({
    models: [{ name: "Claude Opus 5.5", hidden: true }], topics: [{ name: "重导", hidden: true }],
    entries: [{ id: file.name.slice(0, -4), topic: "重导", model: "Claude Opus 5.5", time: "202611291121",
      file: "texts/保留路径.txt", grade: "A", harness: "custom", effort: "low", preferred: true }],
  })]));
  h.state.stored.set("texts/保留路径.txt", new Blob(["旧标题\n正文"]));
  h.state.stored.set("data/library-index.json", new Blob(['{"titles":{"texts/保留路径.txt":"旧标题"},"references":{}}']));
  await h.select([file]);
  await h.save();
  const catalog = await h.json("data/catalog.json");
  assert.equal(catalog.entries.length, 1);
  assert.equal(catalog.entries[0].preferred, true);
  assert.equal(catalog.entries[0].grade, "A");
  assert.equal(catalog.entries[0].effort, "low");
  assert.equal(catalog.models[0].hidden, true);
  assert.equal(catalog.topics[0].hidden, true);
  assert.equal((await h.json("data/library-index.json")).titles["texts/保留路径.txt"], "修订标题");
  assert.equal(h.state.stored.has("texts/" + file.name), false);
});

test("a missing index is created; corrupt indexes block writes; unsupported browsers get a clear status", async () => {
  const h = browser();
  h.state.stored.delete("data/library-index.json");
  await h.select([work("首篇")]);
  await h.save();
  assert.equal((await h.json("data/library-index.json")).titles["texts/" + work("首篇").name], "牺牲阳极");
  await h.select([work("次篇")]);
  h.state.stored.set("data/library-index.json", new Blob(["broken"]));
  await h.save();
  assert.match(h.nodes.message.textContent, /library-index.json 解析失败/);
  assert.equal(h.state.stored.has("texts/" + work("次篇").name), false);
  assert.match(h.nodes.queueStatus.textContent, /待处理 1 篇/);
  const unavailable = browser({ supported: false });
  assert.equal(unavailable.nodes.importSupport.classList.contains("hidden"), false);
  assert.equal(unavailable.nodes.file.disabled, true);
  assert.equal(unavailable.nodes.save.disabled, true);
});

test("one bulk click imports all remaining files with each model's own defaults", async () => {
  const h = browser();
  const cases = [
    ["GPT", "GPT-5.6-Sol", "codex", "max"],
    ["Claude", "Claude-Opus-5.5", "claude code", "high"],
    ["DeepSeek", "DeepSeekV4.1Flash1017", "opencode", "max"],
    ["Grok", "Grok4.7", "cursor", "xhigh"],
    ["Gemini", "Gemini-4-Neon", "cursor", "high"],
  ];
  await h.select(cases.map(([topic, model]) => work(topic, model)));
  h.choose("harness", "cursor");
  h.choose("effort", "low");
  h.choose("grade", "B");
  await h.bulk();
  const catalog = await h.json("data/catalog.json");
  assert.equal(catalog.entries.length, cases.length);
  for (const [topic, , harness, effort] of cases) {
    const entry = catalog.entries.find(item => item.topic === topic);
    assert.equal(entry.harness, harness, topic);
    assert.equal(entry.effort, effort, topic);
    assert.equal((await h.json("data/library-index.json")).titles[entry.file], "牺牲阳极");
  }
  assert.equal(catalog.entries.find(e => e.topic === "GPT").grade, "B", "retain the current quality selection");
  assert.equal(h.state.pickerCalls, 1);
  assert.match(h.nodes.queueStatus.textContent, /已加入 5 篇 · 待处理 0 篇/);
  assert.equal(h.nodes.saveAll.disabled, true);
  assert.equal(h.nodes.saveAll.textContent, "全部加入");
  assert.equal(h.state.storage.size, 0);
});

test("bulk import stops on a failed file, retaining the remaining queue and restarting without duplicates", async () => {
  const h = browser();
  const first = work("首篇"), second = work("次篇"), third = work("末篇");
  await h.select([first, second, third]);
  h.state.failPath = "texts/" + second.name;
  await h.bulk();
  assert.equal((await h.json("data/catalog.json")).entries.length, 1);
  assert.equal((await h.json("data/library-index.json")).titles["texts/" + first.name], "牺牲阳极");
  assert.equal((await h.json("data/library-index.json")).titles["texts/" + second.name], undefined);
  assert.match(h.nodes.preview.textContent, /次篇/);
  assert.match(h.nodes.message.textContent, /导入未完成/);
  assert.match(h.nodes.queueStatus.textContent, /已加入 1 篇 · 待处理 2 篇/);
  assert.equal(h.nodes.saveAll.disabled, false);
  h.state.failPath = null;
  await h.bulk();
  assert.equal((await h.json("data/catalog.json")).entries.length, 3);
  assert.equal(h.state.pickerCalls, 1);
  assert.match(h.nodes.queueStatus.textContent, /已加入 3 篇 · 待处理 0 篇/);
});

test("bulk reimport uses model defaults while preserving existing quality and preferred metadata", async () => {
  const h = browser();
  const file = work("重导", "DeepSeekV4.1Flash1017");
  h.state.stored.set("data/catalog.json", new Blob([JSON.stringify({
    models: [{ name: "DeepSeek V4.1 Flash 1017", hidden: true }], topics: [{ name: "重导" }],
    entries: [{ id: file.name.slice(0, -4), topic: "重导", model: "DeepSeek V4.1 Flash 1017", time: "202611291121",
      file: "texts/原路径.txt", grade: "A", preferred: true, harness: "custom", effort: "low" }],
  })]));
  await h.select([file]);
  await h.bulk();
  const entry = (await h.json("data/catalog.json")).entries[0];
  assert.equal(entry.harness, "opencode");
  assert.equal(entry.effort, "max");
  assert.equal(entry.grade, "A");
  assert.equal(entry.preferred, true);
  assert.equal(entry.file, "texts/原路径.txt");
});

test("while bulk import is running, duplicate clicks, skips and new drops cannot mutate the queue", async () => {
  const h = browser();
  await h.select([work("首篇"), work("次篇")]);
  let finish;
  h.state.writeWait = new Promise(resolve => { finish = resolve; });
  const running = h.bulk();
  await settled();
  assert.equal(h.nodes.saveAll.disabled, true);
  assert.equal(h.nodes.save.disabled, true);
  assert.equal(h.nodes.skip.disabled, true);
  assert.equal(h.nodes.file.disabled, true);
  assert.equal(h.nodes.grade.children[0].disabled, true);
  await h.bulk();
  await h.save();
  await h.skip();
  await h.select([work("不可加入")], true);
  h.state.writeWait = null;
  finish();
  await running;
  assert.equal((await h.json("data/catalog.json")).entries.length, 2);
  assert.equal(h.state.pickerCalls, 1);
  assert.equal(h.nodes.grade.children[0].disabled, false);
  assert.match(h.nodes.queueStatus.textContent, /本批 2 篇 · 已加入 2 篇 · 待处理 0 篇/);
});
