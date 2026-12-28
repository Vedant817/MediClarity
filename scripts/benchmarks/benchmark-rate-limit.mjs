// Rate-limit policy benchmark: fixed minute window vs sliding window.
//
//   node scripts/benchmarks/benchmark-rate-limit.mjs
//
// The fixed window is what the Lab API uses today (one counter per
// key+endpoint+minute). The classic weakness is a burst at a minute boundary:
// a client can spend a full window just before the boundary and another just
// after. The metric is the maximum number of admitted requests in any rolling
// 60 seconds, under adversarial and ordinary traffic.

const LIMIT = 10;
const MINUTE = 60_000;

function fixedWindow(timestamps, limit = LIMIT) {
  const buckets = new Map();
  const admitted = [];
  for (const time of timestamps) {
    const bucket = Math.floor(time / MINUTE);
    const count = buckets.get(bucket) ?? 0;
    if (count < limit) {
      buckets.set(bucket, count + 1);
      admitted.push(time);
    }
  }
  return admitted;
}

function slidingWindow(timestamps, limit = LIMIT) {
  const queue = [];
  const accepted = [];
  for (const time of timestamps) {
    while (queue.length > 0 && queue[0] <= time - MINUTE) queue.shift();
    if (queue.length < limit) {
      queue.push(time);
      accepted.push(time);
    }
  }
  return accepted;
}

function maxInRollingMinute(admitted) {
  let max = 0;
  for (let end = 0; end < admitted.length; end += 1) {
    let count = 0;
    for (let start = end; start >= 0 && admitted[start] > admitted[end] - MINUTE; start -= 1) {
      count += 1;
    }
    max = Math.max(max, count);
  }
  return max;
}

// Adversarial: 10 requests at 59.9s of each minute, 10 at 0.1s of the next.
const boundaryBurst = [];
for (let minute = 0; minute < 5; minute += 1) {
  for (let index = 0; index < 10; index += 1)
    boundaryBurst.push(minute * MINUTE + 59_900 + index * 0.1);
  for (let index = 0; index < 10; index += 1)
    boundaryBurst.push((minute + 1) * MINUTE + 100 + index * 0.1);
}
boundaryBurst.sort((a, b) => a - b);

// Ordinary: one request every 4 seconds for 5 minutes (under the limit).
const steady = Array.from({ length: 75 }, (_, index) => index * 4_000);

// Bursty but legitimate: 8 requests, pause, 8 requests.
const bursty = [];
for (let round = 0; round < 4; round += 1) {
  for (let index = 0; index < 8; index += 1) bursty.push(round * 30_000 + index * 50);
}
bursty.sort((a, b) => a - b);

const patterns = { boundaryBurst, steady, bursty };
const rows = [];
for (const [pattern, timestamps] of Object.entries(patterns)) {
  for (const [policy, fn] of [
    ["fixed window (current)", fixedWindow],
    ["sliding window", slidingWindow],
  ]) {
    const admitted = fn(timestamps);
    rows.push({
      pattern,
      policy,
      requested: timestamps.length,
      admitted: admitted.length,
      "max in any 60s": maxInRollingMinute(admitted),
      decision:
        pattern === "boundaryBurst" && policy === "fixed window (current)" ? "see below" : "",
    });
  }
}
console.table(rows);
const fixedBurst = maxInRollingMinute(fixedWindow(boundaryBurst));
const slidingBurst = maxInRollingMinute(slidingWindow(boundaryBurst));
console.log(
  `adversarial rolling-minute max: fixed ${fixedBurst}, sliding ${slidingBurst} (limit ${LIMIT})`,
);
