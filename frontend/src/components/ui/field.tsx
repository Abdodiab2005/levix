// file: frontend/src/components/ui/field.tsx
import { ChevronDown } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode, useId } from "react";
import { cn } from "../../utils/cn";

export const inputClass =
  "w-full min-h-12 rounded-xl border border-stroke bg-panel px-3.5 text-sm text-text-main placeholder:text-muted md:min-h-11 disabled:cursor-not-allowed disabled:opacity-50";

/** Alias kept for call sites that still pass a class instead of the Input primitive. */
export const fieldClass = inputClass;

export function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1 block text-sm font-bold text-text-main">
      {children}
    </label>
  );
}

export function Field({
  label,
  description,
  error,
  htmlFor,
  children,
  className,
}: {
  label?: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  const messageId = htmlFor ? `${htmlFor}-message` : undefined;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label && <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>}
      {children}
      {error ? (
        <p id={messageId} className="text-sm text-danger">
          {error}
        </p>
      ) : (
        description && (
          <p id={messageId} className="text-sm text-muted">
            {description}
          </p>
        )
      )}
    </div>
  );
}

export interface InputProps extends ComponentPropsWithoutRef<"input"> {
  /** Force Latin technical tokens to read LTR inside an RTL form. */
  technical?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, technical = false, dir, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      dir={dir ?? (technical ? "ltr" : undefined)}
      className={cn(inputClass, technical && "text-start", className)}
      {...props}
    />
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<"textarea">>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        className={cn(inputClass, "h-auto min-h-24 resize-y py-3 leading-relaxed", className)}
        {...props}
      />
    );
  },
);

export const Select = forwardRef<HTMLSelectElement, ComponentPropsWithoutRef<"select">>(
  function Select({ className, dir, disabled, ...props }, ref) {
    return (
      // Grid overlay matches PasswordInput so logical end spacing holds in RTL and legacy WebViews.
      <span dir={dir} className="grid w-full min-w-0 items-center">
        <select
          ref={ref}
          dir={dir}
          disabled={disabled}
          className={cn(
            inputClass,
            "col-start-1 row-start-1 min-w-0 appearance-none truncate pe-10",
            className,
          )}
          {...props}
        />
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={cn(
            "pointer-events-none col-start-1 row-start-1 me-3.5 shrink-0 justify-self-end text-muted",
            disabled && "opacity-50",
          )}
        />
      </span>
    );
  },
);

export interface CheckboxProps extends Omit<ComponentPropsWithoutRef<"input">, "type"> {
  label?: ReactNode;
  description?: ReactNode;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, description, className, id, ...props },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <label
      htmlFor={inputId}
      className="flex min-h-12 cursor-pointer items-center gap-2.5 md:min-h-10"
    >
      <input
        ref={ref}
        id={inputId}
        type="checkbox"
        className={cn("size-5 shrink-0 accent-brand-blue", className)}
        {...props}
      />
      {(label || description) && (
        <span className="min-w-0">
          {label && <span className="block text-sm text-text-main">{label}</span>}
          {description && <span className="block text-sm text-muted">{description}</span>}
        </span>
      )}
    </label>
  );
});

export interface RadioOption<T extends string = string> {
  value: T;
  label: ReactNode;
  description?: ReactNode;
}

export function RadioGroup<T extends string>({
  label,
  name,
  value,
  onChange,
  options,
  orientation = "vertical",
  className,
  id,
  "aria-describedby": ariaDescribedBy,
}: {
  label?: string;
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly RadioOption<T>[];
  orientation?: "vertical" | "horizontal";
  className?: string;
  id?: string;
  "aria-describedby"?: string;
}) {
  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={label}
      aria-describedby={ariaDescribedBy}
      className={cn(
        "flex gap-1",
        orientation === "horizontal" ? "flex-row flex-wrap" : "flex-col",
        className,
      )}
    >
      {label && <p className="mb-1 w-full text-xs font-bold text-text-main">{label}</p>}
      {options.map((option) => (
        <label
          key={option.value}
          className="flex min-h-12 cursor-pointer items-center gap-2.5 md:min-h-10"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="size-5 shrink-0 accent-brand-blue"
          />
          <span className="min-w-0">
            <span className="block text-sm text-text-main">{option.label}</span>
            {option.description && (
              <span className="block text-sm text-muted">{option.description}</span>
            )}
          </span>
        </label>
      ))}
    </div>
  );
}

export interface ToggleProps
  extends Omit<ComponentPropsWithoutRef<"button">, "onChange" | "children"> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
}

export const Toggle = forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
  { checked, onChange, disabled, id, label, description, className, ...props },
  ref,
) {
  const autoId = useId();
  const toggleId = id || autoId;
  const labelId = `${toggleId}-label`;
  const descriptionId = `${toggleId}-description`;
  const labelled = Boolean(label || description);
  return (
    <div
      className={cn(
        labelled ? "flex items-center justify-between gap-4" : "inline-flex",
        className,
      )}
    >
      {labelled && (
        <div className="min-w-0 flex-1">
          {label && (
            <label
              id={labelId}
              htmlFor={toggleId}
              className="block cursor-pointer text-sm font-semibold text-text-main"
            >
              {label}
            </label>
          )}
          {description && (
            <p id={descriptionId} className="mt-0.5 text-sm text-muted">
              {description}
            </p>
          )}
        </div>
      )}
      <button
        ref={ref}
        type="button"
        {...props}
        role="switch"
        aria-checked={checked}
        aria-labelledby={
          props["aria-labelledby"] ?? (label && !props["aria-label"] ? labelId : undefined)
        }
        aria-describedby={
          [props["aria-describedby"], description ? descriptionId : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
        id={toggleId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex size-12 shrink-0 items-center rounded-full transition-colors md:size-11",
          "disabled:cursor-not-allowed disabled:opacity-50",
          "before:absolute before:inset-x-0.5 before:top-[11px] before:h-[26px] before:rounded-full before:border before:transition-colors md:before:inset-x-0 md:before:top-[9px]",
          checked
            ? "before:border-brand-blue before:bg-brand-blue"
            : "before:border-stroke before:bg-panel-hover",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-3.5 size-5 rounded-full bg-white shadow transition-[inset-inline-start] duration-150 motion-reduce:transition-none md:top-3",
            checked ? "start-[23px] md:start-[21px]" : "start-[5px] md:start-[3px]",
          )}
        />
      </button>
    </div>
  );
});

export interface RangeInputProps
  extends Omit<ComponentPropsWithoutRef<"input">, "type" | "value" | "onChange"> {
  label: ReactNode;
  value: number;
  /** Shown in parentheses after the label. */
  valueText?: string;
  onValueChange: (value: number) => void;
}

export const RangeInput = forwardRef<HTMLInputElement, RangeInputProps>(function RangeInput(
  { label, value, valueText, onValueChange, id, className, ...props },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className="flex flex-col">
      <FieldLabel htmlFor={inputId}>
        {label}
        {valueText !== undefined && ` (${valueText})`}
      </FieldLabel>
      <input
        ref={ref}
        id={inputId}
        type="range"
        value={value}
        onChange={(event) => onValueChange(Number(event.target.value))}
        className={cn("min-h-12 w-full accent-brand-blue md:min-h-10", className)}
        {...props}
      />
    </div>
  );
});

export interface ColorInputProps
  extends Omit<ComponentPropsWithoutRef<"input">, "type" | "value" | "onChange"> {
  label?: ReactNode;
  value: string | undefined;
  /** Used while `value` is not a #rrggbb colour. */
  fallback: string;
  onValueChange: (value: string) => void;
}

export const ColorInput = forwardRef<HTMLInputElement, ColorInputProps>(function ColorInput(
  { label, value, fallback, onValueChange, id, className, ...props },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className="flex flex-col">
      {label && <FieldLabel htmlFor={inputId}>{label}</FieldLabel>}
      <input
        ref={ref}
        id={inputId}
        type="color"
        value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback}
        onChange={(event) => onValueChange(event.target.value.toLowerCase())}
        className={cn("h-12 w-full rounded-xl border border-stroke bg-panel md:h-11", className)}
        {...props}
      />
    </div>
  );
});

export interface FileInputProps
  extends Omit<ComponentPropsWithoutRef<"input">, "type" | "value" | "onChange"> {
  /** Called with the chosen files. The input is then reset, so the same file can be picked again. */
  onFiles: (files: File[]) => void;
}

/** Visually hidden. Open it through a wrapping label or `ref.current.click()`. */
export const FileInput = forwardRef<HTMLInputElement, FileInputProps>(function FileInput(
  { onFiles, className, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type="file"
      className={cn("sr-only", className)}
      onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (files.length) onFiles(files);
      }}
      {...props}
    />
  );
});
