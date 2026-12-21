// Row 40 (rewroteParent): session formatMonth(yearText, ...) vs the parent's formatMonth(year:number, ...) at 3a7ed399,
// called as the parent's formatYearMonth called it (Number(yearText)). Inputs: the task's test cases plus shipped-style locales.
const yearFormatters = new Map();
function formatYear(yearText, locale) {
	let formatter = yearFormatters.get(locale);
	if (!formatter) { let numberingSystem = "latn";
		try { numberingSystem = new Intl.DateTimeFormat(locale, { year: "numeric" }).resolvedOptions().numberingSystem; } catch {}
		formatter = new Intl.NumberFormat("en-US", { numberingSystem, useGrouping: false }); yearFormatters.set(locale, formatter); }
	return yearText.replace(/\d/g, (d) => formatter.format(Number(d)));
}
const newF = new Map();
function formatMonthNew(yearText, month, locale, style) {
	const key = `${locale}:${style}`; let f = newF.get(key);
	if (!f) { try { f = new Intl.DateTimeFormat(locale, { calendar: "gregory", year: "numeric", month: style, timeZone: "UTC" }); }
		catch { f = new Intl.DateTimeFormat("en-US", { calendar: "gregory", year: "numeric", month: style, timeZone: "UTC" }); } newF.set(key, f); }
	return f.formatToParts(Date.UTC(2000, month - 1, 1)).map((p) => (p.type === "year" ? formatYear(yearText, locale) : p.value)).join("");
}
const oldF = new Map();
function formatMonthParent(year, month, locale, style) {
	const key = `${locale}:${style}`; let f = oldF.get(key);
	if (!f) { try { f = new Intl.DateTimeFormat(locale, { year: "numeric", month: style, timeZone: "UTC" }); }
		catch { f = new Intl.DateTimeFormat("en-US", { year: "numeric", month: style, timeZone: "UTC" }); } oldF.set(key, f); }
	return f.format(Date.UTC(year, month - 1, 1));
}
// wrapper: 1 line
const candidate = (yearText, month, locale, style) => formatMonthParent(Number(yearText), month, locale, style);
const cases = [];
for (const locale of ["en-US", "de-DE", "fr-FR", "ja-JP", "zh-CN", "fa-IR", "th-TH", "ar-SA", "he-IL", "hi-IN", "not-a-locale"])
	for (const [y, m] of [["2024", 3], ["1999", 12], ["0019", 3], ["0999", 3]])
		for (const style of ["short", "long"]) cases.push([y, m, locale, style]);
let agree = 0; const diffs = [];
for (const c of cases) { const a = formatMonthNew(...c), b = candidate(...c); if (a === b) agree++; else diffs.push(`${c.join(" ")}: session "${a}" parent "${b}"`); }
console.log(diffs.slice(0, 8).join("\n"));
console.log(`agree ${agree}/${cases.length}`);
