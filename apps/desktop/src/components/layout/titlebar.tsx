import { PanelLeft, BookOpenText } from "lucide-react";
import { useI18n } from "@/i18n";

export function Titlebar({
  collapsed,
  title,
  toggleDisabled,
  onToggleSidebar,
}: {
  collapsed: boolean;
  title: string;
  toggleDisabled: boolean;
  onToggleSidebar: () => void;
}) {
  const { t } = useI18n();

  return (
    <div className="mjb-titlebar" data-tauri-drag-region>
      <div className="mjb-titlebar-sidebar" data-tauri-drag-region>
        <button
          type="button"
          className="mjb-titlebar-button"
          onClick={onToggleSidebar}
          aria-label={t("nav.toggleSidebar")}
          aria-pressed={collapsed}
          disabled={toggleDisabled}
        >
          <PanelLeft size={16} aria-hidden />
        </button>
        <span className="mjb-titlebar-name" data-tauri-drag-region>{t("app.name")}</span>
      </div>
      <div className="mjb-titlebar-content" data-tauri-drag-region>
        <BookOpenText size={14} aria-hidden />
        <span data-tauri-drag-region>{title}</span>
      </div>
    </div>
  );
}
