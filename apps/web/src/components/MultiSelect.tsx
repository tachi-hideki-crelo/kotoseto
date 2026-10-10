export default function MultiSelect<T extends string>({
  label,
  values,
  options,
  onChange,
  disabled,
}: {
  label: string;
  values: T[];
  options: { value: T; label: string }[];
  onChange: (values: T[]) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="multi-select field" disabled={disabled}>
      <legend>{label}</legend>
      <div className="multi-select-options">
        <button
          type="button"
          aria-pressed={values.length === 0}
          onClick={() => onChange([])}
          className={values.length === 0 ? "selected" : ""}
        >
          すべて
        </button>
        {options.map((option) => (
          <label
            key={option.value}
            className={values.includes(option.value) ? "selected" : ""}
          >
            <input
              type="checkbox"
              checked={values.includes(option.value)}
              onChange={() =>
                onChange(
                  values.includes(option.value)
                    ? values.filter((value) => value !== option.value)
                    : [...values, option.value],
                )
              }
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
