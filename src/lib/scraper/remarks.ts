import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import type { Remark, RemarkKind } from "../remarks";
import { sanitizeFreeText } from "../sanitize";

const headings = ["Tipas", "Data", "Pamoka", "Mokytojas", "Turinys"];
const ratings: Record<string, RemarkKind> = {
  "0": "concern",
  "1": "praise",
  "2": "info",
};

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function parseRemarks(html: string): Omit<Remark, "read">[] {
  const $ = cheerio.load(html);
  const table = $("table").filter((_, element) => {
    const cells = $(element).find("tr").first().children("th, td");
    return cells.length === headings.length && headings.every(
      (heading, index) => normalizeText(cells.eq(index).text()) === heading,
    );
  }).first();

  if (!table.length) throw new Error("Remarks table was not found");

  return table.find("tr").slice(1).toArray().flatMap((element) => {
    const cells = $(element).children("td");
    // The table may contain a single-cell empty state.
    if (cells.length === 1 && cells.first().attr("colspan") === "5") return [];
    if (cells.length !== headings.length) throw new Error("Unexpected remarks row layout");

    const icon = cells.eq(0).find("img").attr("src") ?? "";
    const rating = icon.match(/(?:^|\/)rating-(\d+)\.svg(?:[?#]|$)/)?.[1] ?? "";
    const kind = ratings[rating] ?? "unknown";
    const occurredAt = normalizeText(cells.eq(1).text());
    const subject = normalizeText(cells.eq(2).text());
    const teacher = normalizeText(cells.eq(3).text());
    const body = normalizeText(cells.eq(4).text());
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(occurredAt) || !body) {
      throw new Error("A remarks row is missing its date or content");
    }

    // The source rows expose no identifiers.
    const id = createHash("sha256").update(
      JSON.stringify([rating, occurredAt, subject, teacher, body]),
    ).digest("hex");

    return [{
      id, kind, occurredAt,
      subject: sanitizeFreeText(subject, 500),
      teacher: sanitizeFreeText(teacher, 200),
      body: sanitizeFreeText(body, 10_000),
    }];
  });
}
