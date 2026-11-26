import { NavLink } from "react-router-dom";
import {
  Clock3,
  Dumbbell,
  LayoutGrid,
  ListTodo,
  BriefcaseBusiness,
  Mic,
  Settings,
  TrendingUp,
  ClipboardList,
  Database,
  ShieldCheck,
  Info,
} from "lucide-react";
import { useI18n } from "@/i18n";

interface Destination {
  to: string;
  label: string;
  icon: typeof LayoutGrid;
}

/**
 * 固定侧栏：主导航 6 项 + 工具区（本地资料库、审计、设置）。
 * 侧栏不重复品牌；收起状态保留图标与可访问名称。
 */
export function Sidebar({ collapsed }: { collapsed: boolean }) {
  const { t } = useI18n();

  const primary: Destination[] = [
    { to: "/dashboard", label: t("nav.workbench"), icon: LayoutGrid },
    { to: "/mission", label: t("nav.mission"), icon: ListTodo },
    { to: "/analysis", label: t("nav.rolePreparation"), icon: ClipboardList },
    { to: "/assets", label: t("nav.assets"), icon: BriefcaseBusiness },
    { to: "/mock-interview", label: t("nav.mockInterview"), icon: Mic },
    { to: "/training-center", label: t("nav.trainingCenter"), icon: Dumbbell },
    { to: "/growth", label: t("nav.growth"), icon: TrendingUp },
    { to: "/history", label: t("nav.history"), icon: Clock3 },
  ];
  const utilities: Destination[] = [
    { to: "/library", label: t("nav.library"), icon: Database },
    { to: "/audit", label: t("nav.audit"), icon: ShieldCheck },
    { to: "/about", label: t("nav.about"), icon: Info },
    { to: "/settings", label: t("nav.settings"), icon: Settings },
  ];

  const renderLink = ({ to, label, icon: Icon }: Destination) => (
    <NavLink key={to} to={to} className="mjb-nav-link" title={label} aria-label={label}>
      <Icon size={16} aria-hidden />
      <span className="mjb-nav-label">{label}</span>
    </NavLink>
  );

  return (
    <nav className="mjb-sidebar" data-collapsed={collapsed} aria-label={t("nav.navigation")}>
      <div className="mjb-nav">{primary.map(renderLink)}</div>
      <div className="mjb-sidebar-utilities">{utilities.map(renderLink)}</div>
    </nav>
  );
}