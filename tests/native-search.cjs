const { chromium } = require(process.argv[2]);
const fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process"),
  assert = require("node:assert/strict");
const root = path.resolve(process.argv[3]);
const profile = fs.mkdtempSync(path.resolve("target", "wv020-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  const proc = cp.spawn(path.join(root, "OrbitSpace.exe"), [], {
    cwd: root,
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=0",
    },
  });
  let browser;
  try {
    let port;
    for (let i = 0; i < 90; i++) {
      const file = [
        path.join(profile, "EBWebView", "DevToolsActivePort"),
        path.join(profile, "DevToolsActivePort"),
      ].find((f) => fs.existsSync(f));
      if (file) {
        port = Number(fs.readFileSync(file, "utf8").split("\n")[0]);
        if (port) break;
      }
      if (proc.exitCode !== null) throw Error("exit " + proc.exitCode);
      await sleep(300);
    }
    assert(port, "No debug port");
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    let p;
    for (let i = 0; i < 50; i++) {
      p = browser
        .contexts()[0]
        .pages()
        .find((p) => p.url().includes("tauri.localhost"));
      if (p) break;
      await sleep(200);
    }
    assert(p, "No app window");
    p.setDefaultTimeout(12000);
    p.on("pageerror", (e) => console.log(e.message));
    const field = p.locator(".cmd-input");
    await field.waitFor();
    const start = async (dir) => {
      if (!(await field.isVisible())) await p.locator(".new-scan").click();
      await field.fill(dir);
      await p.locator(".scan-btn").click();
    };

    const fixture = fs.mkdtempSync(path.resolve("target", "search-test-"));
    const sub = path.join(fixture, "资料 01");
    fs.mkdirSync(sub);
    for (let i = 0; i < 130; i++)
      fs.writeFileSync(
        path.join(i < 10 ? fixture : sub, "file" + i + ".BIN"),
        Buffer.alloc(4200 + i),
      );
    await start(fixture);
    const open = p.locator(".search-open");
    await open.click();
    const count = (n) =>
      p
        .locator(".hit-nav b")
        .filter({ hasText: new RegExp("^" + n + " ") })
        .waitFor();
    const search = async (n) => {
      await p.locator(".disk-search .primary").click();
      await count(n);
    };
    await count(130);
    const boxes = p.locator(".hit-list input");
    await boxes.first().check();
    await p.locator(".hit-nav button[aria-label]").last().click();
    await p.waitForFunction(
      () => document.querySelectorAll(".hit-list input").length === 30,
    );
    await boxes.first().check();
    assert.match(await p.locator(".hit-nav span").innerText(), / 2 /);
    await p.locator("[name=limit]").selectOption("100");
    await search(100);
    await p.locator("[name=scope]").selectOption("direct");
    await search(10);
    await p.locator("[name=scope]").selectOption("tree");
    await p.locator(".advanced-toggle").click();
    await p.locator("[name=exclude]").fill("资料 01");
    await p.locator("[name=pattern]").fill("file?.bin");
    await p.locator("[name=after]").fill("2020-01-01");
    await search(10);
    await p.locator("[name=pattern]").fill("file12?.bin");
    await search(0);
    await p.locator("[name=exclude]").fill("");
    await search(10);
    await p.locator(".disk-search footer button").first().click();
    await p.locator(".crumb.current").filter({ hasText: "资料 01" }).waitFor();
    await p.locator(".disk-nav button").first().click();
    await p
      .locator(".crumb.current")
      .filter({ hasText: "search-test-" })
      .waitFor();
    await p.locator(".disk-nav button").nth(1).click();
    await p.locator(".crumb.current").filter({ hasText: "资料 01" }).waitFor();
    await p.locator(".viz-switch button").last().click();
    await p.locator(".distribution").waitFor();
    await open.click();
    await count(130);
    await p.locator(".disk-search select").nth(1).selectOption("folder");
    await search(1);
    await p.locator(".disk-search footer button").last().click();
    await p.locator(".crumb.current").filter({ hasText: "资料 01" }).waitFor();
    await p.locator(".new-scan").click();
    assert.equal(await field.inputValue(), sub);
    await p.locator(".back-overview").click();
    await open.click();
    await count(120);
    await p.locator(".disk-search header button").click();
    const project = fs.mkdtempSync(path.resolve("target", "analysis-test-"));
    for (const sub of [
      "target",
      "node_modules",
      "unknown/target",
      "unknown/node_modules",
      "unknown/Cache",
      "unknown/WinSxS",
    ]) {
      fs.mkdirSync(path.join(project, sub), { recursive: true });
    }
    for (const file of [
      "Cargo.toml",
      "package.json",
      "target/a.MP4",
      "node_modules/b.png",
      "c.pdf",
      "d.zip",
      "e.msi",
      "f.iso",
      "g.sqlite",
      "other",
    ]) {
      fs.writeFileSync(path.join(project, file), Buffer.alloc(8192));
    }
    fs.linkSync(path.join(project, "c.pdf"), path.join(project, "copy.pdf"));
    await start(project);
    await p.locator(".analysis-open").click();
    const cloud = p.locator(".insight-switch button:last-child");
    await cloud.click();
    const choices = p.locator(".cloud-rows input");
    await choices.first().waitFor();
    assert.equal(await choices.count(), 2);
    await choices.last().check();
    await p.keyboard.press("Escape");
    await p.locator(".cloud-panel").waitFor({ state: "hidden" });
    console.log("PASS native offline Enterprise preview, selection and cancel");
    const analyze = p.locator(".analysis-open");
    await analyze.click();
    const panel = p.locator("dialog.insights");
    await panel.locator(".finding").first().waitFor();
    assert.equal(await panel.locator(".finding").count(), 2);
    const groups = await panel
      .locator(".category-line b")
      .evaluateAll((nodes) =>
        nodes.map((b) => b.parentElement.children[1].textContent),
      );
    assert.deepEqual(groups.sort(), [
      "1",
      "1",
      "1",
      "1",
      "1",
      "1",
      "1",
      "2",
      "2",
    ]);
    const totals = await panel
      .locator(".category-line b")
      .evaluateAll((nodes) =>
        nodes.map((b) =>
          [2, 3].map((i) =>
            parseFloat(b.parentElement.children[i].textContent),
          ),
        ),
      );
    assert.deepEqual(
      [0, 1].map((i) => totals.reduce((s, r) => s + r[i], 0)),
      [80, 88],
    );
    await panel.locator(".finding").filter({ hasText: "Cargo" }).click();
    await p.locator(".crumb.current").filter({ hasText: "target" }).waitFor();
    await analyze.click();
    await panel
      .locator(".insight-current")
      .filter({ hasText: "Cargo.toml" })
      .waitFor();
    console.log(
      "PASS offline insights, 9 types, 2 verified projects, false positives, hard links, drilldown",
    );
    console.log(
      "PASS WebView2 file dates, three scopes, wildcard, exclusions, paging, selection, history, chart and rescan",
    );
  } finally {
    if (browser) await browser.close();
    if (proc.exitCode === null) proc.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
