import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const workflow = readFileSync(new URL("../../../.github/workflows/publish.yml", import.meta.url), "utf8");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function runWorkflowStep(name: string, version: string, releaseTag = `v${version}`) {
  const step = workflow.split(`      - name: ${name}\n`)[1];
  const script = step.match(/        run: \|\n((?:          [^\n]*\n|\n)+)/u)![1]
    .replace(/^          /gmu, "");
  const root = mkdtempSync(path.join(tmpdir(), "cavi-publish-workflow-"));
  directories.push(root);
  const output = path.join(root, "output");
  const stableTarball = path.join(root, "older-docs-pin.tgz");
  mkdirSync(path.join(root, "dist"));
  writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: "@cavi-ai/api-client", version, files: ["dist"],
  }));
  writeFileSync(path.join(root, "dist/index.js"), 'export const revision = "release-checkout";\n');
  writeFileSync(stableTarball, "older docs pin");
  const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      RELEASE_TAG: releaseTag,
      PKG_VERSION: version,
      RUNNER_TEMP: root,
      GITHUB_OUTPUT: output,
      NODE_AUTH_TOKEN: "",
      CAVI_API_CLIENT_STABLE_TARBALL: stableTarball,
      npm_config_registry: "https://registry.npmjs.org/",
      npm_config_fetch_retries: "0",
      npm_config_fetch_timeout: "10000",
    },
  });
  return { result, output, stableTarball };
}

describe("npm release preparation", () => {
  it("packs the checkout rather than selecting the older docs pin", () => {
    const { result, output, stableTarball } = runWorkflowStep("Pack release package", "1.0.0");
    expect(result.status, result.stderr).toBe(0);
    const artifact = readFileSync(output, "utf8").trim().replace(/^tarball=/u, "");
    expect(artifact).not.toBe(stableTarball);
    expect(execFileSync("tar", ["-xOzf", artifact, "package/dist/index.js"], { encoding: "utf8" }))
      .toBe('export const revision = "release-checkout";\n');
  });

  it("rejects a release tag that differs from the checkout version", () => {
    const { result, output } = runWorkflowStep("Check npm release", "1.0.0", "v2.0.0");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("does not match package version");
    expect(() => readFileSync(output)).toThrow();
  });

  it("skips packaging a version already on the public npm registry", () => {
    const publishedVersion = execFileSync("npm", [
      "view", "@cavi-ai/api-client", "version", "--registry=https://registry.npmjs.org/",
      "--fetch-retries=0", "--fetch-timeout=10000",
    ], { encoding: "utf8" }).trim();
    const { result, output } = runWorkflowStep("Check npm release", publishedVersion);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("already published");
    expect(readFileSync(output, "utf8")).toBe("publish=false\n");
  }, 15_000);
});
