import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:8080";

export const options = {
  scenarios: {
    read_mix: {
      executor: "constant-vus",
      vus: 10,
      duration: "20s",
    },
  },
  thresholds: {
    checks: ["rate==1"],
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<200"],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/v1/login`,
    JSON.stringify({ login: "analyst", password: "synthetic-demo" }),
    {
      headers: {
        "Content-Type": "application/json",
        "X-RupeeTrace-Client": "local",
      },
    },
  );
  check(res, { "login ok": (r) => r.status === 200 });
  const token = res.cookies.rx?.[0]?.value;
  if (!token) throw new Error("Missing demo session");
  return {token};
}

export default function (data) {
  const ready = http.get(`${BASE_URL}/health/ready`);
  check(ready, { "ready 200": (r) => r.status === 200 });

  const options = { cookies: {rx: data.token} };
  const journals = http.get(`${BASE_URL}/api/v1/ledger/journals?limit=50`, options);
  check(journals, { "journals 200": (r) => r.status === 200 });

  const merkle = http.get(`${BASE_URL}/api/v1/audit/merkle`, options);
  check(merkle, { "merkle verified": (r) => r.status === 200 && r.json("verified") === true });

  sleep(0.1);
}
