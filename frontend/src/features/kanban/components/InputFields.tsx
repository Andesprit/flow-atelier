import type { Conduit } from "@/types/conduit";
import { inputDefault, inputHint } from "@/types/conduit";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/** What a workflow asks for before it starts. */
export function InputFields({ inputs, values, onChange }: {
  inputs: Conduit["inputs"];
  values: Record<string, string>;
  onChange: (name: string, value: string) => void;
}) {
  return Object.entries(inputs).map(([name, hint]) => (
    <Field key={name} label={name} hint={inputHint(hint)}>
      <Input value={values[name] ?? ""} placeholder={inputDefault(hint)} onChange={(e) => onChange(name, e.target.value)} />
    </Field>
  ));
}
