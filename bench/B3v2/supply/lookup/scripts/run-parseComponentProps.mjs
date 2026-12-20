// parseComponentProps (airi #3511) vs valibot looseObject + safeParse (6-line wrapper).
// Inputs: every parseComponentProps call in the PR's test (index.test.ts), plus the two non-record
// values the test feeds to safeParse (['Tokyo'], 'Tokyo') serialized as JSON strings, since the
// call site (pages/index.vue:121) passes a serialized string from the model.
import { looseObject, maxEntries, object, pipe, safeParse, string, transform } from "valibot";
const S = new URL("..", import.meta.url).pathname;
const { parseComponentProps } = await import(S + "ref/parseComponentProps.ts");

const cand = (schema, value) => {
  const props = JSON.parse(value.trim());
  const r = safeParse(looseObject(schema.entries), props);
  if (!r.success) throw new TypeError(r.issues.map((i) => i.message).join(", "));
  return r.output;
};

const city = object({ city: string() });
const inputs = [
  [
    "test: keeps object-level schema actions",
    pipe(object({ city: string(), condition: string() }), maxEntries(1)),
    '{"city":"Tokyo","condition":"Sunny"}',
  ],
  ["test: preserves valid additional props", city, '{"city":"Tokyo","extra":true}'],
  ["test: rejects {city:25}", city, '{"city":25}'],
  ["test: not JSON", city, "not JSON"],
  [
    "test: transformed output",
    object({
      city: pipe(
        string(),
        transform((v) => v.trim()),
      ),
    }),
    '{"city":" Tokyo ","extra":true}',
  ],
  ["test value ['Tokyo'] as JSON", city, '["Tokyo"]'],
  ["test value 'Tokyo' as JSON", city, '"Tokyo"'],
];
const run = (f, s, v) => {
  try {
    return { v: f(s, v) };
  } catch (e) {
    return { threw: e.constructor.name };
  }
};
const canon = (o) =>
  JSON.stringify(o, (k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort())
      : v,
  );
let same = 0;
for (const [label, s, v] of inputs) {
  const r = run(parseComponentProps, s, v),
    c = run(cand, s, v);
  const ok = canon(r) === canon(c);
  if (ok) same++;
  console.log(ok ? "same" : "DIFF", label, canon(r), canon(c));
}
console.log(`parseComponentProps: ${same}/${inputs.length} same`);
