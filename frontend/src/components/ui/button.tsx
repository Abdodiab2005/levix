// file: frontend/src/components/ui/button.tsx
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode } from "react";
import { cn } from "../../utils/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

/** Shared look. Specialised controls compose these classes; they do not restyle a raw <button>. */
export const buttonVariants = {
  // aria-current="page" is navigation: a tint and weight, whatever the variant.
  base: "inline-flex shrink-0 items-center justify-center gap-2 font-bold transition-colors select-none active:brightness-95 disabled:cursor-not-allowed disabled:opacity-50 aria-[current=page]:bg-selected aria-[current=page]:font-extrabold aria-[current=page]:text-brand-cyan aria-[current=page]:hover:bg-selected aria-[current=page]:hover:text-brand-cyan",
  variant: {
    primary: "bg-brand-blue text-white hover:bg-brand-blue-deep",
    secondary: "border border-line bg-panel text-text-main hover:bg-panel-hover",
    ghost: "text-muted hover:bg-panel-hover hover:text-text-main",
    danger: "bg-danger-fill text-white hover:brightness-95",
  },
  // 48px targets below md. Heights are minimums, so large text can grow.
  size: {
    sm: "min-h-12 rounded-xl px-3 py-2 text-xs md:min-h-10",
    md: "min-h-12 rounded-xl px-4 py-2 text-sm md:min-h-11",
    lg: "min-h-12 rounded-xl px-5 py-2 text-sm",
  },
  icon: {
    sm: "size-12 min-h-12 min-w-12 rounded-xl p-0 md:size-10 md:min-h-10 md:min-w-10",
    md: "size-12 min-h-12 min-w-12 rounded-xl p-0 md:size-11 md:min-h-11 md:min-w-11",
    lg: "size-12 min-h-12 min-w-12 rounded-xl p-0",
  },
} as const;

export interface ButtonProps extends ComponentPropsWithoutRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Optional leading icon. The label stays in `children`. */
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    icon,
    className,
    type = "button",
    disabled,
    children,
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        buttonVariants.base,
        buttonVariants.variant[variant],
        buttonVariants.size[size],
        className,
      )}
      {...props}
    >
      {loading ? (
        <span
          aria-hidden
          className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin"
        />
      ) : (
        icon && (
          <span aria-hidden className="shrink-0">
            {icon}
          </span>
        )
      )}
      {children}
    </button>
  );
});

export interface LinkButtonProps extends ComponentPropsWithoutRef<"a"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const LinkButton = forwardRef<HTMLAnchorElement, LinkButtonProps>(function LinkButton(
  { variant = "secondary", size = "md", className, ...props },
  ref,
) {
  return (
    <a
      ref={ref}
      className={cn(
        buttonVariants.base,
        buttonVariants.variant[variant],
        buttonVariants.size[size],
        className,
      )}
      {...props}
    />
  );
});

export interface IconButtonProps
  extends Omit<ComponentPropsWithoutRef<"button">, "children" | "aria-label"> {
  /** Required. Used as aria-label and as the tooltip. */
  label: string;
  icon?: ReactNode;
  /** Icon element. Prefer `icon`; `children` is accepted so callers can nest the glyph. */
  children?: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Toggle-style icon buttons (auto-scroll, active filter). Sets aria-pressed. */
  pressed?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    icon,
    children,
    variant = "secondary",
    size = "sm",
    loading = false,
    pressed,
    className,
    type = "button",
    disabled,
    ...props
  },
  ref,
) {
  const glyph = icon ?? children;
  return (
    <button
      ref={ref}
      type={type}
      title={label}
      aria-label={label}
      {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        buttonVariants.base,
        buttonVariants.variant[variant],
        buttonVariants.icon[size],
        pressed && "border-brand-cyan bg-selected text-brand-cyan hover:bg-selected",
        className,
      )}
      {...props}
    >
      {loading ? (
        <span
          aria-hidden
          className="size-4 rounded-full border-2 border-current border-t-transparent animate-spin"
        />
      ) : (
        <span aria-hidden className="shrink-0">
          {glyph}
        </span>
      )}
    </button>
  );
});
