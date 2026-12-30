"use client";
import React from "react";
import {
  Brain,
  FileText,
  Upload,
  MessageCircle,
  User,
  Settings,
  CalendarCheck,
  CalendarClock,
  LineChart,
  Pill,
  BookOpen,
  Stethoscope,
  KeyRound,
  Building2,
  Mic2,
  Loader2,
  type LucideIcon,
} from "lucide-react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { mobileLinksFor, navGroupsFor } from "@/lib/navigation";

/** Icon per destination; the navigation policy itself lives in src/lib/navigation.ts. */
const ICONS: Record<string, LucideIcon> = {
  "/dashboard": FileText,
  "/dashboard/upload": Upload,
  "/dashboard/reports": FileText,
  "/dashboard/trends": LineChart,
  "/dashboard/reminders": CalendarClock,
  "/dashboard/meds": Pill,
  "/dashboard/learn": BookOpen,
  "/dashboard/triage": Stethoscope,
  "/dashboard/appointments": CalendarCheck,
  "/dashboard/chat": MessageCircle,
  "/dashboard/voice": Mic2,
  "/dashboard/api-keys": KeyRound,
  "/dashboard/lab-brand": Building2,
  "/dashboard/profile": User,
  "/dashboard/settings": Settings,
};

/**
 * Sidebar link with instant pending feedback. useLinkStatus flips to
 * `pending` the moment the link is clicked (before the destination
 * finishes loading), so navigation never feels dead. The status hook must
 * live in a descendant of <Link>, so visuals sit on the inner element.
 */
const SidebarNavLinkContent = ({
  active,
  icon: Icon,
  label,
}: {
  active: boolean;
  icon: LucideIcon;
  label: string;
}) => {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-disabled={pending || undefined}
      className={`flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-opacity ${
        active ? "bg-brand-mint text-brand-teal-deep" : "text-brand-muted hover:bg-muted"
      }${pending ? " opacity-60" : ""}`}
    >
      {pending ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : (
        <Icon className="h-4 w-4" aria-hidden="true" />
      )}
      {label}
    </span>
  );
};

const SidebarNavLink = ({
  href,
  active,
  icon,
  label,
}: {
  href: string;
  active: boolean;
  icon: LucideIcon;
  label: string;
}) => {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      className="block rounded-md focus-visible:outline-2 focus-visible:outline-brand-teal"
    >
      <SidebarNavLinkContent active={active} icon={icon} label={label} />
    </Link>
  );
};

const MobileNavLinkContent = ({
  active,
  icon: Icon,
  label,
}: {
  active: boolean;
  icon: LucideIcon;
  label: string;
}) => {
  const { pending } = useLinkStatus();
  return (
    <span
      className={`flex min-w-0 flex-col items-center gap-1 px-1 py-2 text-[10px] transition-opacity ${active ? "text-brand-teal" : "text-brand-muted"}${pending ? " opacity-60" : ""}`}
    >
      {pending ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : (
        <Icon className="h-4 w-4" aria-hidden="true" />
      )}
      <span className="truncate" aria-hidden="true">
        {label.split(" ")[0]}
      </span>
    </span>
  );
};

const MobileNavLink = ({
  href,
  active,
  icon,
  label,
}: {
  href: string;
  active: boolean;
  icon: LucideIcon;
  label: string;
}) => {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className="block min-w-0 focus-visible:outline-2 focus-visible:outline-brand-teal"
    >
      <MobileNavLinkContent active={active} icon={icon} label={label} />
    </Link>
  );
};

const SideBar = ({ labs = false }: { labs?: boolean }) => {
  const pathname = usePathname();

  const isActive = (path: string) => {
    return path === "/dashboard"
      ? pathname === path
      : pathname === path || pathname?.startsWith(`${path}/`);
  };

  const groups = navGroupsFor(labs);
  const mobileLinks = mobileLinksFor(labs);

  return (
    <>
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r bg-card md:flex">
        <div className="flex h-16 shrink-0 items-center border-b px-4">
          <Link href="/" className="flex items-center gap-2">
            <Brain className="h-6 w-6 text-brand-teal" aria-hidden="true" />
            <span className="text-xl font-bold">MediClarity</span>
          </Link>
        </div>
        <nav className="flex-1 space-y-5 overflow-y-auto p-4">
          {groups.map((group) => (
            <div key={group.label}>
              <p className="mb-2 px-3 font-mono text-[10px] uppercase tracking-wider text-brand-muted">
                {group.label}
              </p>
              <div className="space-y-1">
                {group.links.map((link) => (
                  <SidebarNavLink
                    key={link.href}
                    href={link.href}
                    active={isActive(link.href)}
                    icon={ICONS[link.href] ?? FileText}
                    label={link.label}
                  />
                ))}
              </div>
            </div>
          ))}
        </nav>
      </aside>
      <nav
        className="fixed inset-x-0 bottom-0 z-50 grid border-t bg-card md:hidden"
        style={{ gridTemplateColumns: `repeat(${mobileLinks.length}, minmax(0, 1fr))` }}
        aria-label="Dashboard navigation"
      >
        {mobileLinks.map((link) => (
          <MobileNavLink
            key={link.href}
            href={link.href}
            active={isActive(link.href)}
            icon={ICONS[link.href] ?? FileText}
            label={link.label}
          />
        ))}
      </nav>
    </>
  );
};

export default SideBar;
