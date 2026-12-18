import { fields, type Mapping } from "./importMapping.js";

export type ProfileScope = { login: string; tenant: string };
export type MappingProfile = { name: string; columns: Mapping };

const profileLimit = 20;
const nameLimit = 60;
const keys = [...fields, "amountUnit", "feeUnit"] as const;

function storageKey({ tenant, login }: ProfileScope) {
  return `rx-import-profiles-v1:${JSON.stringify([tenant, login])}`;
}

export function readMappingProfiles(storage: Pick<Storage, "getItem">, scope: ProfileScope) {
  const raw = storage.getItem(storageKey(scope));
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("Saved mapping profiles could not be read.");
  return parsed
    .filter((value: unknown): value is MappingProfile => {
      if (
        value === null ||
        typeof value !== "object" ||
        !("name" in value) ||
        !("columns" in value)
      )
        return false;
      const { name, columns } = value;
      return (
        typeof name === "string" &&
        name.length > 0 &&
        name.length <= nameLimit &&
        columns !== null &&
        typeof columns === "object" &&
        keys.every(
          (key) =>
            typeof (columns as Record<string, unknown>)[key] === "string" &&
            String((columns as Record<string, unknown>)[key]).length <= 121,
        )
      );
    })
    .slice(0, profileLimit);
}

export function writeMappingProfiles(
  storage: Pick<Storage, "setItem">,
  scope: ProfileScope,
  profiles: MappingProfile[],
) {
  if (profiles.length > profileLimit)
    throw new Error(`Save up to ${profileLimit} mapping profiles.`);
  storage.setItem(storageKey(scope), JSON.stringify(profiles));
}

export function createMappingProfile(name: string, mapping: Mapping, labels: string[]) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > nameLimit)
    throw new Error(`Use a profile name of 1 to ${nameLimit} characters.`);
  const columns = { ...mapping };
  for (const field of fields) {
    const value = mapping[field];
    // The prefix tells a literal header such as "=bank" apart from a constant.
    if (value.startsWith("=")) continue;
    if (!value || !labels[Number(value)]) throw new Error(`Select a source for ${field}.`);
    columns[field] = `:${labels[Number(value)]}`;
  }
  return { name: trimmed, columns };
}

export function applyMappingProfile(profile: MappingProfile, labels: string[]) {
  const map = { ...profile.columns };
  for (const field of fields) {
    const value = map[field];
    if (value.startsWith("=")) continue;
    const index = value.startsWith(":") ? labels.indexOf(value.slice(1)) : -1;
    if (index < 0) return null;
    map[field] = String(index);
  }
  return map;
}
