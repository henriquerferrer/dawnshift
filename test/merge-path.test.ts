import { globSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

/** Ways to merge a pull request, or to pass over what GitHub requires for that. */
const MERGES = [
  /--admin\b/,
  /\bpr["'`\s,]+merge\b/,
  /\bpulls\/\S*\/merge\b/,
  /mergePullRequest|enqueuePullRequest|PullRequestAutoMerge/,
];
const merges = (code: string) => MERGES.some((way) => way.test(code));

test("nothing but the copied driver merges a pull request", () => {
  const files = globSync("{src,scripts}/**/*.{ts,tsx}").filter(
    (file) => !/(\.test|\.worker|\/fixture)\.tsx?$/.test(file),
  );
  expect(files).toContain("src/runner/merge/driver.ts");
  expect(files.filter((file) => merges(readFileSync(file, "utf8")))).toEqual([]);
});

test.each([
  'git("gh", ["pr", "merge", "7"])',
  "gh pr merge 7 --squash",
  'gh("--admin")',
  "`repos/{owner}/{repo}/pulls/7/merge`",
  "mutation { mergePullRequest(input: {}) { clientMutationId } }",
])("the search finds %s", (code) => {
  expect(merges(code)).toBe(true);
});
