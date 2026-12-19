import { describe, expect, it } from "vitest";
import { canonicalCsv, header, layout } from "./importMapping.js";
import {
  applyMappingProfile,
  createMappingProfile,
  readMappingProfiles,
  writeMappingProfiles,
} from "./importMappingProfiles.js";

const original = "My Date,Number,Ref,Value\n2026-12-01,B-01,R1,1.25";
const mapping = {
  ...layout(original)!.mapping,
  date: "0",
  id: "1",
  amount: "3",
  kind: "=bank",
  fee: "=0",
  amountUnit: "inr",
};
const profile = createMappingProfile(" Bank feed ", mapping, layout(original)!.columns);

describe("import mapping profiles", () => {
  it("maps a different format with reordered columns without changing constants or units", () => {
    const json =
      '[{"Value":1.25,"Ref":"R1","Number":"B-01","My Date":"2026-12-01","Optional":null}]';
    const applied = applyMappingProfile(profile, layout(json)!.columns);
    expect(applied).not.toBeNull();
    expect(canonicalCsv(json, applied!)).toBe(header + "\nbank,B-01,R1,2026-12-01,125,0");
    expect(profile.name).toBe("Bank feed");
    expect(applyMappingProfile(profile, ["Value", "Ref", "My Date"])).toBeNull();
  });

  it("stores labels only and scopes profiles to both login and workspace", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    const scope = { login: "operator", tenant: "workspace-one" };
    writeMappingProfiles(storage, scope, [profile]);
    expect(readMappingProfiles(storage, scope)).toEqual([profile]);
    expect(readMappingProfiles(storage, { ...scope, login: "other" })).toEqual([]);
    expect(readMappingProfiles(storage, { ...scope, tenant: "workspace-two" })).toEqual([]);
    expect([...store.values()][0]).not.toContain("B-01");
    writeMappingProfiles(storage, scope, []);
    expect(readMappingProfiles(storage, scope)).toEqual([]);
  });
});
