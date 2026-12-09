import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SignJWT } from "jose";
import { SCHEMA_SQL } from "../src/lib/schema";
import { vilniusDateString } from "../src/lib/timezone";

test("authenticated upload, history and undo against the production server", { timeout: 120_000 }, async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "homework-api-"));
  const dbPath = path.join(directory, "test.db");
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO users (id, google_sub, email, name, role) VALUES ('parent', 'parent', 'parent@example.test', 'Tėvai', 'parent');
    INSERT INTO users (id, google_sub, email, name, role) VALUES ('kid', 'kid', 'kid@example.test', 'Vaikas', 'kid');
    INSERT INTO homework_items (id, source_id, subject, description, due_date) VALUES ('overdue', 'overdue', 'Matematika', 'Trys puslapiai', '2020-01-01');
  `);
  const today = vilniusDateString();
  const insertRemark = db.prepare(`
    INSERT INTO remark_items (id, kind, occurred_at, subject, teacher, body, announcement_day)
    VALUES (?, ?, ?, 'Dailė', 'Mokytoja', 'Pavyzdys', ?)
  `);
  insertRemark.run("old", "praise", "2020-01-01 14:00:00", null);
  insertRemark.run("new", "concern", `${today} 14:00:00`, today);
  insertRemark.run("info", "info", `${today} 15:00:00`, today);
  db.close();
  const secret = "integration-test-session-secret-123456789";
  async function cookie(role: string) {
    const token = await new SignJWT({ role, name: role, email: `${role}@example.test` })
      .setProtectedHeader({ alg: "HS256" }).setSubject(role).setExpirationTime("10m")
      .sign(new TextEncoder().encode(secret));
    return `auth-token=${token}`;
  }
  const parent = await cookie("parent");
  const kid = await cookie("kid");
  const port = 33000 + Math.floor(Math.random() * 10000);
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { ...process.env, DB_PATH: dbPath, UPLOAD_DIR: path.join(directory, "uploads"),
      SESSION_SECRET: secret, GEMINI_API_KEY: "", SCRAPE_CRON: "0 0 1 1 *", NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (server.exitCode === null) {
      const exited = new Promise<void>((resolve) => server.once("exit", () => resolve()));
      server.kill("SIGTERM");
      await exited;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 30_000);
    server.on("error", reject);
    server.once("exit", () => { clearTimeout(timer); reject(new Error(`Server exited: ${output}`)); });
    const capture = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("Ready in")) { clearTimeout(timer); resolve(); }
    };
    server.stdout.on("data", capture);
    server.stderr.on("data", capture);
  });

  async function request(url: string, session?: string, init: RequestInit = {}) {
    return fetch(`${base}${url}`, { ...init, headers: { ...init.headers, ...(session ? { cookie: session } : {}) } });
  }
  function photos(count: number, invalid = false) {
    const form = new FormData();
    form.append("homeworkId", "overdue");
    for (let index = 0; index < count; index++) {
      form.append("file", new File([`page ${index}`], `${index}.jpg`, { type: invalid && index === count - 1 ? "text/plain" : "image/jpeg" }));
    }
    return form;
  }
  await t.test("remarks are private and announcements and read state are per user", async () => {
    const post = { method: "POST" };
    const announce = "/api/remarks/new/announce";
    assert.equal((await request("/api/remarks")).status, 401);
    assert.equal((await request(announce, undefined, post)).status, 401);
    assert.deepEqual(await (await request("/api/remarks/old/announce", parent, post)).json(), { claimed: false });
    assert.deepEqual(await (await request("/api/remarks/info/announce", parent, post)).json(), { claimed: false });
    const initial = await (await request("/api/remarks", parent)).json();
    assert.equal(initial.unreadCount, 3);
    assert.equal(initial.items[0].kind, "info");
    assert.equal(initial.mood, "concern");
    assert.equal(initial.announcement.id, "new");
    assert.equal((await (await request("/api/remarks", kid)).json()).mood, "concern");

    const claims = await Promise.all([request(announce, parent, post), request(announce, parent, post)]);
    const results = await Promise.all(claims.map((response) => response.json()));
    assert.deepEqual(results.map((result) => result.claimed).sort(), [false, true]);
    assert.deepEqual(await (await request(announce, kid, post)).json(), { claimed: true });

    assert.equal((await request("/api/remarks/new/read", parent, post)).status, 200);
    assert.equal((await request("/api/remarks/missing/read", parent, post)).status, 404);
    const parentView = await (await request("/api/remarks", parent)).json();
    assert.equal(parentView.unreadCount, 2);
    assert.equal(parentView.items.find((item: { id: string }) => item.id === "new")?.read, true);
    assert.equal(parentView.announcement, null);
    assert.equal(parentView.mood, "concern");
    const kidView = await (await request("/api/remarks", kid)).json();
    assert.equal(kidView.unreadCount, 3);
    assert.equal(kidView.mood, null);
  });
  await t.test("tutor requires a child session and validates requests", async () => {
    const options = (body: unknown) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const valid = { subject: "math", question: "Kas yra trupmena?", history: [] };
    assert.equal((await request("/api/tutor", undefined, options(valid))).status, 401);
    assert.equal((await request("/api/tutor", parent, options(valid))).status, 403);
    assert.equal((await request("/api/tutor", kid, options({ ...valid, subject: "other" }))).status, 400);
    assert.equal((await request("/api/tutor", kid, options({ ...valid, question: "  " }))).status, 400);
    assert.equal((await request("/api/tutor", kid, options(valid))).status, 503);
  });
  await t.test("parent-only mutations/history and authenticated photos", async () => {
    const exerciseRetry = "/api/homework/overdue/exercise-retry";
    assert.equal((await request(exerciseRetry, undefined, { method: "POST" })).status, 401);
    assert.equal((await request(exerciseRetry, parent, { method: "POST" })).status, 403);
    const missing = new FormData();
    missing.set("attempt", "1");
    assert.equal((await request(exerciseRetry, kid, { method: "POST", body: missing })).status, 404);
    assert.equal((await request("/api/homework/overdue/done", undefined, { method: "DELETE" })).status, 401);
    assert.equal((await request("/api/homework/overdue/done", kid, { method: "DELETE" })).status, 403);
    assert.equal((await request("/api/homework/overdue/done", kid, { method: "POST" })).status, 403);
    assert.equal((await request("/api/homework/missing/done", parent, { method: "DELETE" })).status, 404);
    assert.equal((await request("/api/homework/history", kid)).status, 403);
    assert.equal((await request("/api/homework/quality", kid)).status, 403);
    assert.equal((await request("/api/homework/quality", parent)).status, 200);
    const anonymousPage = await request("/quality", undefined, { redirect: "manual" });
    assert.equal(anonymousPage.status, 307);
    assert.equal(anonymousPage.headers.get("location"), "/login");
    const kidPage = await request("/quality", kid, { redirect: "manual" });
    assert.equal(kidPage.status, 307);
    assert.equal(kidPage.headers.get("location"), "/kid");
    assert.equal((await request("/quality", parent)).status, 200);
    assert.equal((await request("/api/upload", undefined, { method: "POST", body: photos(1) })).status, 401);
  });
  await t.test("a child can request and withdraw help before submitting work", async () => {
    const url = "/api/homework/overdue/help-request";
    const body = JSON.stringify({ part: "3 užduotis", question: "Nuo ko pradėti?" });
    const options = { method: "POST", headers: { "Content-Type": "application/json" }, body };
    assert.equal((await request(url, undefined, options)).status, 401);
    assert.equal((await request(url, parent, options)).status, 403);
    assert.equal((await request("/api/homework/missing/help-request", kid, options)).status, 404);
    assert.equal((await request(url, kid, options)).status, 200);
    const parentView = await (await request("/api/homework/today", parent)).json();
    assert.deepEqual(parentView.items[0].helpRequests, [{ userId: "kid", userName: "Vaikas", part: "3 užduotis", question: "Nuo ko pradėti?" }]);
    assert.equal(parentView.items[0].submissions.length, 0);
    assert.equal((await request(url, kid, { method: "DELETE" })).status, 200);
    assert.deepEqual((await (await request("/api/homework/today", parent)).json()).items[0].helpRequests, []);
    const form = new FormData();
    form.set("mode", "start");
    assert.equal((await request("/api/homework/overdue/start-help", kid, { method: "POST", body: form })).status, 400);
    form.set("photo", new File(["sample"], "task.jpg", { type: "image/jpeg" }));
    assert.equal((await request("/api/homework/overdue/start-help", kid, { method: "POST", body: form })).status, 503);
  });
  await t.test("retained photos can be retried and expired photos are identified", async () => {
    const first = await (await request("/api/upload", kid, { method: "POST", body: photos(1) })).json();
    const retry = photos(1);
    retry.append("retained", first.imagePath);
    const response = await request("/api/upload", kid, { method: "POST", body: retry });
    assert.equal(response.status, 200);
    const second = await response.json();
    assert.equal(second.imagePaths.length, 2);
    assert.equal(second.imagePaths[0], first.imagePath);
    const foreign = photos(1);
    foreign.append("retained", "/api/uploads/not-owned.jpg");
    assert.equal((await request("/api/upload", kid, { method: "POST", body: foreign })).status, 400);
    const filename = path.basename(first.imagePath);
    rmSync(path.join(directory, "uploads", filename));
    const expired = new FormData();
    expired.append("homeworkId", "overdue");
    expired.append("retained", first.imagePath);
    const missing = await request("/api/upload", kid, { method: "POST", body: expired });
    assert.equal(missing.status, 409);
    assert.match((await missing.json()).error, /1 nuotrauka nepasiekiama/);
    const report = await (await request("/api/homework/quality", parent)).json();
    assert.ok(report.summary.assignments >= 1);
  });
  await t.test("single-photo compatibility, seven-photo replacement, and invalid-set rollback", async () => {
    const single = await request("/api/upload", kid, { method: "POST", body: photos(1) });
    assert.equal(single.status, 200);
    const response = await request("/api/upload", kid, { method: "POST", body: photos(7) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.imagePaths.length, 7);
    assert.equal(result.imagePath, result.imagePaths[0]);
    assert.equal(result.completed, false);
    assert.equal(result.ai, null);
    assert.equal((await request(result.imagePath)).status, 401);
    const uploadedImage = await request(result.imagePath, parent);
    assert.equal(uploadedImage.status, 200);
    assert.equal(uploadedImage.headers.get("cache-control"), "private, no-store");
    for (const body of [photos(0), photos(8), photos(2, true)]) {
      assert.equal((await request("/api/upload", kid, { method: "POST", body })).status, 400);
    }
    const today = await (await request("/api/homework/today", kid)).json();
    assert.equal(today.items[0].mineDone, false);
    assert.equal(today.items[0].submissions.length, 1);
    assert.deepEqual(today.items[0].submissions[0].imagePaths, result.imagePaths);
  });
  await t.test("completion evidence and repeated undo restore overdue work without losing photos", async () => {
    assert.equal((await request("/api/homework/overdue/done", parent, { method: "POST" })).status, 200);
    const history = await (await request("/api/homework/history", parent)).json();
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].doneSource, "parent");
    assert.equal(history.items[0].submissions[0].imagePaths.length, 7);
    assert.equal((await request("/api/upload", kid, { method: "POST", body: photos(1) })).status, 409);
    assert.equal((await (await request("/api/homework/today", kid)).json()).items.length, 0);
    for (let index = 0; index < 2; index++) {
      const response = await request("/api/homework/overdue/done", parent, { method: "DELETE" });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).ok, true);
    }
    assert.equal((await (await request("/api/homework/history", parent)).json()).items.length, 0);
    for (const session of [parent, kid]) {
      const today = await (await request("/api/homework/today", session)).json();
      assert.equal(today.items[0].id, "overdue");
      assert.equal(today.items[0].submissions[0].imagePaths.length, 7);
      assert.equal(today.items[0].mineDone, false);
    }
  });

  // Optional browser coverage using an installed Playwright module, without
  // requiring browser binaries for the normal HTTP integration suite.
  if (process.env.HOMEWORK_PLAYWRIGHT_MODULE) {
    await t.test("mobile photo drafts, retry, parent evidence, and undo", async () => {
      const { chromium } = await import(process.env.HOMEWORK_PLAYWRIGHT_MODULE!);
      const browser = await chromium.launch({ headless: true, executablePath: process.env.HOMEWORK_CHROME_PATH });
      try {
        const context = await browser.newContext({ viewport: { width: 393, height: 873 }, isMobile: true, hasTouch: true });
        await context.addCookies([{ name: "auth-token", value: kid.slice("auth-token=".length), url: base }]);
        const page = await context.newPage();
        const browserErrors: string[] = [];
        page.on("pageerror", (error: Error) => browserErrors.push(error.message));
        await page.goto(`${base}/kid`);
        await page.getByText("Vėluojantys darbai", { exact: true }).waitFor();
        await page.getByRole("button", { name: /Pateikti iš naujo/ }).click();
        const gallery = page.getByRole("button", { name: "Iš galerijos" });
        assert.equal(await gallery.isDisabled(), true);
        const retained = page.getByRole("button", { name: /Pašalinti išsaugotą \d nuotrauką/ });
        for (let remaining = await retained.count(); remaining > 0; remaining--) {
          await retained.first().click();
        }
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2WQAAAABJRU5ErkJggg==", "base64");
        const file = (name: string) => ({ name, mimeType: "image/png", buffer: png });
        await page.locator('input[capture="environment"]:has(+ input[multiple])').setInputFiles(file("page1.png"));
        await page.locator('input[multiple]').setInputFiles([file("page2.png"), file("page3.png")]);
        assert.equal(await gallery.isEnabled(), true);
        await page.getByRole("button", { name: "Pašalinti 2 nuotrauką" }).click();
        await page.locator('input[multiple]').setInputFiles(file("replacement.png"));
        await page.setViewportSize({ width: 320, height: 740 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        if (process.env.HOMEWORK_SCREENSHOT_DIR) {
          await page.screenshot({ path: path.join(process.env.HOMEWORK_SCREENSHOT_DIR, "homework-kid.png"), fullPage: true });
        }
        await page.route("**/api/upload", (route: { fulfill: (value: unknown) => Promise<void> }) => route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Bandomoji klaida"}' }));
        await page.getByRole("button", { name: "Pateikti vertinimui" }).click();
        await page.getByRole("alert").filter({ hasText: "Bandomoji klaida" }).waitFor();
        assert.equal(await page.getByRole("button", { name: /Pašalinti \d nuotrauką/ }).count(), 3);
        await page.unroute("**/api/upload");
        await page.getByRole("button", { name: "Pateikti vertinimui" }).click();
        await page.getByRole("status").filter({ hasText: "Nuotraukos išsaugotos" }).waitFor();
        assert.equal(await page.getByRole("button", { name: /Pašalinti \d nuotrauką/ }).count(), 0);
        await context.addCookies([{ name: "auth-token", value: parent.slice("auth-token=".length), url: base }]);
        await page.goto(`${base}/dashboard`);
        await page.getByRole("button", { name: "Pažymėti kaip atliktą" }).click();
        await page.getByRole("status").waitFor();
        await page.goto(`${base}/history`);
        await page.getByText(/Tėvų pažymėta kaip atlikta/).waitFor();
        assert.equal(await page.getByRole("link", { name: /atverti visą dydį/ }).count(), 3);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        if (process.env.HOMEWORK_SCREENSHOT_DIR) {
          await page.screenshot({ path: path.join(process.env.HOMEWORK_SCREENSHOT_DIR, "homework-history.png"), fullPage: true });
        }
        await page.getByRole("button", { name: "Pažymėti kaip neatliktą" }).click();
        await page.getByRole("status").filter({ hasText: "Darbas grąžintas" }).waitFor();
        assert.deepEqual(browserErrors, []);
      } finally { await browser.close(); }
    });
  }
});
