import { build } from "esbuild";
import { mkdir, copyFile } from "node:fs/promises";

for (const surface of ["adult", "viewer"]) {
  const directory = `dist/${surface}`;
  await mkdir(directory, { recursive: true });
  await build({ entryPoints: [`src/ui/${surface}/app.ts`], outfile: `${directory}/app.js`,
    bundle: true, platform: "browser", format: "esm", target: ["es2022"], minify: true, sourcemap: false,
    legalComments: "eof", tsconfig: "tsconfig.ui.json" });
  await Promise.all(["index.html", "styles.css"].map(file => copyFile(`src/ui/${surface}/${file}`, `${directory}/${file}`)));
}
console.log("Built isolated adult and presentation assets.");
