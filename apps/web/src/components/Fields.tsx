import type { ChangeEvent, ComponentPropsWithoutRef, ReactNode } from "react";

type LabelProps = { label: string; labelClassName?: string };
type ValueChange = { onValueChange?: (value: string) => void };

function FieldLabel({ label, labelClassName, children }: LabelProps & { children: ReactNode }) {
  return (
    <label className={labelClassName}>
      {label}
      {children}
    </label>
  );
}

function changeHandler<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
  onChange?: (event: ChangeEvent<T>) => void,
  onValueChange?: (value: string) => void,
) {
  return onValueChange ? (event: ChangeEvent<T>) => onValueChange(event.target.value) : onChange;
}

export function TextField({
  label,
  labelClassName,
  className = "input",
  onChange,
  onValueChange,
  ...props
}: LabelProps & ValueChange & ComponentPropsWithoutRef<"input">) {
  return (
    <FieldLabel label={label} labelClassName={labelClassName}>
      <input {...props} className={className} onChange={changeHandler(onChange, onValueChange)} />
    </FieldLabel>
  );
}

export function SelectField({
  label,
  labelClassName,
  className = "select",
  onChange,
  onValueChange,
  children,
  ...props
}: LabelProps & ValueChange & ComponentPropsWithoutRef<"select">) {
  return (
    <FieldLabel label={label} labelClassName={labelClassName}>
      <select {...props} className={className} onChange={changeHandler(onChange, onValueChange)}>
        {children}
      </select>
    </FieldLabel>
  );
}

export function TextAreaField({
  label,
  labelClassName,
  className = "input",
  onChange,
  onValueChange,
  ...props
}: LabelProps & ValueChange & ComponentPropsWithoutRef<"textarea">) {
  return (
    <FieldLabel label={label} labelClassName={labelClassName}>
      <textarea {...props} className={className} onChange={changeHandler(onChange, onValueChange)} />
    </FieldLabel>
  );
}
