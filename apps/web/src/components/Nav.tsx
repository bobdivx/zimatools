import { t } from "../lib/i18n";
import LangSwitch from "./LangSwitch";
import ThemeToggle from "./ThemeToggle";
import { SelfUpdateDot } from "./SelfUpdate";

interface Props {
  pathname?: string;
}

const items = [
  {
    href: "/",
    label: "Home",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 11.5 12 4l8 7.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-8.5Z" />
      </svg>
    ),
  },
  {
    href: "/gpu",
    label: "GPU",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="6" width="18" height="12" rx="2" />
        <path d="M7 10h4M7 14h2M15 10v4M18 10v4" />
      </svg>
    ),
  },
  {
    href: "/apps",
    label: "Apps",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <rect x="4" y="4" width="7" height="7" rx="1.6" />
        <rect x="13" y="4" width="7" height="7" rx="1.6" />
        <rect x="4" y="13" width="7" height="7" rx="1.6" />
        <rect x="13" y="13" width="7" height="7" rx="1.6" />
      </svg>
    ),
  },
  {
    href: "/disks",
    label: "Disks",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <ellipse cx="12" cy="6" rx="8" ry="3" />
        <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6" />
        <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
      </svg>
    ),
  },
  {
    href: "/hardware",
    label: "Hardware",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <rect x="7" y="7" width="10" height="10" rx="1.5" />
        <path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" />
      </svg>
    ),
  },
  {
    href: "/mcp",
    label: "MCP",
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M8 7h8M8 12h8M8 17h5" />
        <rect x="4" y="4" width="16" height="16" rx="3" />
      </svg>
    ),
  },
];

export default function Nav({ pathname = "/" }: Props) {
  return (
    <aside class="zima-sidebar">
      <a href="/" class="zima-logo">
        <span class="zima-logo-mark">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <path d="M12 3 20 8v8l-8 5-8-5V8l8-5Z" stroke="#fff" stroke-width="1.7" />
            <circle cx="12" cy="12" r="2.4" fill="#fff" />
          </svg>
        </span>
        <span>ZimaTools</span>
      </a>
      <div class="zima-nav-label">{t("Menu")}</div>
      <nav class="zima-nav">
        {items.map((item) => {
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <a href={item.href} class={active ? "active" : ""} aria-current={active ? "page" : undefined}>
              <span class="nav-ico">
                {item.icon}
                {item.href === "/mcp" && <SelfUpdateDot />}
              </span>
              <span class="nav-text">{t(item.label)}</span>
            </a>
          );
        })}
      </nav>
      <div class="sidebar-foot">
        <LangSwitch />
        <ThemeToggle />
      </div>
    </aside>
  );
}
