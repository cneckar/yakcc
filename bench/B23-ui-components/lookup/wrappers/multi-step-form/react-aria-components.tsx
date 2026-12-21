//# source: react-aria-components@1.23.0
//# NOTE: Wizard gives the step list (aria-current="step") and Back/Next; it has no required-field gating, so Next is not gated here.
//# result: 0/1 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: validates, moves between steps keeping values, and submits all values
import { Button, Form, Heading, Input, Label, TextField, Wizard, WizardPanel, WizardPanels, WizardStep, WizardStepList } from "react-aria-components";
type Props = { steps: { title: string; fields: { name: string; label: string; required?: boolean }[] }[]; onSubmit: (values: Record<string, string>) => void };
export function MultiStepForm({ steps, onSubmit }: Props) {
  return (
    <Form onSubmit={(e) => { e.preventDefault(); onSubmit(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>); }}>
      <Wizard>
        <WizardStepList>{steps.map((s, i) => <WizardStep key={i} id={i}>{s.title}</WizardStep>)}</WizardStepList>
        <WizardPanels>{steps.map((s, i) => <WizardPanel key={i} id={i} shouldForceMount><Heading>{s.title}</Heading>
          {s.fields.map((f) => <TextField key={f.name} name={f.name} isRequired={f.required}><Label>{f.label}</Label><Input /></TextField>)}</WizardPanel>)}</WizardPanels>
        <Button slot="previous">Back</Button><Button slot="next">Next</Button><Button type="submit">Submit</Button>
      </Wizard>
    </Form>
  );
}
