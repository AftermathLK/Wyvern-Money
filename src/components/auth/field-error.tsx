/** What is wrong with one box of a form, said by a screen reader as it appears and again on the box (`invalidField`). */
export function FieldError({ name, errors }: { name: string; errors?: string[] }) {
  if (!errors?.length) return null;
  return (
    <p id={`${name}-error`} role="alert" className="text-xs text-destructive">
      {errors.join(" ")}
    </p>
  );
}

export const invalidField = (name: string, errors?: string[]) => (errors?.length ? { "aria-invalid": true as const, "aria-describedby": `${name}-error` } : {});
