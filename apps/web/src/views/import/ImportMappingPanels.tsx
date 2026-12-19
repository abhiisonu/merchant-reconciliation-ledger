import { useState } from "react";
import { formatInr } from "../../lib/api.js";
import { fields, unitFor, type Mapping } from "../../lib/importMapping.js";
import {
  applyMappingProfile,
  createMappingProfile,
  readMappingProfiles,
  writeMappingProfiles,
  type MappingProfile,
  type ProfileScope,
} from "../../lib/importMappingProfiles.js";

export interface PreviewResult {
  totalRows: number;
  validCount: number;
  errorCount: number;
  preview: {
    rowNumber: number;
    kind: string;
    externalId: string;
    reference: string;
    businessDate: string;
    amountPaise: string;
    feePaise: string;
  }[];
  errors: { row: number; message: string; rawRow: string }[];
}

export function ColumnMapping({
  columns,
  map,
  onChange,
  disabled,
}: {
  columns: string[];
  map: Mapping;
  onChange: (next: Mapping) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="csv-columns" disabled={disabled}>
      <legend>Map columns</legend>
      <p className="csv-note">
        Review the suggested columns. Unselected columns are omitted. Batch history records the
        SHA-256 of the mapped CSV.
      </p>
      {fields.map((field) => (
        <label className="field" key={field}>
          {
            {
              kind: "Evidence kind",
              id: "External ID",
              reference: "Reference",
              date: "Date (YYYY-MM-DD)",
              amount: "Amount",
              fee: "Fee",
            }[field]
          }
          <select
            className="select"
            value={map[field]}
            onChange={(event) => {
              const key = event.target.value;
              const next = { ...map, [field]: key };
              if (field === "amount" || field === "fee")
                next[`${field}Unit`] = unitFor(key ? (columns[Number(key)] ?? "") : "");
              onChange(next);
            }}
          >
            <option value="">Select column</option>
            {field === "kind" &&
              ["invoice", "payment", "payout", "bank"].map((k) => (
                <option key={k} value={"=" + k}>
                  All rows · {k}
                </option>
              ))}
            {field === "fee" && <option value="=0">No fees · 0</option>}
            {columns.map((label, i) => (
              <option key={i} value={i}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {(["amount", "fee"] as const).map((field) =>
        map[field] === "=0" ? null : (
          <label className="field" key={field}>
            {field === "amount" ? "Amount unit" : "Fee unit"}
            <select
              className="select"
              value={map[`${field}Unit`]}
              disabled={!map[field] || !!unitFor(columns[Number(map[field])] ?? "")}
              onChange={(event) => onChange({ ...map, [`${field}Unit`]: event.target.value })}
            >
              <option value="">Choose unit</option>
              <option value="paise">Integer paise</option>
              <option value="inr">Rupees (INR)</option>
            </select>
          </label>
        ),
      )}
    </fieldset>
  );
}

export function MappingProfiles({
  scope,
  columns,
  validatedMapping,
  disabled,
  onApply,
}: {
  scope: ProfileScope;
  columns: string[];
  validatedMapping: Mapping | undefined;
  disabled: boolean;
  onApply: (mapping: Mapping) => void;
}) {
  const [saved, setSaved] = useState(() => {
    try {
      return {
        profiles: readMappingProfiles(localStorage, scope),
        readError: false,
      };
    } catch {
      return { profiles: [], readError: true };
    }
  });
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const profile = saved.profiles.find((entry) => entry.name === selected);
  const applicable = profile ? applyMappingProfile(profile, columns) : null;

  function persist(update: (profiles: MappingProfile[]) => MappingProfile[], success: string) {
    try {
      const profiles = update(readMappingProfiles(localStorage, scope));
      writeMappingProfiles(localStorage, scope, profiles);
      setSaved({ profiles, readError: false });
      setFeedback({ text: success });
    } catch (error) {
      setFeedback({
        text: error instanceof Error ? error.message : "Browser storage is unavailable.",
        error: true,
      });
    }
  }

  return (
    <fieldset className="csv-columns" disabled={disabled}>
      <legend>Mapping profiles</legend>
      <p className="csv-note">
        Profiles save column assignments and units for this login and workspace in this browser.
      </p>
      {!!saved.profiles.length && (
        <>
          <label className="field">
            Saved profile
            <select
              className="select"
              value={selected}
              onChange={(event) => {
                setSelected(event.target.value);
                setFeedback(undefined);
              }}
            >
              <option value="">Select profile</option>
              {saved.profiles.map((entry) => (
                <option key={entry.name}>{entry.name}</option>
              ))}
            </select>
          </label>
          <div className="csv-profile-actions row-gap">
            <button
              type="button"
              className="btn btn-sm"
              disabled={!applicable}
              onClick={() => {
                if (applicable) {
                  onApply(applicable);
                  setFeedback({
                    text: "Profile applied. Validate the updated mapping.",
                  });
                }
              }}
            >
              Apply profile
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!profile}
              onClick={() => {
                persist(
                  (profiles) => profiles.filter((entry) => entry.name !== selected),
                  "Profile removed.",
                );
                setSelected("");
              }}
            >
              Remove profile
            </button>
          </div>
          {profile && !applicable && (
            <p className="csv-note">Load data with the source column names used by this profile.</p>
          )}
        </>
      )}
      {validatedMapping ? (
        <>
          <label className="field">
            New profile name
            <input
              className="input"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="csv-profile-actions row-gap">
            <button
              type="button"
              className="btn btn-sm"
              disabled={!name.trim()}
              onClick={() => {
                persist((profiles) => {
                  const next = createMappingProfile(name, validatedMapping, columns);
                  if (
                    profiles.some((entry) => entry.name.toLowerCase() === next.name.toLowerCase())
                  )
                    throw new Error("A profile with that name already exists.");
                  return [...profiles, next];
                }, "Profile saved.");
              }}
            >
              Save profile
            </button>
          </div>
        </>
      ) : (
        <p className="csv-note">
          Validate a mapped file with at least one valid row to save its mapping.
        </p>
      )}
      {saved.readError && (
        <p className="csv-error" role="alert">
          Saved mapping profiles could not be read.
        </p>
      )}
      {feedback && (
        <p
          className={feedback.error ? "csv-error" : "csv-note"}
          role={feedback.error ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}
    </fieldset>
  );
}

export function Preview({ result }: { result: PreviewResult }) {
  return (
    <>
      <div className="row-gap" role="status">
        <strong>{result.totalRows} data rows</strong>
        <span className="badge badge-success">{result.validCount} valid</span>
        <span className={result.errorCount ? "badge badge-warn" : "badge"}>
          {result.errorCount} invalid
        </span>
      </div>
      {result.errors.length > 0 && (
        <div className="csv-issues" tabIndex={0} role="region" aria-label="Validation errors">
          <strong>
            Showing {result.errors.length} of {result.errorCount} invalid rows
          </strong>
          {result.errors.map((e) => (
            <div key={e.row}>
              <strong>Row {e.row}</strong> · {e.message}
              <div className="mono">{e.rawRow}</div>
            </div>
          ))}
        </div>
      )}
      {result.validCount > 0 ? (
        <>
          <div className="csv-scroll" role="region" tabIndex={0} aria-label="Preview rows">
            <table>
              <caption>
                Showing {result.preview.length} of {result.validCount} valid rows
              </caption>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Kind</th>
                  <th>ID</th>
                  <th>Reference</th>
                  <th>Date</th>
                  <th className="num">Amount</th>
                  <th className="num">Fee</th>
                </tr>
              </thead>
              <tbody>
                {result.preview.map((r) => (
                  <tr key={r.rowNumber}>
                    <td>{r.rowNumber}</td>
                    <td>{r.kind}</td>
                    <td>{r.externalId}</td>
                    <td>{r.reference}</td>
                    <td>{r.businessDate}</td>
                    <td className="num">{formatInr(r.amountPaise)}</td>
                    <td className="num">{formatInr(r.feePaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="csv-note">
            Import skips exact duplicates and quarantines invalid rows and conflicting IDs.
          </p>
        </>
      ) : (
        <p className="csv-error">Fix at least one row before importing.</p>
      )}
    </>
  );
}
