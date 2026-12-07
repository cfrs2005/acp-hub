#!/usr/bin/env node
// Build the embedding API from the same source checkout as the installed CLI.
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Building the ZCode runtime requires Node.js 24 or newer");
const root = process.env.ZCODE_SOURCE || path.join(process.env.ZCODE_INSTALL || path.join(os.homedir(), ".local/share/zcode"), "source");
const require = createRequire(path.join(root, "package.json"));
const { build } = require("esbuild");
const cli = path.join(root, "apps/zcode-cli/packages/cli");
const { createZodDedupePlugin, readZodBuildVersion, resolveBuildExternal } =
  await import(pathToFileURL(path.join(cli, "scripts/build.mjs")));
await build({
  stdin: { contents: `
    export { createZCodeApp, startProcessProviderRegistryRuntime,
      createDefaultProviderEndpointRoutingPort, mapSessionEvent } from "./apps/zcode-cli/packages/bootstrap/src/index.ts";
    export { prepareCliProviderRuntimeEnv } from "./apps/zcode-cli/packages/cli/src/provider-runtime-env.ts";
    export { resolveTuiModelSelection } from "./apps/zcode-cli/packages/cli/src/command-center/handlers/model.ts";
    export { readHeadlessRuntimeFacts, waitForHeadlessSettle, createHeadlessSessionObserver } from "./apps/zcode-cli/packages/cli/src/headless-workflow.ts";
  `, resolveDir: root, sourcefile: "acp-hub-runtime.ts", loader: "ts" },
  outfile: path.join(cli, "dist/acp-hub-runtime.cjs"),
  absWorkingDir: root, bundle: true, platform: "node", format: "cjs", target: "node24",
  external: resolveBuildExternal(),
  plugins: [createZodDedupePlugin({ expectedV4Version: await readZodBuildVersion() })],
  logLevel: "warning", metafile: true,
});
console.log("ZCode embedding runtime built.");
