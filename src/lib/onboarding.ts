// P6 T6.10: the first-run flow.
//
// Pure data so the copy and the goal -> next-step policy are testable without
// a renderer. Every goal leads to the same honest next step (upload), because
// the product has no care plan to promise: a goal only changes the framing.

export const ONBOARDING_GOAL_IDS = ["understand_one", "track_condition", "family_member"] as const;

export type OnboardingGoalId = (typeof ONBOARDING_GOAL_IDS)[number];

export type OnboardingGoal = {
  id: OnboardingGoalId;
  label: string;
  description: string;
  nextTitle: string;
  nextBody: string;
  action: string;
};

export const ONBOARDING_GOALS: OnboardingGoal[] = [
  {
    id: "understand_one",
    label: "Understand one report",
    description: "Explain a lab report in plain language.",
    nextTitle: "Upload your first report",
    nextBody:
      "A PDF or a photo of the page works. You get a plain-language summary and a findings table.",
    action: "Upload a report",
  },
  {
    id: "track_condition",
    label: "Track a condition over time",
    description: "Follow the same tests across visits.",
    nextTitle: "Upload your first report",
    nextBody:
      "After the second report, your trends and the change since the last test open up on the Lab trends page.",
    action: "Upload a report",
  },
  {
    id: "family_member",
    label: "For a family member",
    description: "Keep someone else's reports organized.",
    nextTitle: "Upload their report",
    nextBody:
      "Only upload records you are authorized to manage. Family profiles are rolling out; for now the record is yours.",
    action: "Upload a report",
  },
];

export function goalById(id: string | null | undefined): OnboardingGoal | null {
  if (!id) return null;
  return ONBOARDING_GOALS.find((goal) => goal.id === id) ?? null;
}

/** Photo guidance shown next to the upload input. */
export const PHOTO_TIPS = [
  "Lay the page flat and fill the frame.",
  "Use bright, even light with no shadow or glare.",
  "Keep the whole page visible, including the header.",
] as const;

/**
 * A synthetic demo, always labeled. Its values are made up and deliberately
 * unremarkable; it exists to show the shape of a report, not to teach a range.
 */
export const SAMPLE_REPORT = {
  label: "Sample, not real patient data",
  title: "Sample lab report",
  summary:
    "This is a synthetic example of how a report is explained. It is not a real patient result and it is not medical advice.",
  labs: [
    { name: "Hemoglobin", value: "13.4 g/dL", range: "12.0-15.5", status: "within range" },
    { name: "Glucose, fasting", value: "92 mg/dL", range: "70-99", status: "within range" },
    { name: "TSH", value: "6.1 mIU/L", range: "0.4-4.0", status: "outside range" },
  ],
} as const;
