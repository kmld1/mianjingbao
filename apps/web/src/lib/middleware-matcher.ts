/**
 * Middleware matcher：
 * - 排除 Next 静态资源、/favicon.ico、PWA 基础文件与常见静态扩展名；
 * - /api/* 一律保留（包括带点号的变体），确保桌面凭证与业务鉴权门不可绕过；
 * - 页面导航继续经过 next-intl。
 */
export const MIDDLEWARE_MATCHER =
  "/((?!_next/static|_next/image|_next/data|favicon\\.ico|manifest\\.json|manifest\\.webmanifest|sw\\.js|(?!api/).*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|json|txt|xml|woff2?|ttf|otf|eot)$).*)";
