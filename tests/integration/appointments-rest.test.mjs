// REST appointments twin for the mobile app (ADR-0047): same semantics
// as the server actions — slot conflicts 409, scheduled-only status
// transitions, tenant isolation via the session only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_appt_rest";
const OTHER = "user_appt_other";
let mongod;
let route;

function nextWeekday(target) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  while (d.getDay() !== target) d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}
const DATE = nextWeekday(1); // next Monday

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_appt_rest");
  const { default: connectDB } = await import("../../src/lib/db.ts");
  await connectDB();
  const { default: Provider } = await import("../../src/models/provider.ts");
  await Provider.create({
    id: "dr-test",
    name: "Dr Test",
    specialty: "General",
    languages: ["en"],
    gender: "other",
    experience: 5,
    rating: 4.5,
    hospital: "QA Hospital",
    weeklyAvailability: [{ weekday: 1, slots: ["09:00", "10:00"] }],
  });
  route = await import("../../src/app/api/appointments/route.ts");
  setSession(USER);
});

after(async () => {
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function call(method, body) {
  return route[method](
    new Request("http://localhost/api/appointments", {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const booking = {
  providerId: "dr-test",
  appointmentType: "check-up",
  date: DATE,
  time: "09:00",
  reason: "QA rest booking check",
};

test("unauthenticated requests are rejected", async () => {
  setSession(null);
  const res = await call("GET");
  assert.equal(res.status, 401);
  setSession(USER);
});

test("create books an available slot; the same slot then conflicts", async () => {
  const created = await call("POST", booking);
  assert.equal(created.status, 201);
  const duplicate = await call("POST", booking);
  assert.equal(duplicate.status, 409);
});

test("invalid date is rejected", async () => {
  const res = await call("POST", { ...booking, date: "29-12-2026", time: "10:00" });
  assert.equal(res.status, 400);
});

test("malformed appointment id is rejected with 400 instead of 500", async () => {
  const res = await call("PATCH", { id: "not-an-object-id", status: "cancelled" });
  assert.equal(res.status, 400);
});

test("list is tenant-scoped and cancel transitions exactly once", async () => {
  const mine = await (await call("GET")).json();
  assert.equal(mine.appointments.length, 1);
  const id = String(mine.appointments[0]._id);

  const cancelled = await call("PATCH", { id, status: "cancelled" });
  assert.equal(cancelled.status, 200);

  const again = await call("PATCH", { id, status: "cancelled" });
  assert.equal(again.status, 409);

  setSession(OTHER);
  const theirs = await (await call("GET")).json();
  assert.equal(theirs.appointments.length, 0);
  const foreign = await call("PATCH", { id, status: "attended" });
  assert.equal(foreign.status, 404);
  setSession(USER);
});
