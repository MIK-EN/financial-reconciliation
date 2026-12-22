import type { Ref } from "react";

export const CODE_LENGTH = 6;

/** One real input over six drawn cells: paste, autofill and the keyboard just work. */
export function CodeInput({
  value,
  invalid,
  disabled,
  inputRef,
  onChange,
}: {
  value: string;
  invalid: boolean;
  disabled: boolean;
  inputRef: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
}) {
  return (
    <label className="field">
      <span className="title-4">Код из письма</span>
      <span className="code-box">
        <span className="code-cells" aria-hidden="true">
          {Array.from({ length: CODE_LENGTH }, (_, index) => (
            <span
              key={index}
              // A full code keeps the last cell marked, so the focus stays visible.
              className={
                index === Math.min(value.length, CODE_LENGTH - 1) ? "code-cell next" : "code-cell"
              }
            >
              {value[index] ?? ""}
            </span>
          ))}
        </span>
        <input
          ref={inputRef}
          className="code-input"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          value={value}
          disabled={disabled}
          aria-invalid={invalid}
          onChange={(event) =>
            onChange(event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH))
          }
        />
      </span>
    </label>
  );
}
