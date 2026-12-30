// Run in a private build directory with a clean npm ci. Produce a single
// self-contained ARM64-compatible Node.js module with the license texts.
import {build} from "esbuild";
import {readFileSync, writeFileSync} from "node:fs";
import {isBuiltin} from "node:module";
const test = process.argv.includes("--test");
const result = await build({
  entryPoints:[test ? "test_matter.mjs" : "worker.mjs"], bundle:true, platform:"node",
  target:"node24", format:"esm", minify:true, keepNames:true, write:false,
  metafile:true, legalComments:"eof", outfile:test ? "check.mjs" : "matter.mjs",
  plugins:[{name:"node-only", setup(builder) {
    builder.onLoad({filter:/[/\\]BunSqlite\.js$/}, () => ({contents:'throw Error("Requires Node.js");'}));
  }}],
});
const output = Object.values(result.metafile.outputs)[0];
for (const item of output.imports) {
  if (!isBuiltin(item.path)) throw Error("Unexpected runtime dependency " + item.path);
}
const packages = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
const licenses = new Map();
const included = new Set(Object.keys(output.inputs).map(name =>
  name.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0]).filter(Boolean));
for (const [path, {version, license}] of Object.entries(packages)) {
  if (!included.delete(path)) continue;
  if (!["Apache-2.0", "MIT"].includes(license)) throw Error("Review component " + path);
  const text = readFileSync(path + "/LICENSE", "utf8").trim();
  const group = licenses.get(text) ?? [];
  group.push(path.split("node_modules/").pop() + " " + version + " (" + license + ")");
  licenses.set(text, group);
}
if (included.size) throw Error("Unlocked dependencies: " + [...included].join(", "));
const notices = [...licenses].map(([text, names]) => names.join("\n") + "\n" + text).join("\n\n");
if (!notices.includes("@matter/main") || !notices.includes("@noble/")) throw Error("Missing licenses");
if (process.argv.includes("--notices")) {
  process.stdout.write(notices + "\n");
} else {
  if (!test && readFileSync("NOTICES.txt", "utf8") !== notices + "\n")
    throw Error("Review the Matter dependency sources and regenerate licensing/matter/NOTICES.txt");
  const source = result.outputFiles[0].text + "\n/*! SolioBridge bundled dependencies\n" +
    notices.replaceAll("*/", "* /") + "\n*/\n";
  writeFileSync(test ? "check.mjs" : "matter.mjs", source);
}
