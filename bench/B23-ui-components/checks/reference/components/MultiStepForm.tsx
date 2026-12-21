import { useId, useState } from "react";

type Field = { name: string; label: string; required?: boolean };
export interface MultiStepFormProps {
  steps: { title: string; fields: Field[] }[];
  onSubmit: (values: Record<string, string>) => void;
}

export function MultiStepForm({ steps, onSubmit }: MultiStepFormProps) {
  const id = useId();
  const [index, setIndex] = useState(0);
  const [values, setValues] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<string[]>([]);
  const step = steps[index];
  const last = index === steps.length - 1;

  const advance = () => {
    const missing = step.fields.filter((f) => f.required && !(values[f.name] ?? "").trim()).map((f) => f.name);
    setInvalid(missing);
    if (missing.length) return;
    if (last) {
      const all: Record<string, string> = {};
      for (const s of steps) for (const f of s.fields) all[f.name] = values[f.name] ?? "";
      onSubmit(all);
    } else {
      setIndex(index + 1);
    }
  };

  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); advance(); }}>
      <ol>
        {steps.map((s, i) => (
          <li key={s.title} aria-current={i === index ? "step" : undefined}>{s.title}</li>
        ))}
      </ol>
      <h2>{step.title}</h2>
      {step.fields.map((f) => (
        <div key={f.name}>
          <label htmlFor={`${id}-${f.name}`}>{f.label}</label>
          <input
            id={`${id}-${f.name}`}
            name={f.name}
            value={values[f.name] ?? ""}
            aria-invalid={invalid.includes(f.name) || undefined}
            aria-required={f.required || undefined}
            onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
          />
        </div>
      ))}
      {index > 0 && <button type="button" onClick={() => { setInvalid([]); setIndex(index - 1); }}>Back</button>}
      <button type="submit">{last ? "Submit" : "Next"}</button>
    </form>
  );
}
