// file: frontend/src/components/ui/card.tsx
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode } from "react";
import { cn } from "../../utils/cn";

export interface CardProps extends ComponentPropsWithoutRef<"div"> {
  /** Default true. Turn off when the card is a flush table or media frame. */
  padded?: boolean;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  { className, padded = true, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn("rounded-2xl border border-line bg-panel", padded && "p-4 md:p-6", className)}
      {...props}
    />
  );
});

/** Same surface as Card. Use the name that matches the sentence you are writing. */
export const Panel = Card;

const headingClasses = {
  page: "text-xl font-extrabold leading-tight sm:text-2xl md:text-3xl",
  section: "text-lg font-bold md:text-xl",
} as const;

const iconBoxClasses = {
  // Hide the page icon box on phones so long titles do not wrap.
  page: "max-md:hidden size-12 rounded-2xl md:size-14 [&>svg]:size-6 md:[&>svg]:size-7",
  section: "size-10 rounded-xl",
} as const;

export function CardHeader({
  level = "section",
  title,
  description,
  actions,
  icon,
  className,
}: {
  level?: keyof typeof headingClasses;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  const Heading = level === "page" ? "h1" : "h2";
  return (
    <div
      className={cn(
        "flex flex-row flex-wrap justify-between gap-3",
        description ? "items-start" : "items-center",
        className,
      )}
    >
      <div
        className={cn(
          // A wide action drops under the title instead of squeezing it.
          "flex min-w-0 items-center max-md:flex-[1_1_14rem]",
          level === "page" ? "gap-3.5 md:gap-4" : "gap-3",
        )}
      >
        {icon && (
          <div
            className={cn(
              "flex shrink-0 items-center justify-center bg-selected text-brand-cyan",
              iconBoxClasses[level],
            )}
          >
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <Heading
            className={cn("break-words tracking-tight text-text-main", headingClasses[level])}
          >
            {title}
          </Heading>
          {description && <p className="mt-1 text-sm text-muted">{description}</p>}
        </div>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 max-md:shrink-0">{actions}</div>
      )}
    </div>
  );
}

/** The screen's only h1. Flat: the heading sits on the page. */
export function PageHeader({
  className,
  ...props
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return <CardHeader level="page" className={cn("py-2", className)} {...props} />;
}

export interface SectionProps extends Omit<ComponentPropsWithoutRef<"section">, "title"> {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  /** Adds a top hairline divider and spacing above the section. */
  divided?: boolean;
  children?: ReactNode;
}

export function Section({
  title,
  description,
  actions,
  icon,
  divided = false,
  children,
  className,
  ...props
}: SectionProps) {
  return (
    <section
      className={cn("flex flex-col gap-4", divided && "border-t border-line pt-6", className)}
      {...props}
    >
      {title && (
        <CardHeader icon={icon} title={title} description={description} actions={actions} />
      )}
      {children}
    </section>
  );
}
