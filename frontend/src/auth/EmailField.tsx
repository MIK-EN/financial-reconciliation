export const looksLikeEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/** The hint stays outside the label, so the field is named "Email" only. */
export function EmailField({
  value,
  error,
  note,
  disabled,
  onChange,
}: {
  value: string;
  error: string | undefined;
  note: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="stack-4">
      <label className="field">
        <span className="title-4">Email</span>
        <input
          className="input"
          name="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          required
          autoFocus
          value={value}
          disabled={disabled}
          aria-invalid={error !== undefined}
          aria-describedby="email-note"
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <span id="email-note" className={error === undefined ? "caption-5 muted" : "caption-4 field-error"}>
        {error ?? note}
      </span>
    </div>
  );
}
