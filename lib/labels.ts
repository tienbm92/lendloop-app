import { TOOL_CATEGORIES, TOOL_CONDITIONS } from "@/convex/schema";

/** Human labels for category/condition codes stored in the database. */

export const CATEGORY_LABELS: Record<string, string> = {
  power_tools: "Power tools",
  garden: "Garden",
  kitchen: "Kitchen",
  camping: "Camping",
  other: "Other",
};

export const CONDITION_LABELS: Record<string, string> = {
  excellent: "Excellent",
  good: "Good",
  fair: "Fair",
  poor: "Poor",
};

export const categoryOptions = TOOL_CATEGORIES.map((value) => ({
  value,
  label: CATEGORY_LABELS[value] ?? value,
}));

export const conditionOptions = TOOL_CONDITIONS.map((value) => ({
  value,
  label: CONDITION_LABELS[value] ?? value,
}));

export function categoryLabel(value: string): string {
  return CATEGORY_LABELS[value] ?? value;
}

export function conditionLabel(value: string): string {
  return CONDITION_LABELS[value] ?? value;
}
