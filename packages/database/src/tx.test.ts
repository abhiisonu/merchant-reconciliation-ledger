import { expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { CircuitBreaker } from "./circuitBreaker.js";
import { withTransaction } from "./tx.js";

it("returns a pool slot before retrying and discards a client whose rollback fails", async () => {
  const sequence: string[] = [];
  let attempt = 0;
  const pool = {
    async connect() {
      ++attempt;
      sequence.push("connect");
      return {
        async query(sql: string) {
          sequence.push(sql);
          if (attempt === 1 && sql === "ROLLBACK") throw Error("connection lost");
        },
        release(discard: boolean) {
          sequence.push("release:" + discard);
        },
      } as unknown as PoolClient;
    },
  } as unknown as Pool;
  const result = await withTransaction(pool,{tenant:"test",actor:"tester"},{write:true,breaker:new CircuitBreaker()},
    async () => {
      if (attempt === 1) throw Object.assign(Error("serialization"),{code:"40001"});
      return "committed";
    });
  expect(result).toBe("committed");
  expect(sequence.filter(s => s.startsWith("connect") || s.startsWith("release"))).toEqual(
    ["connect","release:true","connect","release:false"]
  );
  expect(sequence.filter(s=>s==="COMMIT")).toHaveLength(1);
});
