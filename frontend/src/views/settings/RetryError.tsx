import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button, EmptyState } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";

/** A failed load with its Retry button. */
export function RetryError({
  error,
  icon,
  disabled,
  onRetry,
}: {
  error: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  return (
    <EmptyState
      kind="error"
      icon={icon}
      description={error}
      action={
        <Button
          variant="secondary"
          icon={<RefreshCw size={16} />}
          disabled={disabled}
          onClick={onRetry}
        >
          {t("retry")}
        </Button>
      }
    />
  );
}
