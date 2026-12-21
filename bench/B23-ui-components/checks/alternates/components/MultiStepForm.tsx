// Alternate: no <form>; plain buttons; values kept per field; all steps' inputs unmounted when not current.
import { useState } from "react";

export function MultiStepForm({ steps, onSubmit }: { steps: { title: string; fields: { name: string; label: string; required?: boolean }[] }[]; onSubmit: (v: Record<string, string>) => void }) {
  const [at, setAt] = useState(0);
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(steps.flatMap((s) => s.fields.map((f) => [f.name, ""]))));
  const [errors, setErrors] = useState<Set<string>>(new Set());
  const check = () => {
    const bad = new Set(steps[at].fields.filter((f) => f.required && vals[f.name].trim() === "").map((f) => f.name));
    setErrors(bad);
    return bad.size === 0;
  };
  const isLast = at === steps.length - 1;
  return (
    <div>
      <nav aria-label="Progress"><ol>{steps.map((s, i) => <li key={i}><span aria-current={i === at ? "step" : undefined}>{i + 1}. {s.title}</span></li>)}</ol></nav>
      <h3>{steps[at].title}</h3>
      {steps[at].fields.map((f) => (
        <p key={f.name}>
          <label>{f.label}{f.required ? " *" : ""}
            <input value={vals[f.name]} aria-invalid={errors.has(f.name)} onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })} />
          </label>
        </p>
      ))}
      {at > 0 && <button onClick={() => setAt(at - 1)}>Back</button>}
      {isLast ? <button onClick={() => check() && onSubmit(vals)}>Submit</button> : <button onClick={() => check() && setAt(at + 1)}>Next</button>}
    </div>
  );
}
