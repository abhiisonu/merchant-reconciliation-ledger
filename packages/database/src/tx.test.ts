import { expect, it } from "vitest";
import { EventEmitter } from "node:events";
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
        on() {},
        removeListener() {},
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

it("handles errors on a checked-out client without committing or leaking a pool slot", async () => {
  const queries: string[]=[];
  let discarded=false;
  const client=Object.assign(new EventEmitter(),{async query(sql:string){queries.push(sql);},release(discard:boolean){discarded=discard;}});
  const pool={async connect(){return client;}} as unknown as Pool;
  await expect(withTransaction(pool,{tenant:"test",actor:"tester"},{write:true,breaker:new CircuitBreaker()},async()=>{
    client.emit("error",new Error("Connection terminated unexpectedly"));
  })).rejects.toThrow("Connection terminated unexpectedly");
  expect(discarded).toBe(true);
  expect(queries).not.toContain("COMMIT");
  expect(client.listenerCount("error")).toBe(0);
});
