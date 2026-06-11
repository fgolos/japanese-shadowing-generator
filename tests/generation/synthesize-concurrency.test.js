const test = require("node:test");
const assert = require("node:assert/strict");

const { synthesizeRequestsWithConcurrency } = require("../../server/generation/synthesizeRequestsWithConcurrency");

test("honors concurrency limit", async () => {
  const requests = [1, 2, 3, 4, 5].map((i) => ({ id: i }));
  let inFlight = 0;
  let maxInFlight = 0;

  const results = await synthesizeRequestsWithConcurrency(
    requests,
    async (req) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return { id: req.id };
    },
    { concurrency: 2 }
  );

  assert.equal(results.length, requests.length);
  assert.ok(maxInFlight <= 2);
});

test("preserves deterministic result order", async () => {
  const requests = [
    { id: "a", delay: 10 },
    { id: "b", delay: 0 },
    { id: "c", delay: 0 }
  ];

  const results = await synthesizeRequestsWithConcurrency(
    requests,
    async (req) => {
      if (req.delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, req.delay));
      }
      return req.id;
    },
    { concurrency: 2 }
  );

  assert.deepEqual(results, ["a", "b", "c"]);
});

test("rejects invalid concurrency", async () => {
  await assert.rejects(
    () => synthesizeRequestsWithConcurrency([], async () => ({}), { concurrency: 0 }),
    (error) => error && error.code === "SPEECH_SYNTHESIS_FAILED"
  );
});

test("propagates individual synthesis failure", async () => {
  await assert.rejects(
    () => synthesizeRequestsWithConcurrency(
      [{ id: 1 }, { id: 2 }],
      async (req) => {
        if (req.id === 2) {
          const error = new Error("boom");
          error.code = "SPEECH_SYNTHESIS_FAILED";
          throw error;
        }
        return req;
      },
      { concurrency: 2 }
    ),
    (error) => error && error.code === "SPEECH_SYNTHESIS_FAILED"
  );
});
