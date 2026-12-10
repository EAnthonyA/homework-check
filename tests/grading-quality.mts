import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SignJWT } from "jose";
import { SCHEMA_SQL } from "../src/lib/schema";
import { MAX_TEXT_CHECKS } from "../src/lib/homework-checklist";

const { chromium } = await import(process.env.HOMEWORK_PLAYWRIGHT_MODULE || "playwright");
const directory = mkdtempSync(path.join(tmpdir(), "homework-quality-db-"));
const screenshots = mkdtempSync(path.join(tmpdir(), "homework-quality-results-"));
const dbPath = path.join(directory, "app.db");
const uploads = path.join(directory, "uploads");
const db = new DatabaseSync(dbPath);
const secret = randomUUID();
const schoolNote = "Atlik užduotis iš p. 21–22.";
const route = "/api/homework/mathematics/checklist";
type BrowserResponse = { url(): string; request(): { method(): string } };
const parts = {
  first: "p. 21, 33b",
  misread: "p. 21, 33d",
  unclear: "p. 22, 33b",
  missing: "p. 22, 50",
  extra: "p. 22, 45a",
};
const questions = {
  first: "Kiek yra 7 × 6?",
  misread: "Kiek yra 8 + 4?",
  misreadByAi: "Kek yra 8 + 4?",
  unclear: "Kiek yra 54 ÷ 6?",
  missing: "Kiek yra 6 × 6?",
};
const divisibilityInstruction = "Išrinkite tuos skaičius, kurie dalijasi iš:";
const divisibilityPrompt = "Atranka iš sąrašo. Duoti skaičiai: 120; 345; 412; 500; 618; 723; 810; 904; 1300. " + divisibilityInstruction;
const divisibilityQuestion = divisibilityPrompt + " c) 10;";
const divisibilityCorrection = "Kurie iš skaičių 120, 345, 412, 500, 618, 723, 810, 904 ir 1300 dalijasi iš 10?";
const divisibilityAnswer = "120, 500, 810, 1300";

function seedFragmentedChecklist() {
  const note = "Išspręsk 12 užduotį.";
  db.prepare("INSERT INTO homework_items (id, source_id, subject, description, due_date) VALUES ('divisibility', 'divisibility', 'Matematika', ?, '2030-01-01')")
    .run(note);
  const debug = {
    model: "quality-primary",
    checks: [
      { part: "12 a)", questionRead: divisibilityPrompt + " a) 2;" },
      { part: "12 c)", questionRead: "c) 10;" },
    ],
    verification: {
      model: "quality-verifier",
      checks: [
        { part: "12 a)", questionRead: divisibilityInstruction + " a) 2;" },
        { part: "12 c)", questionRead: divisibilityInstruction + " c) 10;" },
      ],
    },
  };
  db.prepare("INSERT INTO submissions (id, user_id, homework_id, image_path, ai_debug) VALUES ('divisibility', 'kid', 'divisibility', '/api/uploads/worksheet.png', ?)")
    .run(JSON.stringify(debug));
  const exercises = debug.checks.map(({ part, questionRead }, index) => ({
    id: index === 0 ? "12-a" : "12-c",
    name: part,
    page: null,
    required: true,
    status: index === 0 ? "correct" : "needs_input",
    question: questionRead,
    questionConfirmed: index === 0,
    questionCorrection: null,
    answer: "",
    hint: "",
    checkedBy: index === 0 ? "text" : null,
  }));
  db.prepare("INSERT INTO homework_checklists (submission_id, revision, assignment, checklist) VALUES ('divisibility', 1, ?, ?)")
    .run(JSON.stringify(["Matematika", note, null]), JSON.stringify({ version: 3, scope: "child", exercises }));
  return note;
}

function seedColoringChecklist() {
  const note = "Skirtingomis spalvomis pažymėk kalbos dalis.";
  const legend = [{ color: "geltona", label: "daiktavardžius" }, { color: "oranžinė", label: "veiksmažodžius" }];
  const exercises = Array.from({ length: MAX_TEXT_CHECKS + 1 }, (_, index) => {
    const number = index + 1;
    const sentence = index === 0 ? "Katė ilgai miega." : "Šuo loja.";
    return {
      id: `p-82-3-${number}`, name: `p. 82, 3.${number}`, page: 82, required: true,
      status: "needs_input", question: `${note} ${sentence} Spalvų reikšmės – geltona – daiktavardžius, oranžinė – veiksmažodžius.`,
      questionConfirmed: true, questionCorrection: null, answer: "", hint: "", checkedBy: null, wordColoring: true,
      coloring: { sentence, legend, marks: index === 0 ? [null, null, "oranžinė"] : ["geltona", "oranžinė"] },
    };
  });
  db.prepare("INSERT INTO homework_items (id, source_id, subject, description, due_date) VALUES ('coloring', 'coloring', 'Lietuvių kalba', ?, '2030-01-01')")
    .run(note);
  db.exec("INSERT INTO submissions (id, user_id, homework_id, image_path) VALUES ('coloring', 'kid', 'coloring', '/api/uploads/worksheet.png')");
  db.prepare("INSERT INTO homework_checklists (submission_id, revision, assignment, checklist) VALUES ('coloring', 1, ?, ?)")
    .run(JSON.stringify(["Lietuvių kalba", note, null]), JSON.stringify({ version: 0, scope: "photos", exercises }));
  return note;
}

function photoEvaluation(verifier: boolean) {
  const checks = [
    { part: parts.first, questionRead: questions.first, answerRead: "42", verdict: "correct" },
    { part: parts.misread, questionRead: questions.misreadByAi, answerRead: "12", verdict: "incorrect" },
    { part: parts.unclear, questionRead: questions.unclear, answerRead: "neįskaitoma", verdict: "unverifiable" },
    { part: parts.missing, questionRead: questions.missing, answerRead: "neįskaitoma", verdict: "unverifiable" },
  ];
  if (!verifier) checks.push({ part: parts.extra, questionRead: "neįskaitoma", answerRead: "neįskaitoma", verdict: "unverifiable" });

  return {
    done: false,
    canVerifyCorrectness: true,
    correct: false,
    summary: "Peržiūrėk užduotis.",
    needsWork: [parts.misread + " — Patikrink sudėties veiksmą."],
    debug: {
      checks,
      assignedParts: null,
      schoolParts: ["p. 21", "p. 22"],
      taskTextVisibility: "clear",
      handwritingLegibility: "mixed",
      notes: [],
    },
  };
}

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  return address.port;
}

const photoCalls: string[] = [];
const textCalls: Array<Array<{ id: string; question: string; answer: string; originalQuestion?: string }>> = [];
let omittedMissingAnswer = false;
let waitForRetry: Promise<void> | undefined;
const provider = createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const requestParts = parsed.contents[0].parts;
    let payload: object;
    if (req.url?.includes("gemini-3.1-flash-lite")) {
      assert.equal(requestParts.length, 1);
      assert.deepEqual(Object.keys(requestParts[0]), ["text"]);
      const inputs = JSON.parse(requestParts[0].text) as (typeof textCalls)[number];
      inputs.forEach(input => assert.deepEqual(Object.keys(input).sort(),
        input.originalQuestion ? ["answer", "id", "originalQuestion", "question"] : ["answer", "id", "question"]));
      textCalls.push(inputs);
      await waitForRetry;

      // Omit an item once to exercise mixed batch results and recovery after refresh.
      payload = inputs.filter(input => input.question !== questions.missing || omittedMissingAnswer)
        .map(input => ({ id: input.id, status: ["11", "8", "120"].includes(input.answer) ? "incorrect" : "correct",
          hint: ({
            "11": "Dar kartą sudėk abu skaičius.",
            "8": "Patikrink dalybą daugybos veiksmu.",
            "120": "Patikrink ir kitus sąrašo skaičius.",
          } as Record<string, string>)[input.answer] ?? "",
          ...(input.originalQuestion && { similarity: input.question.includes("2 + 2") ? 20 : 95 }) }));
      if (inputs.some(input => input.question === questions.missing)) omittedMissingAnswer = true;
    } else {
      assert.equal(requestParts.filter((part: { inlineData?: unknown }) => part.inlineData).length, 2);
      assert.match(parsed.systemInstruction.parts[0].text, /For each subpart, repeat the complete shared prompt verbatim/);
      const verifier = Boolean(req.url?.includes("quality-verifier"));
      photoCalls.push(verifier ? "verifier" : "primary");
      payload = photoEvaluation(verifier);
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }));
  } catch (error) {
    console.error("Replay error", error);
    res.writeHead(500).end();
  }
});

async function launchApp(providerPort: number) {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, DB_PATH: dbPath, UPLOAD_DIR: uploads, SESSION_SECRET: secret,
      SCRAPE_CRON: "0 0 1 1 *", NODE_ENV: "production",
      GEMINI_API_KEY: "local-test-key", GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:" + providerPort,
      GEMINI_VISION_MODEL: "quality-primary", GEMINI_VERIFIER_MODEL: "quality-verifier", GEMINI_TEXT_GRADING_MODEL: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Server startup timed out: " + output)), 30_000);
    app.stdout.on("data", chunk => {
      output += chunk.toString();
      if (output.includes("Ready in")) { clearTimeout(timer); resolve("http://127.0.0.1:" + port); }
    });
    app.stderr.on("data", chunk => { output += chunk.toString(); });
    app.once("exit", () => { clearTimeout(timer); reject(new Error("Server exited: " + output)); });
    app.once("error", reject);
  });
  return { app, ready };
}

const mobile = { viewport: { width: 393, height: 873 }, deviceScaleFactor: 2.75,
  isMobile: true, hasTouch: true, locale: "lt-LT", reducedMotion: "reduce" as const };

async function contextFor(browser: Awaited<ReturnType<typeof chromium.launch>>, base: string, id: string, role: "kid" | "parent", name: string) {
  const context = await browser.newContext(mobile);
  const token = await new SignJWT({ role, name, email: id + "@example.test" }).setSubject(id)
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(secret));
  await context.addCookies([{ name: "auth-token", value: token, url: base }]);
  return context;
}

let app: ChildProcess | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO users (id, google_sub, email, name, role) VALUES
      ('kid', 'kid', 'kid@example.test', 'Mokinys', 'kid'),
      ('other', 'other', 'other@example.test', 'Kitas mokinys', 'kid'),
      ('parent', 'parent', 'parent@example.test', 'Tėvai', 'parent');
  `);
  db.prepare("INSERT INTO homework_items (id, source_id, subject, description, due_date) VALUES ('mathematics', 'mathematics', 'Matematika', ?, '2030-01-01')")
    .run(schoolNote);
  const running = await launchApp(await listen(provider));
  app = running.app;
  const base = await running.ready;
  browser = await chromium.launch({ headless: true, executablePath: process.env.HOMEWORK_CHROME_PATH });
  const context = await contextFor(browser, base, "kid", "kid", "Mokinys");
  const parent = await contextFor(browser, base, "parent", "parent", "Tėvai");
  const other = await contextFor(browser, base, "other", "kid", "Kitas mokinys");
  const page = await context.newPage();
  const parentPage = await parent.newPage();
  const sheet = await context.newPage();

  async function snapshot(filename: string, target = page) {
    await target.screenshot({ path: path.join(screenshots, filename + ".png"), fullPage: true, animations: "disabled" });
  }

  await sheet.setContent('<main style="width:330px;padding:24px;font:18px serif"><h2>Matematika · p. 21–22</h2><p>33b. Kiek yra 7 × 6?</p><p>33d. Kiek yra 8 + 4?</p><p>33b. Kiek yra 54 ÷ 6?</p><p>50. Kiek yra 6 × 6?</p></main>');
  const worksheet = await sheet.locator("main").screenshot();
  await sheet.setContent('<main style="width:330px;padding:24px;background:#fffcf0;font:22px cursive"><p>p. 21 · 33b. 42</p><p>p. 21 · 33d. 12</p><p style="filter:blur(3px)">p. 22 · 33b. 9</p></main>');
  const answers = await sheet.locator("main").screenshot();
  await sheet.close();

  await page.goto(base + "/kid");
  const card = page.locator("article").filter({ hasText: schoolNote });
  await card.getByRole("button", { name: /Atlikau — pateikti/ }).click();
  await card.locator('input[type=file][multiple]').setInputFiles([
    { name: "uzduotys.png", mimeType: "image/png", buffer: worksheet },
    { name: "sprendimai.png", mimeType: "image/png", buffer: answers },
  ]);
  await snapshot("01-nuotraukos");
  const submitted = page.waitForResponse((response: BrowserResponse) => response.url().endsWith("/api/upload"));
  await card.getByRole("button", { name: /Pateikti vertinimui/ }).click();
  assert.equal((await submitted).status(), 200);
  await card.getByText("1 iš 5 atlikta", { exact: true }).waitFor();
  assert.deepEqual(photoCalls.sort(), ["primary", "verifier"]);
  await snapshot("02-dalinis-vertinimas");

  await parentPage.goto(base + "/dashboard");
  await parentPage.getByText("1 iš 5 atlikta", { exact: true }).waitFor();
  await snapshot("03-tevu-perziura", parentPage);
  const otherToday = await (await other.request.get(base + "/api/homework/today")).json();
  assert.deepEqual(otherToday.items[0].submissions, []);
  assert.equal((await other.request.post(base + route, { data: {} })).status(), 404);
  assert.equal((await parent.request.post(base + route, { data: {} })).status(), 403);

  await card.getByText("Ar sąraše yra visos dalys?").click();
  await snapshot("04-sarasas-skleidziamas");
  await card.getByText("Pastebėjai sąraše užduotį, kurios tau neuždavė? Spausk čia.").click();
  await snapshot("04-pasalinti-isskleista");
  await card.getByRole("button", { name: "Paprašyti pašalinti " + parts.extra }).click();
  await card.getByText("Laukiama tėvų sprendimo · " + parts.extra).waitFor();
  await snapshot("04-prasymas-pasalinti");
  await parentPage.reload();
  const parentItem = parentPage.locator("li").filter({ hasText: parts.extra });
  await parentItem.getByText("Vaikas prašo pašalinti šią dalį.").waitFor();
  await snapshot("04-tevu-sprendimas", parentPage);
  await parentItem.getByRole("button", { name: "Pašalinti" }).click();
  await card.getByText("1 iš 4 atlikta", { exact: true }).waitFor();
  await snapshot("04-saraso-patikslinimas");
  await card.getByRole("button", { name: "Patvirtinti, kad sąrašas pilnas" }).click();
  await card.getByRole("button", { name: "Patvirtinti, kad sąrašas pilnas" }).waitFor({ state: "detached" });

  const row = (name: string) => card.locator("form li").filter({ has: page.getByText(name, { exact: true }) });
  await row(parts.misread).getByRole("checkbox").check();
  await row(parts.misread).getByRole("button", { name: /AI blogai perskaitė užduotį/ }).click();
  await row(parts.misread).getByLabel("Patikrink ir, jei reikia, pataisyk sąlygą").fill(questions.misread);
  await row(parts.misread).getByLabel("Tavo atsakymas").fill("11");
  await row(parts.unclear).getByRole("checkbox").check();
  await row(parts.unclear).getByLabel("Tavo atsakymas").fill("8");
  const checkButton = card.getByRole("button", { name: "Patikrinti pasirinktas dalis (2)" });
  await checkButton.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshots, "retry-input.png") });
  let releaseRetry!: () => void;
  waitForRetry = new Promise<void>(resolve => { releaseRetry = resolve; });
  await checkButton.click();
  try {
    await card.getByRole("button", { name: "Tikrinama…" }).waitFor();
    await page.screenshot({ path: path.join(screenshots, "retry-checking.png") });
  } finally {
    releaseRetry();
  }
  const feedback = page.getByRole("dialog");
  await feedback.getByText("Dar kartą sudėk abu skaičius.").waitFor();
  await feedback.getByText("Patikrink dalybą daugybos veiksmu.").waitFor();
  assert.equal(await feedback.getByRole("listitem").filter({ hasText: "Reikia pataisyti" }).count(), 2);
  await feedback.getByRole("heading", { name: "Dar pataisyk!" }).waitFor();
  assert.equal(await feedback.evaluate((el: HTMLElement) => el.matches(":modal")), true);
  const bounds = await feedback.boundingBox();
  assert.ok(bounds && Math.abs(bounds.y + bounds.height / 2 - mobile.viewport.height / 2) < 2);
  await page.screenshot({ path: path.join(screenshots, "retry-incorrect.png") });

  await feedback.getByRole("button", { name: "Taisyti atsakymą" }).click();
  assert.equal(await row(parts.misread).getByLabel("Tavo atsakymas").evaluate((el: HTMLElement) => el === document.activeElement), true);
  assert.equal(await row(parts.unclear).getByLabel("Tavo atsakymas").inputValue(), "8");
  await page.screenshot({ path: path.join(screenshots, "retry-edit.png") });
  await row(parts.misread).getByLabel("Tavo atsakymas").fill("12");
  await row(parts.misread).getByRole("link", { name: "Toliau · " + parts.unclear }).click();
  const secondHint = row(parts.unclear).getByText("Patikrink dalybą daugybos veiksmu.");
  const hintBounds = await secondHint.boundingBox();
  assert.ok(hintBounds && hintBounds.y >= 0 && hintBounds.y + hintBounds.height <= mobile.viewport.height);
  assert.equal(await row(parts.misread).getByLabel("Tavo atsakymas").inputValue(), "12");
  await page.screenshot({ path: path.join(screenshots, "retry-second-hint.png") });
  await row(parts.unclear).getByRole("checkbox").uncheck();
  await row(parts.misread).getByLabel("Patikrink ir, jei reikia, pataisyk sąlygą").fill("Kiek yra 2 + 2?");
  await row(parts.misread).getByLabel("Tavo atsakymas").fill("4");
  await card.getByRole("button", { name: "Patikrinti šią dalį" }).click();
  await feedback.getByRole("button", { name: "Peržiūrėti užduotį" }).click();
  await row(parts.misread).getByText(/Patikslinta sąlyga per daug skiriasi/).waitFor();
  await snapshot("05-atmesta-salyga");
  await row(parts.misread).getByLabel("Patikrink ir, jei reikia, pataisyk sąlygą").fill(questions.misread);
  await row(parts.misread).getByLabel("Tavo atsakymas").fill("12");
  await snapshot("05-salygos-pataisymas");
  await row(parts.unclear).getByRole("checkbox").check();
  await row(parts.unclear).getByLabel("Tavo atsakymas").fill("9");
  await row(parts.missing).getByRole("checkbox").check();
  await row(parts.missing).getByLabel("Tavo atsakymas").fill("36");
  await snapshot("06-bendras-tikrinimas");

  // Typed retries should work even after the uploaded files expire.
  const stored = db.prepare("SELECT image_paths FROM submissions WHERE homework_id = 'mathematics'").get()!;
  for (const saved of JSON.parse(String(stored.image_paths))) unlinkSync(path.join(uploads, path.basename(saved)));
  const response = page.waitForResponse((result: BrowserResponse) => result.url().endsWith(route) && result.request().method() === "POST");
  await card.getByRole("button", { name: "Patikrinti pasirinktas dalis (3)" }).click();
  const batch = await response;
  assert.equal(batch.status(), 200);
  await card.getByText("3 iš 4 atlikta", { exact: true }).waitFor();
  assert.equal(textCalls.length, 3);
  assert.equal(textCalls[0][0].originalQuestion, questions.misreadByAi);
  assert.deepEqual(textCalls[2].map(({ question, answer }) => [question, answer]), [
    [questions.misread, "12"], [questions.unclear, "9"], [questions.missing, "36"],
  ]);
  await feedback.getByText(/Liko nepatikrinta/).waitFor();
  await page.screenshot({ path: path.join(screenshots, "retry-mixed.png") });
  const repeated = await context.request.post(base + route, { data: batch.request().postDataJSON() });
  assert.equal(repeated.status(), 200);
  assert.deepEqual(await repeated.json(), await batch.json());
  assert.equal(textCalls.length, 3);

  await page.reload();
  await row(parts.missing).getByRole("checkbox").check();
  assert.equal(await row(parts.missing).getByLabel("Tavo atsakymas").inputValue(), "36");
  await row(parts.missing).getByText("Patikrinti nepavyko").waitFor();
  await snapshot("07-issaugotas-atsakymas");
  await card.getByRole("button", { name: "Patikrinti šią dalį" }).click();
  await card.waitFor({ state: "detached" });
  await page.getByText("Visos užduoties dalys patikrintos. Darbas išsaugotas istorijoje.").waitFor();
  assert.equal(textCalls.length, 4);
  assert.equal(db.prepare("SELECT done_source FROM homework_items WHERE id = 'mathematics'").get()?.done_source, "ai");
  await feedback.getByRole("heading", { name: "Darbas atliktas!" }).waitFor();
  await page.screenshot({ path: path.join(screenshots, "retry-complete.png") });
  await page.keyboard.press("Escape");
  await feedback.waitFor({ state: "detached" });
  await snapshot("08-atlikta");

  await page.getByRole("link", { name: "Atliktų darbų istorija" }).click();
  await page.getByText("4 iš 4 atlikta").waitFor();
  await snapshot("09-vaiko-istorija");
  await parentPage.goto(base + "/history");
  await parentPage.getByText("4 iš 4 atlikta").waitFor();
  await parentPage.getByText("Mokinys patikslino sąlygą: " + questions.misread).waitFor();
  await snapshot("10-tevu-istorija", parentPage);
  const otherHistory = await other.request.get(base + "/api/homework/history?mine=1");
  assert.deepEqual(await otherHistory.json(), { items: [] });
  assert.equal((await other.request.get(base + "/api/homework/history")).status(), 403);
  console.log("PASS photo upload, partial progress, list confirmation, corrected question, bulk retry, saved failure, completion, child and parent history");

  const divisibilityNote = seedFragmentedChecklist();
  await page.goto(base + "/kid");
  const divisibilityCard = page.locator("article").filter({ hasText: divisibilityNote });
  const subpart = divisibilityCard.locator('[data-exercise="12-c"]');
  await subpart.getByRole("checkbox").check();
  const question = subpart.getByLabel("Patikrink ir, jei reikia, pataisyk sąlygą");
  const answer = subpart.getByLabel("Tavo atsakymas");
  assert.equal(await question.inputValue(), divisibilityQuestion);
  await subpart.evaluate((element: HTMLElement) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: path.join(screenshots, "shared-prompt-01.png") });

  const checkSubpart = divisibilityCard.getByRole("button", { name: "Patikrinti šią dalį" });
  await answer.fill("120");
  await checkSubpart.click();
  await feedback.getByText("Patikrink ir kitus sąrašo skaičius.").waitFor();
  assert.deepEqual(textCalls[4], [{ id: "12-c", question: divisibilityQuestion, answer: "120" }]);
  await page.screenshot({ path: path.join(screenshots, "shared-prompt-02.png") });
  await feedback.getByRole("button", { name: "Taisyti atsakymą" }).click();

  await question.fill(divisibilityCorrection);
  await answer.fill(divisibilityAnswer);
  await checkSubpart.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshots, "shared-prompt-03.png") });
  await checkSubpart.click();
  await feedback.getByRole("heading", { name: "Darbas atliktas!" }).waitFor();
  assert.deepEqual(textCalls[5], [{
    id: "12-c", question: divisibilityCorrection, answer: divisibilityAnswer, originalQuestion: divisibilityQuestion,
  }]);
  await page.screenshot({ path: path.join(screenshots, "shared-prompt-04.png") });
  assert.equal(db.prepare("SELECT done_source FROM homework_items WHERE id = 'divisibility'").get()?.done_source, "ai");
  console.log("PASS saved worksheet subpart uses its full shared prompt for typed grading and correction comparison");

  const coloringNote = seedColoringChecklist();
  await page.goto(base + "/kid");
  const coloring = page.locator("article").filter({ hasText: coloringNote });
  const sentence = (number: number) => coloring.locator(`[data-exercise="p-82-3-${number}"]`);
  const selection = (number: number) => sentence(number).getByRole("checkbox");
  const checkSelected = coloring.getByRole("button", { name: "Patikrinti šią dalį" });
  await sentence(1).getByRole("button", { name: "Katė, spalva neaiški" }).click();
  await sentence(1).getByRole("button", { name: "geltona" }).click();
  assert.equal(await selection(1).isChecked(), true);
  assert.equal(await checkSelected.isDisabled(), true);
  await selection(1).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshots, "coloring-batch-01-edit-selected.png") });

  for (let number = 2; number <= MAX_TEXT_CHECKS; number += 1) {
    await selection(number).check();
  }
  assert.equal(await selection(MAX_TEXT_CHECKS + 1).isDisabled(), true);
  assert.equal(await selection(1).isEnabled(), true);
  await selection(1).uncheck();
  assert.equal(await selection(MAX_TEXT_CHECKS + 1).isEnabled(), true);
  for (let number = 3; number <= MAX_TEXT_CHECKS; number += 1) {
    await selection(number).uncheck();
  }

  await sentence(1).getByRole("button", { name: "Katė, geltona" }).waitFor();
  assert.equal(await checkSelected.isEnabled(), true);
  await selection(1).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshots, "coloring-batch-02-edit-excluded.png") });
  await checkSelected.click();
  await feedback.getByRole("heading", { name: "Teisingai!" }).waitFor();
  assert.deepEqual(textCalls.at(-1)?.map(input => input.id), ["p-82-3-2"]);
  await feedback.getByRole("button", { name: "Tęsti" }).click();
  await sentence(1).getByRole("button", { name: "Katė, geltona" }).waitFor();
  await sentence(2).getByText("Atlikta", { exact: true }).waitFor();
  await selection(1).check();
  assert.equal(await checkSelected.isDisabled(), true);
  await sentence(1).getByRole("button", { name: "ilgai, spalva neaiški" }).click();
  await sentence(1).getByRole("button", { name: "Be spalvos" }).click();
  await selection(1).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshots, "coloring-batch-03-resumed-edit.png") });
  await checkSelected.click();
  await feedback.getByRole("heading", { name: "Teisingai!" }).waitFor();
  assert.deepEqual(textCalls.at(-1)?.map(({ id, answer }) => [id, answer]), [
    ["p-82-3-1", "Katė = geltona | ilgai = nepažymėta | miega = oranžinė"],
  ]);
  await page.screenshot({ path: path.join(screenshots, "coloring-batch-04-sentence-checked.png") });
  console.log("PASS coloring batches can exclude unfinished sentences, free a selection slot, and retain draft marks");
} finally {
  if (browser) await browser.close();
  if (app) {
    const exit = once(app, "exit");
    app.kill();
    await exit;
  }
  provider.closeAllConnections();
  provider.close();
  db.close();
  rmSync(directory, { recursive: true, force: true });
  console.log("Screenshots:", screenshots);
}
