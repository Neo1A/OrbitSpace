// Run against a production frontend build. No real drives, accounts or network requests.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)(
  process.argv[2] || "playwright",
);
const browser = await chromium.launch({
  channel: process.env.ORBIT_BROWSER || "msedge",
  headless: true,
});
try {
  const p = await browser.newPage({
    viewport: { width: 1190, height: 780 },
    reducedMotion: process.env.ORBIT_MOTION || "reduce",
  });
  p.setDefaultTimeout(5000);
  const errors = [];
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  await p.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== "https://orbit.test") return r.abort();
    if (url.pathname === "/")
      return r.fulfill({ path: "dist/index.html", contentType: "text/html" });
    if (/^\/assets\/[\w.-]+$/.test(url.pathname))
      return r.fulfill({ path: "dist" + url.pathname });
    return r.fulfill({ status: 404 });
  });
  await p.addInitScript(() => {
    window.isTauri = true;
    const events = {},
      callbacks = {};
    let next = 0,
      report = 0,
      remote = false;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const emit = (name, payload) => callbacks[events[name]]?.({ payload });
    const row = (id, name, folder = true) => ({
      id,
      name,
      folder,
      parent: 0,
      files: 1,
      logical: 100,
      allocated: 100,
      flags: 0,
    });
    const root = {
      ...row(0, "C:\\"),
      files: 121,
      allocated: 12100,
      logical: 12100,
    };
    const rows = Array.from({ length: 121 }, (_, i) =>
      row(i + 1, "Folder " + String(i + 1).padStart(3, "0")),
    );
    rows[19].name = "Rust";
    window.calls = [];
    window.cloud = [];
    let consent = 0;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback(cb) {
        callbacks[++next] = cb;
        return next;
      },
      async invoke(cmd, a) {
        if (cmd === "plugin:window|is_maximized") return false;
        if (cmd === "plugin:event|listen") {
          events[a.event] = a.handler;
          return a.handler;
        }
        if (cmd === "plugin:event|unlisten") return;
        if (cmd === "is_elevated") return false;
        if (cmd === "enable_admin") {
          remote = true;
          return true;
        }
        if (cmd === "shortcuts")
          return [
            "C:\\Downloads",
            "C:\\Desktop",
            "C:\\Documents",
            "C:\\Pictures",
          ];
        if (cmd === "disks")
          return [{ path: "C:\\", total: 2 ** 40, free: 2 ** 38 }];
        if (cmd === "cancel") {
          window.cancel = true;
          return;
        }
        if (cmd === "start") {
          window.cancel = false;
          const stats = {
            ...root,
            folders: 121,
            errors: 21,
            aliases: 0,
            estimated: 3,
            batched: 121,
            verified: 0,
            indexed_dirs: 0,
            elapsed: 3890,
            skipped: 1467,
            mode: "NTFS 快速树 · USN 恢复 · 825 条变更",
            examples: [],
          };
          emit("progress", [a.job, stats]);
          await wait(window.slow ? 600 : 30);
          if (window.cancel) throw "扫描已取消";
          if (window.fail) throw "模拟错误";
          if (remote && window.disconnect) {
            remote = false;
            emit("admin-disconnected", report);
            throw "管理员扫描进程已断开";
          }
          setTimeout(
            () => emit("progress", [a.job, { ...stats, files: 999999 }]),
            90,
          );
          return { reportId: ++report, stats };
        }
        if (cmd.startsWith("cloud_")) {
          window.cloud.push([cmd, a]);
          if (cmd === "cloud_preview")
            return {
              origin: "https://orbit.test",
              user: "demo",
              consent: ++consent,
              rows: [1, 2].map((id) => ({
                id,
                software: "npm",
                zone: "project",
                signal: "dependency",
              })),
            };
          if (cmd === "cloud_cancel") return;
          if (cmd === "cloud_stage")
            return {
              consent: ++consent,
              request: {
                schema: 2,
                platform: "windows",
                items: [
                  {
                    ref: 1,
                    software: "npm",
                    zone: "project",
                    signal: "dependency",
                  },
                ],
              },
            };
          if (cmd === "cloud_send") {
            await wait(100);
            return {
              1: {
                revision: 17,
                cached: false,
                advice: {
                  risk: "review",
                  matched: true,
                  explanation: "verified",
                },
              },
              2: null,
            };
          }
          if (cmd === "cloud_check") return { count: 14, revision: 17 };
        }
        if (cmd === "search") {
          window.lastSearch = a.q;
          return {
            done: true,
            total: 2,
            items: ["a.txt", "b.txt"].map((name, i) => [
              row(i + 1, name, false),
              "C:\\" + name,
            ]),
          };
        }
        if (cmd === "reveal") {
          window.revealed = a;
          return;
        }
        if (cmd === "analyze")
          return {
            current: "unknown",
            found: 324,
            groups: Array.from({ length: 9 }, () => ({
              count: 10,
              allocated: 100,
              logical: 100,
            })),
            items: rows.slice(0, 100).map((r) => ({
              id: r.id,
              path: r.name,
              allocated: r.allocated,
              rule: "cargo",
            })),
          };
        if (cmd === "page") {
          window.calls.push(a);
          if (a.filter === "011") await wait(520);
          const here = a.id ? rows[a.id - 1] : root;
          const matches = (a.id ? [row(130, "child.txt", false)] : rows).filter(
            (r) => r.name.includes(a.filter),
          );
          if (a.sort === "name" && !a.asc) matches.reverse();
          return {
            ...a,
            largest: a.id ? matches : rows.slice(0, 10),
            token: a.queryId,
            here,
            crumbs: a.id ? [root, here] : [root],
            items: matches.slice(a.offset, a.offset + 100),
            total: matches.length,
          };
        }
        throw Error(cmd);
      },
    };
  });
  await p.goto("https://orbit.test");
  const click = (selector) => p.locator(selector).first().click();
  const scan = async () => {
    if (await p.locator(".new-scan").isVisible()) await click(".new-scan");
    await click(".scan-btn");
  };
  const visible = (name) =>
    p.locator("tbody").getByText(name, { exact: true }).first().waitFor();
  const layout = () =>
    p.evaluate(() => {
      const top = (selector) =>
        document.querySelector(selector).getBoundingClientRect().top;
      const bottom = top(".report-footer");
      const rows = [...document.querySelectorAll("tbody tr")];
      const elements = [
        ".app",
        ".rail",
        ".main",
        ".canvas",
        ".topbar",
        ".report-tools",
        ".folder-summary",
        ".summary-line",
        ".chart-scope",
        ".list-toolbar",
        ".stream-wrap",
        ".report-footer",
        ".scan-overview span",
      ];
      return {
        count: rows.filter(
          (r) =>
            r.getBoundingClientRect().bottom <= bottom &&
            r.getBoundingClientRect().top >= top("thead th"),
        ).length,
        overflow: elements.filter((s) => {
          const el = document.querySelector(s);
          return el.scrollWidth > el.clientWidth + 1;
        }),
      };
    });
  await p.locator(".cmd-input").waitFor();
  await click(".location");
  assert.equal(await p.locator(".cmd-input").inputValue(), "C:\\Downloads");
  await click(".drive-item");
  assert.equal(await p.locator(".cmd-input").inputValue(), "C:\\");
  assert.equal(
    await p.locator(".search-open,.analysis-open,.usage-view").count(),
    0,
  );
  await scan();
  await visible("Folder 001");
  assert.equal(await p.locator(".cmd-input,.scan-btn").count(), 0);
  const initial = await layout();
  assert(initial.count >= 10, JSON.stringify(initial));
  assert.deepEqual(initial.overflow, []);
  assert.equal(await p.locator(".allocation-bar button").count(), 6);
  assert.equal(await p.locator(".bar-rest").getAttribute("role"), "img");
  assert.match(
    await p.locator(".bar-rest").getAttribute("aria-label"),
    /不可进入/,
  );
  await click(".sidebar-toggle");
  assert(!(await p.locator(".rail").isVisible()));
  assert.equal(await p.evaluate(() => localStorage.sidebarHidden), "1");
  await click(".sidebar-toggle");
  await p.locator(".language select").selectOption("1");
  await p.setViewportSize({ width: 900, height: 640 });
  await p.locator('button[aria-label="Insights"]').waitFor();
  const small = await layout();
  assert(small.count >= 8, JSON.stringify(small));
  assert.deepEqual(small.overflow, []);
  assert.match(
    await p.locator(".scan-overview").textContent(),
    /USN restore.*3.89 s/,
  );
  await p.locator(".language select").selectOption("0");
  await p.setViewportSize({ width: 1190, height: 780 });
  await click(".help-btn");
  await p.locator(".popover.open").waitFor();
  await p.keyboard.press("Escape");
  await click(".allocation-bar button");
  await visible("child.txt");
  await p.keyboard.press("Alt+ArrowLeft");
  await visible("Folder 001");
  await p.keyboard.press("Alt+ArrowRight");
  await visible("child.txt");
  await click(".up-btn");
  await visible("Folder 001");
  await p.locator(".canvas").evaluate((el) => (el.scrollTop = 720));
  assert(
    await p.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      return (
        Math.abs(box(".list-toolbar").top - box(".canvas").top) < 1 &&
        Math.abs(box(".list-toolbar").bottom - box(".stream-table th").top) < 1
      );
    }),
  );
  await p.keyboard.press("Control+l");
  await p.waitForFunction(() =>
    document.activeElement?.classList.contains("cmd-input"),
  );
  await p.keyboard.press("Escape");
  await visible("Folder 001");
  await p.waitForFunction(
    () => document.querySelector(".canvas").scrollTop === 720,
  );
  await p.locator(".canvas").evaluate((el) => (el.scrollTop = 0));
  console.log(
    "PASS setup, sidebar, history, sticky toolbar, Ctrl+L, visible rows at 1190 and 900px:",
    initial.count,
    small.count,
  );
  assert.equal(await p.evaluate(() => window.cloud.length), 0);
  await click(".analysis-open");
  await p.locator(".insight-grid").waitFor();
  assert.equal(await p.locator("dialog[open]").count(), 1);
  await click(".insight-switch button:last-child");
  await p.locator(".cloud-rows input").last().check();
  await click(".cloud-panel .primary");
  await p.locator(".cloud-panel code").waitFor();
  await p.keyboard.press("Escape");
  await p.locator(".cloud-panel").waitFor({ state: "hidden" });
  assert.equal(
    await p.evaluate(
      () => window.cloud.filter(([cmd]) => cmd === "cloud_send").length,
    ),
    0,
  );
  await click(".analysis-open");
  await p.locator(".insight-grid").waitFor();
  assert.equal(await p.locator("dialog[open]").count(), 1);
  await click(".insight-switch button:last-child");
  await p.locator(".cloud-rows input").last().check();
  await click(".cloud-panel .primary");
  await p.locator(".cloud-panel code").waitFor();
  await click(".cloud-panel .primary");
  await p.getByText("verified", { exact: true }).waitFor();
  await p.getByText("缺少结果，保留本地判断。").waitFor();
  const sends = await p.evaluate(() =>
    window.cloud.filter(([cmd]) => cmd === "cloud_send"),
  );
  assert.equal(sends.length, 1);
  assert.deepEqual(Object.keys(sends[0][1]).sort(), ["consent", "token"]);
  await p.keyboard.press("Escape");
  console.log(
    "PASS offline default, batch preview, cancel, explicit consent and partial fallback",
  );
  await click(".analysis-open");
  const findings = p.locator(".insights .finding");
  await findings.first().hover();
  await p.locator(".finding-list").evaluate((el) => (el.scrollTop = 360));
  await click(".insight-switch button:last-child");
  await p.locator(".cloud-rows input").first().waitFor();
  assert.equal(await p.locator("dialog[open]").count(), 1);
  await click(".insight-switch button:first-of-type");
  assert.equal(
    await p.locator(".finding-list").evaluate((el) => el.scrollTop),
    360,
  );
  await p.locator(".finding-list").evaluate((el) => (el.scrollTop = 0));
  await findings.first().hover();
  const positions = () =>
    p.evaluate(() =>
      [
        ".insights header",
        ".category-line",
        ".insight-grid section:last-child h3",
        ".insights .finding",
      ].map(
        (selector) =>
          document.querySelector(selector).getBoundingClientRect().top,
      ),
    );
  const before = await positions();
  await p.mouse.wheel(0, 540);
  await p.waitForFunction(
    (y) => document.querySelector(".finding").getBoundingClientRect().top < y,
    before[3],
  );
  assert.deepEqual((await positions()).slice(0, 3), before.slice(0, 3));
  await findings.last().focus();
  await p.waitForFunction(
    () =>
      document.querySelector(".finding:last-child").getBoundingClientRect()
        .bottom <=
      document.querySelector(".insights").getBoundingClientRect().bottom,
  );
  assert.deepEqual((await positions()).slice(0, 3), before.slice(0, 3));
  await p.keyboard.press("Escape");
  await click(".analysis-open");
  assert.equal(
    await p.locator(".finding-list").evaluate((el) => el.scrollTop),
    0,
  );
  await p.keyboard.press("Escape");
  for (const viewport of [
    { width: 1062, height: 723 },
    { width: 900, height: 600 },
    { width: 1100, height: 500 },
  ]) {
    await p.setViewportSize(viewport);
    await click(".analysis-open");
    const top = (await positions())[0];
    await findings.last().focus();
    await p.waitForFunction(
      () =>
        document.querySelector(".finding:last-child").getBoundingClientRect()
          .bottom <=
        document.querySelector(".insights").getBoundingClientRect().bottom,
    );
    assert.equal((await positions())[0], top);
    await p.keyboard.press("Escape");
  }
  await p.setViewportSize({ width: 1190, height: 780 });
  console.log(
    "PASS independent insights scrolling, last row, compact windows and reopen",
  );
  await click(".theme-toggle");
  await p.waitForFunction(
    () => document.documentElement.dataset.theme === "light",
  );
  await p.getByRole("button", { name: "环图" }).click();
  await p.waitForFunction(() => localStorage.usageView === "ring");
  await p.getByRole("button", { name: "矩形图" }).click();
  await p.waitForFunction(() => localStorage.usageView === "orbit");
  await click('[aria-label="下一页"]');
  await visible("Folder 101");
  await click('[aria-label="首页"]');
  await visible("Folder 001");
  await click("th.col-name button");
  await p.waitForFunction(() => window.calls.at(-1).sort === "name");
  await p.keyboard.press("Control+f");
  const search = p.locator('input[aria-label="过滤当前目录"]');
  assert(await search.evaluate((e) => e === document.activeElement));
  await search.fill("Rust");
  await visible("Rust");
  const scope = p.locator(".chart-scope");
  await scope.filter({ hasText: "筛选结果" }).waitFor();
  assert.match(await scope.textContent(), /筛选结果.*1 项.*未匹配项.*不可进入/);
  const rest = p.locator(".om-tile.is-rest");
  assert.equal(await rest.getAttribute("role"), "img");
  assert.match(await rest.getAttribute("title"), /不可进入/);
  await rest.click();
  assert.equal(await search.inputValue(), "Rust");
  await p.getByRole("button", { name: "环图" }).click();
  assert.match(await p.locator(".dist-rest").innerText(), /不可进入/);
  const chartScope = p.locator(".scope-choice select");
  await chartScope.selectOption("all");
  assert.match(await scope.innerText(), /忽略筛选和分页/);
  assert.equal(await p.locator(".dist-entry").count(), 6);
  assert.equal(await search.inputValue(), "Rust");
  await chartScope.selectOption("page");
  assert.equal(await p.locator(".dist-entry").count(), 1);
  await p.getByRole("button", { name: "矩形图" }).click();
  await click("button.om-tile");
  await visible("child.txt");
  assert.match(await p.locator(".folder-count").innerText(), /^1 个文件/);
  assert.match(await p.locator(".scan-totals").innerText(), /本次扫描/);
  assert.match(
    await p.locator(".scan-overview").innerText(),
    /USN 恢复.*3.89 s/,
  );
  assert.deepEqual(await p.locator(".scan-totals button").allTextContents(), [
    "错误 21",
    "估算 3",
    "跳过 1,467",
  ]);
  await click(".scan-overview");
  await p.getByText(/不是首次冷扫描耗时/).waitFor();
  await p
    .locator(".diag-card-title")
    .filter({ hasText: /825 条变更/ })
    .waitFor();
  assert.match(await p.locator(".diag-kv").textContent(), /文件121目录121/);
  await click(".drawer-head .drawer-close:visible");
  await p.keyboard.press("Alt+ArrowUp");
  await visible("Rust");
  assert.equal(await search.inputValue(), "Rust");
  await click(".new-scan");
  await click(".back-overview");
  assert.equal(await search.inputValue(), "Rust");
  await visible("Rust");
  await click(".search-open");
  const extra = p.locator(".extra-filters");
  assert(!(await extra.isVisible()));
  await click(".advanced-toggle");
  await p.locator("[name=extensions]").fill("txt");
  await p.locator("[name=metric]").selectOption("logical");
  await p.locator("[name=min]").fill("2");
  await click(".advanced-toggle");
  assert(!(await extra.isVisible()));
  assert.equal(await p.locator(".advanced-toggle b").innerText(), "3");
  await click(".disk-search .primary");
  await p.waitForFunction(() => window.lastSearch?.extensions === "txt");
  const advancedQuery = await p.evaluate(() => window.lastSearch);
  assert.equal(advancedQuery.min, 2 * 1048576);
  assert(advancedQuery.logical);
  await click(".advanced-toggle");
  await click(".extra-note button");
  await p.waitForFunction(() => window.lastSearch?.extensions === "");
  assert.equal(await p.locator(".advanced-toggle b").count(), 0);
  await click(".advanced-toggle");
  await p.locator(".hit-list button").last().click();
  assert.equal(await p.locator(".hit-nav span").innerText(), "已勾选文件 0");
  assert.match(
    await p.locator(".disk-search footer strong").innerText(),
    /当前行操作 · b.txt/,
  );
  const reveal = p.getByRole("button", { name: "在资源管理器中选中" });
  await reveal.click();
  assert.deepEqual(await p.evaluate(() => window.revealed), {
    path: "C:\\b.txt",
    select: true,
  });
  await p.locator(".hit-list input").first().check();
  assert.match(await p.locator(".hit-nav span").innerText(), /已勾选文件 1/);
  await p.getByRole("button", { name: "用资源管理器打开所在目录" }).click();
  assert.deepEqual(await p.evaluate(() => window.revealed), {
    path: "C:\\b.txt",
    select: false,
  });
  await p.keyboard.press("Escape");
  console.log(
    "PASS scan scope, USN diagnostics, Rust remainder, drilldown, hidden advanced filters, selection and Explorer arguments",
  );
  await search.fill("nonmatching");
  await p.locator(".empty-state").waitFor();
  assert.equal(await p.locator(".allocation-bar button").count(), 0);
  assert.match(await scope.textContent(), /筛选结果 0 项.*未匹配项/);
  await click(".empty-state button");
  await visible("Folder 001");
  await search.fill("011");
  await p.waitForFunction(() => window.calls.at(-1).filter === "011");
  await search.fill("012");
  await visible("Folder 012");
  await p.waitForTimeout(550);
  await visible("Folder 012");
  assert.equal(await p.locator("tbody tr").count(), 1);
  console.log(
    "PASS theme, charts, sorting, paging, keyboard, out-of-order results",
  );
  await p
    .locator("tbody")
    .getByText("Folder 012", { exact: true })
    .first()
    .click();
  await visible("child.txt");
  await p.keyboard.press("Alt+ArrowUp");
  await visible("Folder 012");
  assert.equal(await search.inputValue(), "012");
  await p.evaluate(() => (window.slow = true));
  await scan();
  await click(".scan-btn.is-scanning");
  await visible("Folder 012");
  await p.evaluate(() => {
    window.slow = false;
    window.fail = true;
  });
  await scan();
  await visible("Folder 012");
  assert.equal(await p.evaluate(() => window.calls.at(-1).reportId), 1);
  console.log("PASS directory history, cancel and error recovery");
  await p.evaluate(() => (window.fail = false));
  await click(".admin-launch");
  await scan();
  await p.waitForFunction(() => window.calls.at(-1)?.reportId === 2);
  await p.evaluate(() => (window.disconnect = true));
  await scan();
  await p.locator(".admin-launch").waitFor();
  await p.waitForFunction(
    () =>
      !document.querySelector("tbody") &&
      !document.querySelector(".scan-btn.is-scanning"),
  );
  await scan();
  await p.waitForFunction(() => window.calls.at(-1)?.reportId === 3);
  await visible("Folder 001");
  assert.deepEqual(errors, []);
  console.log("PASS worker disconnect and standard rescan");
} finally {
  await browser.close();
}
