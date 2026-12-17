const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const sandbox = {
  window: { addEventListener() {} },
  fetch: () => new Promise(() => {}),
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "app.js"), "utf8"), sandbox);
const uniqueBenchmarks = vm.runInContext("uniqueBenchmarks", sandbox);

function models(count, score) {
  return Array.from({ length: count }, (_, i) => ({ scores: score(i) }));
}

const benchmarks = ["a", "b"].map((key) => ({ key, label: key }));

test("drops exact affine copies, including rescaled or sign-flipped scores", () => {
  for (const factor of [1000, -2]) {
    const result = uniqueBenchmarks(benchmarks, models(12, (i) => ({ a: i, b: factor * i + 7 })));
    assert.deepEqual(Array.from(result.kept, (b) => b.key), ["a"]);
    assert.deepEqual(Array.from(result.dropped, ({ dropped }) => dropped.key), ["b"]);
  }
});

test("handles partial coverage but keeps sparse or non-exact relationships", () => {
  const partial = uniqueBenchmarks(benchmarks, models(12, (i) => ({ a: i, b: i === 11 ? null : i * 2 + 7 })));
  assert.equal(partial.dropped.length, 1);
  const sparse = uniqueBenchmarks(benchmarks, models(9, (i) => ({ a: i, b: i * 2 + 7 })));
  assert.equal(sparse.dropped.length, 0);
  const imperfect = uniqueBenchmarks(benchmarks, models(12, (i) => ({ a: i, b: i * 2 + 7 + (i === 11 ? 0.01 : 0) })));
  assert.equal(imperfect.dropped.length, 0);
});

test("the current snapshot leaves no duplicate benchmark pair in the fit", () => {
  const data = JSON.parse(fs.readFileSync(path.join(root, "data/models.json"), "utf8"));
  const result = uniqueBenchmarks(data.benchmarks, data.models);
  for (let i = 0; i < result.kept.length; i++) {
    for (let j = i + 1; j < result.kept.length; j++) {
      assert.equal(uniqueBenchmarks([result.kept[i], result.kept[j]], data.models).dropped.length, 0);
    }
  }
  assert.equal(result.kept.length + result.dropped.length, data.benchmarks.length);
});
