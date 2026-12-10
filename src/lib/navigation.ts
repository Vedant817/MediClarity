// P6 T6.1/T6.2 scope freeze: which dashboard destinations the navigation shows.
//
// Voice, 3D Explain, care direction and appointments keep their routes, but
// they are not part of the chronic-care wedge and are hidden unless the user
// turns on "Labs features" in Settings. Pure data so the policy is testable
// without a renderer.

export type NavLink = { href: string; label: string };
export type NavGroup = { label: string; links: NavLink[] };

const HEALTH_RECORD: NavLink[] = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/dashboard/upload", label: "Upload reports" },
  { href: "/dashboard/reports", label: "Reports & sharing" },
  { href: "/dashboard/trends", label: "Lab trends" },
  { href: "/dashboard/reminders", label: "Retest reminders" },
];

/** Destinations parked behind the `labs` setting (routes stay available). */
export const PARKED_LINKS: NavLink[] = [
  { href: "/dashboard/triage", label: "Care direction" },
  { href: "/dashboard/appointments", label: "Appointments" },
  { href: "/dashboard/voice", label: "Voice assistant" },
];

export const PARKED_HREFS: readonly string[] = PARKED_LINKS.map((link) => link.href);

const CARE: NavLink[] = [
  { href: "/dashboard/meds", label: "Medications" },
  { href: "/dashboard/learn", label: "Learn" },
  ...PARKED_LINKS.slice(0, 2),
  { href: "/dashboard/chat", label: "Record chat" },
  ...PARKED_LINKS.slice(2),
];

const ACCOUNT: NavLink[] = [
  { href: "/dashboard/api-keys", label: "Lab API" },
  { href: "/dashboard/lab-brand", label: "Lab branding" },
  { href: "/dashboard/profile", label: "Profile" },
  { href: "/dashboard/settings", label: "Settings" },
];

function visible(links: NavLink[], labs: boolean): NavLink[] {
  return labs ? links : links.filter((link) => !PARKED_HREFS.includes(link.href));
}

export function navGroupsFor(labs: boolean): NavGroup[] {
  return [
    { label: "Health record", links: HEALTH_RECORD },
    { label: "Care", links: visible(CARE, labs) },
    { label: "Account", links: ACCOUNT },
  ];
}

/** The five mobile slots; the voice entry exists only when labs are on. */
const MOBILE_HREFS = [
  "/dashboard",
  "/dashboard/upload",
  "/dashboard/reports",
  "/dashboard/trends",
  "/dashboard/voice",
];

export function mobileLinksFor(labs: boolean): NavLink[] {
  return navGroupsFor(labs)
    .flatMap((group) => group.links)
    .filter((link) => MOBILE_HREFS.includes(link.href));
}
