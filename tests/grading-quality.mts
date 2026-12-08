import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SignJWT } from "jose";
import { englishWorksheet } from "./english-exercises.mjs";
import { SCHEMA_SQL } from "../src/lib/schema";

const live = process.env.HOMEWORK_LIVE_GRADING === "1";
const modulePath = process.env.HOMEWORK_PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(modulePath);
const directory = mkdtempSync(path.join(tmpdir(), "homework-quality-db-"));
const screenshots = mkdtempSync(path.join(tmpdir(), "homework-quality-results-"));
const db = new DatabaseSync(path.join(directory, "app.db"));
const secret = randomUUID();
const fixtures = [
  { id: "numbers", subject: "Matematika", description: "Atlik 343 a ir b dalis.", question: "Parašykite tris didžiausius dviženklius skaičius, kurie yra skaičiaus 7 kartotiniai.", answer: "98, 91, 84", fixed: "" },
  { id: "journey", subject: "Anglų kalba", description: "Atlik antro pratimo klausimus.", question: "2 (1–4). Complete the questions.", answer: "Do / Does / Does", fixed: "" },
  { id: "correct", subject: "Matematika", description: "Apskaičiuok 12 + 7.", question: "1. Apskaičiuok 12 + 7.", answer: "19", fixed: "" },
  { id: "grammar", subject: "Anglų kalba", description: "Atlik 2 pratimo 5 klausimą.", question: "2 (5). ___ Dan and Lisa watch TV?", answer: "Does", fixed: "Do" },
  { id: "missing", subject: "Matematika", description: "Atlik U307 uždavinį.", question: "U307. Apskaičiuok 8 × 4.", answer: "", fixed: "32" },
  { id: "false-allegation", subject: "Matematika", description: "Išspręsk K39.", question: "K39. Apskaičiuok (12 + 15) × 2.", answer: "54", fixed: "" },
  { id: "unclear", subject: "Matematika", description: "Išspręsk U266.", question: "U266. Ar 135 dalijasi iš 5?", answer: "taip", fixed: "taip" },
  { id: "unavailable", subject: "Anglų kalba", description: "Atlik 3 pratimo 1 klausimą.", question: "3 (1). ___ Dan and Lisa watch TV?", answer: "Does", fixed: "Do" },
];
const images = new Map<string, { id: string; corrected: boolean }>();
const calls = new Map<string, number>();
let app: ReturnType<typeof spawn> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let holdVerifier: (() => Promise<void>) | undefined;
let releaseClarification: (() => void) | undefined;
let provider: ReturnType<typeof createServer> | undefined;

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  return address.port;
}

function evaluation(id: string, corrected: boolean, verifier: boolean) {
  const fixture = fixtures.find(item => item.id === id)!;
  const missing = id === "missing" && !corrected;
  const wrong = (id === "grammar" || id === "unclear" || id === "unavailable") && !corrected;
  const part = id === "grammar" ? (verifier ? "2 užduoties 5 dalis" : "Grammar 2 (5)")
    : id === "unavailable" ? "3 (1)" : id === "false-allegation" ? "K39" : "U266";
  const summary = missing ? "Įkelk savo sprendimo nuotrauką." : wrong
    ? "Patikrink pagalbinį veiksmažodį prie dviejų asmenų." : "Atlikta teisingai.";
  return {
    done: !missing, canVerifyCorrectness: !missing, correct: missing ? null : !wrong, summary,
    goodParts: [], needsWork: wrong ? [part + " — " + summary] : [],
    debug: { taskTextVisibility: "clear", handwritingLegibility: "clear", notes: [],
      assignedParts: missing ? [] : [part], checks: missing ? [] : [{ part, verdict: wrong ? "incorrect" : "correct",
        questionRead: fixture.question, answerRead: corrected ? fixture.fixed : fixture.answer, reason: summary }] },
  };
}

function numbersEvaluation(verifier: boolean, focus: { part: string; verifiedQuestion: string; answer: string } | null) {
  const fixture = fixtures.find(item => item.id === "numbers")!;
  const part = verifier ? "U343 a)" : "343 a)";
  const question = fixture.question;
  const secondQuestion = "Parašykite mažiausią triženklį skaičiaus 3 kartotinį.";
  const base = evaluation("numbers", false, verifier);
  const a = { part, questionRead: verifier && !focus ? question.slice(15) : question,
    answerRead: verifier ? fixture.answer : "89, 97, 84", verdict: verifier ? "correct" : "incorrect", reason: "" };
  const b = { part: "343 b)", questionRead: verifier && !focus ? "b) " + secondQuestion : secondQuestion,
    answerRead: "102", verdict: "correct", reason: "" };

  if (!focus) {
    return { ...base, correct: false, debug: { ...base.debug, assignedParts: [part, b.part], checks: [a, b] } };
  }

  const check = focus.part.includes("b") ? b : a;
  if (focus.answer) {
    assert.equal(focus.verifiedQuestion, question);
    const numbers = focus.answer.split(/[;,\s]+/u);
    check.answerRead = numbers.join(verifier ? "; " : ", ");
    check.verdict = numbers.join(" ") === "98 91 84" ? "correct" : "incorrect";
  }
  return { ...base, correct: check.verdict === "correct", needsWork: [part + " — Patikrink, ar kiekvienas skaičius dalijasi iš 7."],
    debug: { ...base.debug, assignedParts: [check.part], checks: [check] } };
}

async function launchApp(env: NodeJS.ProcessEnv) {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise<void>(resolve => probe.close(() => resolve()));
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, ...env, DB_PATH: path.join(directory, "app.db"),
      UPLOAD_DIR: path.join(directory, "uploads"), SESSION_SECRET: secret,
      SCRAPE_CRON: "0 0 1 1 *", NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const child = app;
  await new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Server startup timed out: " + output)), 30_000);
    child.stdout!.on("data", chunk => {
      output += chunk.toString();
      if (output.includes("Ready in")) { clearTimeout(timer); resolve(); }
    });
    child.stderr!.on("data", chunk => { output += chunk.toString(); });
    child.once("exit", () => { clearTimeout(timer); reject(new Error("Server exited: " + output)); });
    child.once("error", reject);
  });
  return "http://127.0.0.1:" + port;
}

async function retryDuringChange(base: string, token: string, scenario: "timeout" | "replace") {
  const request = (url: string, form: FormData) => fetch(base + url, {
    method: "POST", headers: { cookie: "auth-token=" + token }, body: form,
  });
  const homeworkId = "race-" + scenario;
  db.prepare("INSERT INTO homework_items (id,source_id,subject,description,due_date) VALUES (?,?,?,?,?)")
    .run(homeworkId, homeworkId, "Anglų kalba", "Atlik antro pratimo klausimus.", "2030-01-01");
  db.prepare(`INSERT INTO submissions (id,homework_id,user_id,image_path,image_paths,ai_done,ai_correct,ai_debug)
    SELECT ?,?,'kid',image_path,image_paths,ai_done,ai_correct,ai_debug FROM submissions WHERE homework_id='journey'`)
    .run(homeworkId, homeworkId);
  let release: () => void = () => {};
  const reached = new Promise<void>(ready => {
    holdVerifier = () => new Promise(resolve => { release = resolve; ready(); });
  });
  const form = new FormData();
  for (const [k,v] of Object.entries({ key: "2-2", attempt: "1", revision: "1", answer: "Do" })) form.set(k,v);
  const retry = request("/api/homework/" + homeworkId + "/exercise-retry", form);
  try {
    await Promise.race([reached, retry.then(() => { throw new Error("Retry finished before verifier received evidence"); })]);
    holdVerifier = undefined;
    if (scenario === "replace") {
      const replacement = new FormData();
      replacement.set("homeworkId", homeworkId);
      const original = [...images.entries()].find(([, image]) => image.id === "journey")!;
      replacement.set("file", new File([Buffer.from(original[0], "base64")], "naujas.png", { type: "image/png" }));
      assert.equal((await request("/api/upload", replacement)).status, 200);
      release();
      assert.equal((await retry).status, 409);
    } else {
      // Hold the real HTTP verifier past the full retry budget.
      assert.equal((await retry).status, 200);
    }
    const today = await (await fetch(base + "/api/homework/today", { headers: { cookie: "auth-token=" + token } })).json();
    const item = today.items.find((row: { id: string }) => row.id === homeworkId);
    const submission = item.submissions[0];
    assert.equal(submission.revision, scenario === "replace" ? 2 : 1);
    assert.equal(submission.exercises[0].status, "correct");
    assert.equal(submission.exercises[1].retry, scenario === "replace" ? null : "inconclusive");
    assert.equal(submission.aiDebug, null);
    assert.deepEqual(submission.retryEvidence, []);
    console.log("PASS in-flight focused retry:", scenario);
  } finally {
    holdVerifier = undefined;
    release();
  }
}

async function main() {
  if (live && !process.env.GEMINI_API_KEY) throw new Error("Set GEMINI_API_KEY for live grading.");
  db.exec(SCHEMA_SQL);
  db.exec("INSERT INTO users (id, google_sub, email, name, role) VALUES ('kid','kid','kid@example.test','Mokinys','kid')");
  db.exec("INSERT INTO users (id, google_sub, email, name, role) VALUES ('parent','parent','parent@example.test','Tėvai','parent')");
  const env: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  if (!live) {
    provider = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const imageParts = body.contents[0].parts.filter((p: { inlineData?: unknown }) => p.inlineData);
        const prompt = body.contents[0].parts.at(-1).text.split("\n").at(-1);
        const focus = prompt.startsWith("{") ? JSON.parse(prompt) : null;
        const fixture = images.get(imageParts[focus ? 0 : imageParts.length - 1].inlineData.data);
        assert.ok(fixture, "Unexpected image sent to grader");
        if (focus?.hasPhoto) {
          assert.equal(imageParts.length, 2);
          assert.notEqual(imageParts[0].inlineData.data, imageParts[1].inlineData.data);
        }
        if (fixture.id === "missing" && fixture.corrected) assert.equal(imageParts.length, 2, "Retry should retain the question photo");
        const verifier = Boolean(req.url?.includes("quality-verifier"));
        const count = calls.get(fixture.id) ?? 0;
        calls.set(fixture.id, count + 1);
        if (fixture.id === "unavailable" && verifier && count === 1) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "offline" } }));
          return;
        }
        let result = fixture.id === "journey" ? englishWorksheet(verifier) : evaluation(fixture.id, fixture.corrected, verifier);
        if (fixture.id === "numbers") {
          result = numbersEvaluation(verifier, focus);
        } else if (focus) {
          if (verifier && holdVerifier) await holdVerifier();
          const check = result.debug.checks.find(item => item.part === focus.part) ?? result.debug.checks[0];
          const answer = focus.answer || (focus.hasPhoto ? "Do" : check.answerRead);
          if (fixture.id === "unclear" && focus.answer) {
            assert.equal(focus.priorPhotoCount, 1);
            assert.equal(imageParts.length, 2);
            assert.notEqual(imageParts[0].inlineData.data, imageParts[1].inlineData.data);
          }
          const correct = focus.action !== "recheck" && !(fixture.id === "unclear" && focus.hasPhoto);
          result = { ...result, done: true, correct,
            debug: { ...result.debug, assignedParts: [focus.part], checks: [{ ...check, part: focus.part, answerRead: answer, verdict: correct ? "correct" : "incorrect" }] } };
          if (fixture.id === "journey" && focus.part === "2 (4)" && verifier) result.debug.checks[0].verdict = "unverifiable";
          if (fixture.id === "journey" && focus.action === "clarify" && verifier) {
            result.debug.checks[0].verdict = "unverifiable";
            await new Promise<void>(resolve => { releaseClarification = resolve; });
          }
        }
        if (!focus && fixture.id === "grammar" && !fixture.corrected && !verifier) {
          result.debug.checks[0].answerRead = "Atsakymas: Does";
        }
        if (fixture.id === "false-allegation" && count === 0) {
          result.correct = false;
          result.needsWork = ["K39 — pasitikrink skaičius"];
          result.debug.checks[0].verdict = "incorrect";
          result.debug.checks[0].questionRead = "K39. Apskaičiuok (12 + 5) × 4.";
        }
        if (!focus && fixture.id === "unclear" && verifier && !fixture.corrected) {
          result.debug.checks[0].questionRead = "neįskaitoma";
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] }));
      } catch (error) {
        console.error("Replay error", error);
        res.writeHead(500).end();
      }
    });
    const port = await listen(provider);
    Object.assign(env, { GEMINI_API_KEY: "local-test-key", GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:" + port,
      GEMINI_VISION_MODEL: "quality-primary", GEMINI_VERIFIER_MODEL: "quality-verifier" });
  }
  const base = await launchApp(env);
  browser = await chromium.launch({ headless: true, executablePath: process.env.HOMEWORK_CHROME_PATH });
  const context = await browser.newContext({ viewport: { width: 393, height: 873 }, deviceScaleFactor: 2.75,
    isMobile: true, hasTouch: true, locale: "lt-LT", reducedMotion: "reduce" });
  const token = await new SignJWT({ role: "kid", name: "Mokinys", email: "kid@example.test" })
    .setSubject("kid").setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h")
    .sign(new TextEncoder().encode(secret));
  await context.addCookies([{ name: "auth-token", value: token, url: base }]);
  let failed = 0;

  for (const fixture of fixtures.filter((item) => !live || !["numbers", "journey", "unclear", "unavailable"].includes(item.id))) {
    db.prepare("INSERT INTO homework_items (id, source_id, subject, description, due_date) VALUES (?,?,?,?,?)")
      .run(fixture.id, fixture.id, fixture.subject, fixture.description, "2020-01-01");
    if (fixture.id === "journey") db.prepare("INSERT INTO homework_items (id, source_id, subject, description, due_date) VALUES (?,?,?,?,?)")
      .run("other", "other", "Matematika", "Išspręsk trečią uždavinį.", "2030-01-01");
    const page = await context.newPage();
    try {
      await page.goto(base + "/kid");
      const card = page.locator("article").filter({ hasText: fixture.description });
      await card.waitFor();
      const submit = async (corrected: boolean) => {
        const sheet = await context.newPage();
        await sheet.setViewportSize({ width: 900, height: 1200 });
        await sheet.setContent('<main style="box-sizing:border-box;width:800px;height:1100px;font:36px Arial;padding:40px;background:white;display:flex;flex-direction:column;justify-content:center"><h3></h3><p></p><b></b></main>');
        await sheet.evaluate(({ question, answer }: { question: string; answer: string }) => {
          document.querySelector("h3")!.textContent = "Namų darbai";
          document.querySelector("p")!.textContent = question;
          document.querySelector("b")!.textContent = answer ? "Atsakymas: " + answer : "";
        }, { question: fixture.question, answer: corrected ? fixture.fixed : fixture.answer });
        const image = await sheet.locator("main").screenshot();
        await sheet.close();
        images.set(image.toString("base64"), { id: fixture.id, corrected });
        await card.getByRole("button", { name: /Atlikau — pateikti|Pateikti iš naujo/ }).click();
        if (corrected && ["grammar", "unclear", "unavailable"].includes(fixture.id)) {
          await card.getByRole("button", { name: "Pašalinti išsaugotą 1 nuotrauką" }).click();
        }
        await card.locator('input[type="file"][multiple]').setInputFiles({ name: "darbas.png", mimeType: "image/png", buffer: image });
        await card.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(screenshots, fixture.id + (corrected ? "-selected-retry" : "-selected") + ".png"), fullPage: true, animations: "disabled" });
        const response = page.waitForResponse((r: { url(): string; request(): { method(): string } }) =>
          new URL(r.url()).pathname === "/api/upload" && r.request().method() === "POST", { timeout: 150_000 });
        await card.getByRole("button", { name: "Pateikti vertinimui" }).click();
        const result = await response;
        assert.equal(result.status(), 200);
        const body = await result.json();
        assert.ok(body.ai && !body.aiError, "Grader unavailable; inspect server logs");
        await page.reload();
        await page.getByRole("heading", { name: "Mano namų darbai" }).waitFor();
        await page.screenshot({ path: path.join(screenshots, fixture.id + (corrected ? "-retry" : "-feedback") + ".png"), fullPage: true, animations: "disabled" });
        return body;
      };
      const result = await submit(false);
      const retryButton = card.getByRole("button", { name: "Patikrinti šią dalį" });
      const snapshot = async (name: string) => {
        await card.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(screenshots, name + ".png"), animations: "disabled" });
      };
      if (fixture.id === "numbers") {
        assert.equal(result.completed, false);
        await snapshot("numbers-01-recheck");
        await retryButton.click();
        const entry = card.getByLabel(/Įrašyk tris galutinius skaičius/);
        await entry.waitFor();
        await page.reload();
        assert.equal(await entry.inputValue(), "");
        await snapshot("numbers-02-enter");
        await entry.fill("98 97 84");
        await retryButton.click();
        const revised = card.getByLabel("Pataisytas atsakymas");
        await revised.waitFor();
        await snapshot("numbers-03-hint");
        await revised.fill("98; 91; 84");
        await snapshot("numbers-04-corrected");
        await retryButton.click();
        await card.getByText("343 b)", { exact: true }).waitFor();
        assert.match(await card.innerText(), /Teisingai atlikai · 343 a\)/);
        await snapshot("numbers-05-next");
        await retryButton.click();
        await page.getByText("Visos užduoties dalys patikrintos. Darbas išsaugotas istorijoje.").scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(screenshots, "numbers-06-complete.png") });
        assert.equal(db.prepare("SELECT done_source FROM homework_items WHERE id='numbers'").get()?.done_source, "ai");
        console.log("PASS numeric clarification, hint, saved progress and completion");
        continue;
      }
      if (fixture.id === "journey") {
        assert.equal(result.completed, false);
        await card.getByRole("heading", { name: "Dalis darbo patikrinta" }).waitFor();
        assert.match(await card.innerText(), /Teisingai atlikai · 2 \(1\)/);
        assert.doesNotMatch(await card.innerText(), /iš arčiau|nufotografuok/i);
        await snapshot("01-first-result");
        await card.getByLabel("Pataisytas atsakymas").fill("Do");
        await snapshot("02-revised-answer");
        await retryButton.click();
        await card.getByLabel("Ką parašei?").fill("Does");
        assert.match(await card.innerText(), /2 \(1\), 2 \(2\)/);
        await snapshot("03-clarification");
        await retryButton.click();
        await page.waitForFunction(() => document.querySelector("button[type=submit]")?.textContent?.includes("Tikrinama"));
        for (let i = 0; !releaseClarification && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 25));
        assert.ok(releaseClarification);
        const before = calls.get("journey");
        const duplicate = new FormData();
        for (const [k,v] of Object.entries({ key: "2-3", attempt: "1", revision: "1", answer: "Does" })) duplicate.set(k,v);
        const echoed = await fetch(base + "/api/homework/journey/exercise-retry", {
          method: "POST", headers: { cookie: "auth-token=" + token }, body: duplicate });
        assert.equal(echoed.status, 200);
        assert.equal(calls.get("journey"), before);
        await page.reload();
        await card.getByText("Tikrinama ši dalis…").waitFor();
        await snapshot("04-reopened-retry");
        releaseClarification();
        await card.getByText("Liko nepatikrinta · 2 (3)").waitFor();
        await card.getByText("2 (4)", { exact: true }).waitFor();
        await retryButton.waitFor();
        await snapshot("05-can-continue");
        await card.getByRole("button", { name: "Paprašyti tėvų peržiūrėti" }).click();
        await page.reload();
        await card.getByText("Pagalbos prašymas matomas tėvams.").waitFor();
        await snapshot("05-help-requested");
        await retryButton.click();
        await card.getByText("Liko nepatikrinta · 2 (3), 2 (4)").waitFor();
        await card.getByRole("button", { name: "Atnaujinti pagalbos prašymą" }).click();
        await page.reload();
        await card.getByText("Pagalbos prašymas matomas tėvams.").waitFor();
        assert.equal(db.prepare("SELECT part FROM homework_help_requests WHERE homework_id='journey'").get()?.part, "2 (3), 2 (4)");
        await snapshot("05-help-updated");
        await card.getByRole("button", { name: "Grįžti prie kitų darbų" }).click();
        await page.getByRole("button", { name: "Peržiūrėti patikrintas dalis" }).waitFor();
        assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.homework), "other");
        await page.screenshot({ path: path.join(screenshots, "06-other-homework.png"), animations: "disabled" });
        await page.reload();
        await card.getByText("Liko nepatikrinta · 2 (3), 2 (4)").waitFor();
        assert.equal(db.prepare("SELECT done_at FROM homework_items WHERE id='journey'").get()?.done_at, null);
        console.log("PASS saved English worksheet, corrected answer, clarification, duplicate and move on");
        continue;
      }
      if (fixture.id === "correct" || fixture.id === "false-allegation") {
        assert.equal(result.completed, true);
      } else if (fixture.id === "missing") {
        const feedback = (await card.innerText()).split("AI vertinimas")[1];
        assert.match(feedback, /sprendimo nuotrauką/iu);
        assert.equal((await submit(true)).completed, true);
      } else if (live) {
        const details = card.locator("summary").filter({ hasText: "Pateikimas ir kiti veiksmai" });
        if (await details.count()) await details.click();
        assert.equal((await submit(true)).completed, true);
      } else {
        assert.equal(result.completed, false);
        if (fixture.id === "unavailable") {
          await retryButton.click();
          await card.getByLabel("Pataisytas atsakymas").waitFor();
          // The original verifier was unavailable, so the complete inventory is unknown.
        }
        const label = fixture.id === "unclear" ? "Ką parašei?" : "Pataisytas atsakymas";
        if (fixture.id === "grammar") {
          const image = await context.newPage();
          await image.setContent('<main style="width:350px;padding:24px;font:24px serif">2 (5). Do Dan and Lisa watch TV?</main>');
          const buffer = await image.locator("main").screenshot();
          await image.close();
          await card.locator("form input[type=file]").setInputFiles({ name: "pataisymas.png", mimeType: "image/png", buffer });
          await snapshot("07-photo-correction");
        } else if (fixture.id === "unclear") {
          await card.locator("form input[type=file]").setInputFiles({
            name: "closeup.png", mimeType: "image/png", buffer: Buffer.from("closeup question"),
          });
          await retryButton.click();
          await card.getByLabel("Pataisytas atsakymas").fill(fixture.fixed);
        } else {
          await card.getByLabel(label).fill(fixture.fixed);
        }
        await retryButton.click();
        if (fixture.id === "unavailable") {
          await card.getByText("Patikrintos dalys išsaugotos. Gali tęsti.").waitFor();
          await card.locator("summary").filter({ hasText: "Pateikimas ir kiti veiksmai" }).click();
          assert.equal((await submit(true)).completed, true);
        } else {
          await card.waitFor({ state: "detached" });
          if (fixture.id === "grammar") {
            await page.getByText("Visos užduoties dalys patikrintos. Darbas išsaugotas istorijoje.").scrollIntoViewIfNeeded();
            await page.screenshot({ path: path.join(screenshots, "08-complete.png"), animations: "disabled" });
            const photoRow = db.prepare("SELECT photo FROM exercise_retries WHERE status='correct' AND photo IS NOT NULL").get();
            assert.ok(photoRow?.photo && readFileSync(path.join(directory, "uploads", path.basename(String(photoRow.photo)))).length);
          }
        }
      }
      assert.equal(db.prepare("SELECT done_source FROM homework_items WHERE id=?").get(fixture.id)?.done_source, "ai");
      console.log("PASS", fixture.id);
    } catch (error) {
      failed++;
      const submission = db.prepare("SELECT ai_summary, ai_debug, ai_error FROM submissions WHERE homework_id = ?").get(fixture.id);
      writeFileSync(path.join(screenshots, fixture.id + "-evidence.json"), JSON.stringify(submission, null, 2));
      await page.screenshot({ path: path.join(screenshots, fixture.id + "-failure.png"), fullPage: true }).catch(() => {});
      console.error("FAIL", fixture.id, error instanceof Error ? error.message : error);
    } finally {
      releaseClarification?.();
      await page.close();
    }
  }
  if (!live) {
    if (!failed) {
      await retryDuringChange(base, token, "replace");
      await retryDuringChange(base, token, "timeout");
    }
    const parentToken = await new SignJWT({ role: "parent", name: "Tėvai", email: "parent@example.test" })
      .setSubject("parent").setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(secret));
    await context.addCookies([{ name: "auth-token", value: parentToken, url: base }]);
    const quality = await context.newPage();
    await quality.goto(base + "/dashboard");
    const help = quality.locator("article").filter({ hasText: "Atlik antro pratimo klausimus." })
      .filter({ hasText: "AI nepavyko patikrinti." });
    await help.getByText("Užduotis: 2 (3), 2 (4)").scrollIntoViewIfNeeded();
    await quality.screenshot({ path: path.join(screenshots, "10-parent-help.png") });
    await quality.goto(base + "/quality");
    await quality.getByText("Atskirų dalių pakartotiniai patikrinimai").scrollIntoViewIfNeeded();
    await quality.screenshot({ path: path.join(screenshots, "09-parent-diagnostics.png"), animations: "disabled" });
    const report = await (await quality.request.get(base + "/api/homework/quality")).json();
    assert.ok(report.focusedRetries.resolved >= 3);
    assert.ok(report.focusedRetries.attempts > report.focusedRetries.resolved);
    assert.ok(report.worksheetResubmissions.count >= 1);
    await quality.close();
  }
  console.log("Mode:", live ? "live Gemini" : "replayed Gemini");
  console.log("Screenshots:", screenshots);
  if (failed) process.exitCode = 1;
}

try {
  await main();
} finally {
  if (browser) {
    await Promise.race([
      browser.close(),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
    ]);
  }
  if (app && app.exitCode === null && app.signalCode === null) {
    const stopped = once(app, "exit");
    app.kill();
    const forceStop = setTimeout(() => app?.kill("SIGKILL"), 5_000);
    await stopped;
    clearTimeout(forceStop);
  }
  if (provider) await new Promise<void>(resolve => provider!.close(() => resolve()));
  db.close();
  rmSync(directory, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
