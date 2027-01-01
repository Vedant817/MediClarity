"use client";
import React, { useEffect, useRef, useState } from "react";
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
  Menu,
  X,
  Loader2,
  type LucideIcon,
} from "lucide-react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { mobileLinksFor, navGroupsFor } from "@/lib/navigation";
import SubjectSwitcher from "@/components/SubjectSwitcher";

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
      className={`flex items-center gap-3 rounded-full px-4 py-2.5 text-sm font-medium transition-opacity ${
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
  onClick,
}: {
  href: string;
  active: boolean;
  icon: LucideIcon;
  label: string;
  onClick?: () => void;
}) => {
  return (
    <Link
      href={href}
      prefetch={false}
      onClick={onClick}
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
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        moreButtonRef.current?.focus();
      }
      return;
    }
    wasOpenRef.current = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMoreOpen(false);
        return;
      }
      if (event.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const isActive = (path: string) => {
    return path === "/dashboard"
      ? pathname === path
      : pathname === path || pathname?.startsWith(`${path}/`);
  };

  const groups = navGroupsFor(labs);
  const mobileLinks = mobileLinksFor(labs);
  const moreActive =
    !mobileLinks.some((link) => isActive(link.href)) &&
    groups.some((group) => group.links.some((link) => isActive(link.href)));

  return (
    <>
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r bg-card md:flex">
        <div className="flex h-16 shrink-0 items-center border-b px-4">
          <Link href="/" className="flex items-center gap-2">
            <Brain className="h-6 w-6 text-brand-teal" aria-hidden="true" />
            <span className="text-xl font-bold">MediClarity</span>
          </Link>
        </div>
        <SubjectSwitcher />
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
      {moreOpen && (
        <>
          <button
            type="button"
            aria-label="Close navigation menu"
            className="fixed inset-0 z-40 bg-black/40 md:hidden"
            onClick={() => setMoreOpen(false)}
          />
          <div
            ref={dialogRef}
            id="mobile-more-menu"
            role="dialog"
            aria-modal="true"
            aria-label="All dashboard pages"
            className="fixed inset-x-3 bottom-24 z-50 max-h-[75vh] overflow-y-auto rounded-[28px] border bg-card p-4 shadow-xl md:hidden"
          >
            <div className="mb-3 flex items-center justify-between border-b pb-2">
              <Link
                href="/"
                onClick={() => setMoreOpen(false)}
                className="flex items-center gap-2 font-bold"
              >
                <Brain className="h-5 w-5 text-brand-teal" aria-hidden="true" />
                <span>MediClarity</span>
              </Link>
              <button
                ref={closeButtonRef}
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMoreOpen(false)}
                className="rounded-md p-1.5 text-brand-muted hover:bg-muted focus-visible:outline-2 focus-visible:outline-brand-teal"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <SubjectSwitcher />
            <nav className="space-y-4" aria-label="All dashboard pages">
              {groups.map((group) => (
                <div key={group.label}>
                  <p className="mb-1.5 px-3 font-mono text-[10px] uppercase tracking-wider text-brand-muted">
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
                        onClick={() => setMoreOpen(false)}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </nav>
          </div>
        </>
      )}
      <nav
        className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+8px)] z-50 grid rounded-full border bg-card shadow-lg md:hidden"
        style={{ gridTemplateColumns: `repeat(${mobileLinks.length + 1}, minmax(0, 1fr))` }}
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
        <button
          ref={moreButtonRef}
          type="button"
          aria-label="More pages"
          aria-expanded={moreOpen}
          aria-controls={moreOpen ? "mobile-more-menu" : undefined}
          onClick={() => setMoreOpen((open) => !open)}
          className="block min-w-0 focus-visible:outline-2 focus-visible:outline-brand-teal"
        >
          <span
            className={`flex min-w-0 flex-col items-center gap-1 px-1 py-2 text-[10px] ${moreOpen || moreActive ? "text-brand-teal" : "text-brand-muted"}`}
          >
            {moreOpen ? (
              <X className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Menu className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="truncate" aria-hidden="true">
              More
            </span>
          </span>
        </button>
      </nav>
    </>
  );
};

export default SideBar;
