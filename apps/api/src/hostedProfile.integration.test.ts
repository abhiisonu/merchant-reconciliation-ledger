import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { matchesPassword } from "./credentials.js";
import { prepareHostedProfile, readHostedProfile } from "./hostedProfile.js";
import { isolatedTestDatabaseUrl } from "./testDatabase.js";

it("separates hosted merchant identity from guest mode and preserves credentials on restart", async () => {
  const environment = {
    HOSTED_MODE: "merchant",
    HOSTED_ADMIN_LOGIN: "merchant-admin",
    HOSTED_ADMIN_PASSWORD: "test-admin-password-123",
    RAZORPAY_TENANT: "merchant-one",
    RAZORPAY_KEY_ID: "rzp_test_Gateway123",
    RAZORPAY_KEY_SECRET: "synthetic-provider-secret",
    RAZORPAY_WEBHOOK_SECRET: "synthetic-webhook-secret",
    RAZORPAYX_KEY_ID: "rzp_test_Bank123",
    RAZORPAYX_KEY_SECRET: "synthetic-bank-secret",
    RAZORPAYX_ACCOUNT_NUMBER: "RXTEST123456",
  };
  expect(readHostedProfile({})).toEqual({ mode: "guest" });
  expect(() =>
    readHostedProfile({
      ...environment,
      RAZORPAY_KEY_ID: "rzp_live_Gateway123",
    }),
  ).toThrow();
  expect(() =>
    readHostedProfile({ ...environment, RAZORPAYX_ACCOUNT_NUMBER: "" }),
  ).toThrow();
  const profile = readHostedProfile(environment);
  const database = `hosted_test_${randomUUID().replaceAll("-", "")}`;
  const owner = new Pool({ connectionString: isolatedTestDatabaseUrl() });
  const url = new URL(isolatedTestDatabaseUrl());
  url.pathname = `/${database}`;
  let scratch: Pool | undefined;
  try {
    await owner.query(`CREATE DATABASE ${database}`);
    scratch = new Pool({ connectionString: url.href });
    await scratch.query(
      "CREATE TABLE members(login text PRIMARY KEY,tenant text NOT NULL,role text NOT NULL,salt text NOT NULL,digest text NOT NULL)",
    );
    await scratch.query(
      await readFile(
        new URL("../migrations/049_hosted_profile.sql", import.meta.url),
        "utf8",
      ),
    );
    await scratch.query(
      "INSERT INTO members VALUES('guest-fixture','guest-fixture','analyst','salt','digest')",
    );
    await expect(prepareHostedProfile(url.href, profile)).rejects.toThrow(
      "fresh database",
    );
    await scratch.query("DELETE FROM members WHERE login='guest-fixture'");
    await prepareHostedProfile(url.href, profile);
    const original = (await scratch.query("SELECT * FROM members")).rows[0];
    expect(original).toMatchObject({
      login: "merchant-admin",
      tenant: "merchant-one",
      role: "admin",
    });
    expect(
      await matchesPassword(environment.HOSTED_ADMIN_PASSWORD, original),
    ).toBe(true);
    await prepareHostedProfile(
      url.href,
      readHostedProfile({ ...environment, HOSTED_ADMIN_PASSWORD: undefined }),
    );
    expect((await scratch.query("SELECT * FROM members")).rows).toEqual([
      original,
    ]);
    await expect(
      prepareHostedProfile(url.href, { mode: "guest" }),
    ).rejects.toThrow("different hosted profile");
    await expect(
      prepareHostedProfile(
        url.href,
        readHostedProfile({
          ...environment,
          RAZORPAY_TENANT: "another-merchant",
        }),
      ),
    ).rejects.toThrow("different hosted profile");
    await expect(
      prepareHostedProfile(
        url.href,
        readHostedProfile({
          ...environment,
          RAZORPAY_KEY_ID: "rzp_live_Gateway123",
          RAZORPAYX_KEY_ID: "rzp_live_Bank123",
          RAZORPAY_ALLOW_LIVE: "true",
        }),
      ),
    ).rejects.toThrow("different hosted profile");
  } finally {
    await scratch?.end();
    await owner.query(`DROP DATABASE IF EXISTS ${database}`);
    await owner.end();
  }
});
