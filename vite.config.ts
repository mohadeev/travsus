import { defineConfig, type Plugin } from "vite";
import vinext from "vinext";
import { cloudflare } from "@cloudflare/vite-plugin";
import { kvDataAdapter } from "@vinext/cloudflare/cache/kv-data-adapter";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { patchCssModules } from "vite-css-modules";
import path from "node:path";

const src = (file: string) => path.resolve(import.meta.dirname, "src", file);
const MESSAGES_LOADER = src("i18n/loadMessages.ts");
const IMAGE_WRAPPER = src("lib/cloudflare/image.tsx");
const VINEXT_IMAGE = path.resolve(import.meta.dirname, "node_modules/vinext/dist/shims/image.js");
const PDFKIT_ICC = "new URL('./data/sRGB_IEC61966_2_1.icc', import.meta.url).href";

/** require$1('#standard-fonts/Helvetica') in pdfkit's server build */
const PDFKIT_FONT = /\b[\w$]+\('#standard-fonts\/(\w+)'\)/;

const YOGA_BASE64 = /"data:application\/octet-stream;base64,[A-Za-z0-9+/=]+"/;

/**
 * yoga-layout (used by @react-pdf for the booking PDF) ships its WebAssembly as
 * base64 and compiles it at runtime, which Cloudflare Workers don't allow. The
 * server build gets the same bytes as a .wasm module instead (precompiled at deploy).
 */
function yogaWasmFile(): string {
  const require = createRequire(import.meta.url);
  const loader = path.join(path.dirname(require.resolve("yoga-layout")), "..", "binaries", "yoga-wasm-base64-esm.js");
  const base64 = readFileSync(loader, "utf8").match(YOGA_BASE64)?.[0].slice(38, -1);
  if (!base64) throw new Error("yoga-layout: embedded WebAssembly not found");
  const file = path.resolve(import.meta.dirname, "node_modules/.cache/travsus/yoga.wasm");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(base64, "base64"));
  return file;
}

/**
 * What Cloudflare Workers need, without changing what the site does:
 * - the site's texts are read from static assets (public/messages) instead of
 *   being bundled into the Worker (size limit);
 * - @react-pdf/renderer is left out of the server-side HTML render of client
 *   components, where it is never used (the GDPR form is ssr:false). Server
 *   PDFs (bookingPdf) and the browser keep the real library;
 * - yoga-layout's WebAssembly is loaded as a module (see yogaWasmFile);
 * - next/image: vinext ignores images.loaderFile, so Cloudinary photos go through
 *   src/lib/cloudflare/image.tsx to keep the same resized URLs and srcset;
 * - the `cloudinary` Node SDK is replaced by a small REST version with the same
 *   calls (src/lib/cloudflare/cloudinary.ts): smaller, and no Node http streams;
 * - the tours' JSON copy on disk (src/lib/tourStore.ts) is replaced by an
 *   "off" version: a Worker has no disk, so tours are read from MongoDB;
 * - on the server, fontkit's Brotli decoder (only for .woff2 fonts; the booking
 *   PDF uses the built-in Helvetica) is left out (size limit).
 */
function cloudflareWorker(): Plugin {
  let yogaWasm: string | undefined;
  return {
    name: "travsus:cloudflare-worker",
    enforce: "pre",
    async resolveId(id, importer, options) {
      if (id === "travsus:vinext-image") return VINEXT_IMAGE;
      if ((id === "next/image" || id === VINEXT_IMAGE) && importer !== IMAGE_WRAPPER) {
        return IMAGE_WRAPPER;
      }
      if (id === "cloudinary" && this.environment?.name !== "client") {
        return src("lib/cloudflare/cloudinary.ts");
      }
      if (id === "brotli/decompress.js" && this.environment?.name !== "client") {
        return "\0travsus:no-brotli";
      }
      // In the server-components build `react` is React's react-server version,
      // which lacks what react-reconciler (the engine @react-pdf draws with)
      // needs: the booking PDF failed ("reading 'S'"). The PDF library gets the
      // standard React, as it does on Node, where it is an external package.
      if (
        (id === "react" || id === "react/jsx-runtime") &&
        importer &&
        /[\\/]node_modules[\\/](@react-pdf|react-reconciler)[\\/]/.test(importer) &&
        this.environment?.name !== "client" &&
        this.environment?.name !== "ssr"
      ) {
        return createRequire(import.meta.url).resolve(id);
      }
      if (id === "@react-pdf/renderer" && this.environment?.name === "ssr") {
        return src("lib/cloudflare/react-pdf-ssr-stub.tsx");
      }
      if (id.endsWith("tourStore") && this.environment?.name !== "client") {
        // No disk on a Worker: tours are read from MongoDB (src/lib/tourStore.ts)
        const resolved = await this.resolve(id, importer, { ...options, skipSelf: true });
        if (resolved?.id === src("lib/tourStore.ts")) return src("lib/cloudflare/tourStore-off.ts");
      }
      if (id.endsWith("loadMessages")) {
        const resolved = await this.resolve(id, importer, { ...options, skipSelf: true });
        if (resolved?.id === MESSAGES_LOADER) return src("i18n/loadMessages.cloudflare.ts");
      }
    },
    load(id) {
      if (id === "\0travsus:no-brotli") {
        return 'export default function decompress() { throw new Error("WOFF2 fonts are not supported in server-side PDFs; use .ttf"); }';
      }
    },
    transform(code, id) {
      if (this.environment?.name !== "client" && id.includes("/pdfkit/js/") && PDFKIT_FONT.test(code)) {
        // pdfkit loads its built-in fonts (Helvetica…) with require() at the
        // moment a PDF is drawn; in Workers that require returns nothing, so the
        // booking PDF failed ("Cannot read properties of undefined"). Import
        // them instead, so they are part of the bundle.
        const names = new Set<string>();
        const replaced = code.replace(new RegExp(PDFKIT_FONT.source, "g"), (_m, name: string) => (names.add(name), `__pdfkitFont_${name}`));
        const imports = [...names]
          .map((name) => `import __pdfkitFont_${name} from ${JSON.stringify(path.join(path.dirname(id.split("?")[0]), "standard-fonts", `${name}.mjs`))};`)
          .join("\n");
        code = `${imports}\n${replaced}`;
        if (!code.includes(PDFKIT_ICC)) return { code, map: null };
      }
      if (this.environment?.name !== "client" && id.includes("/pdfkit/js/") && code.includes(PDFKIT_ICC)) {
        // pdfkit builds this colour profile's file URL when it loads, from
        // import.meta.url, which is not a valid URL in Workers ("Invalid URL
        // string"), so the booking PDF could never load. The file is only read
        // for PDF/A documents, which are never made here.
        return { code: code.replaceAll(PDFKIT_ICC, '"sRGB_IEC61966_2_1.icc"'), map: null };
      }
      if (this.environment?.name === "client" || !id.includes("/yoga-layout/dist/")) return;
      if (id.endsWith("/binaries/yoga-wasm-base64-esm.js")) {
        // The bytes come from the .wasm module now; drop the base64 copy
        return { code: code.replace(YOGA_BASE64, '"data:application/octet-stream;base64,"'), map: null };
      }
      // Both entry points (index.js and load.js, which @react-pdf uses) call the Emscripten loader
      const call = /await (loadYoga|loadYogaImpl)\(\)/;
      if ((id.endsWith("/src/index.js") || id.endsWith("/src/load.js")) && call.test(code)) {
        yogaWasm ??= yogaWasmFile();
        return {
          code:
            `import __yogaWasm from ${JSON.stringify(yogaWasm + "?module")};\n` +
            code.replace(
              call,
              "await $1({ instantiateWasm(imports, done) { const instance = new WebAssembly.Instance(__yogaWasm, imports); done(instance, __yogaWasm); return instance.exports; } })",
            ),
          map: null,
        };
      }
    },
  };
}

export default defineConfig({
  // Read by generateStaticParams (tours, countries, cities): the Worker lists
  // every page for deploy-time cache warming; the Next.js build doesn't.
  define: { "process.env.CLOUDFLARE_BUILD": JSON.stringify("1") },
  plugins: [
    cloudflareWorker(),
    patchCssModules({ exportMode: "default" }),
    // Cached pages and data (ISR, unstable_cache, fetch cache) live in Workers KV
    // (binding VINEXT_KV_CACHE in wrangler.jsonc), shared by every Worker instance
    // instead of each instance's memory.
    // Entries expire after 2 days (default 30). Pages are saved per deploy, so
    // with a 30-day life every deploy's full copy of the site stayed in KV for a
    // month: 41 GB billed in November.
    vinext({ cache: { data: kvDataAdapter({ ttlSeconds: 2 * 24 * 3600 }) } }),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
  css: {
    modules: {
      generateScopedName(name: string, filename: string) {
        const relativePath = path.relative(import.meta.dirname, filename.replace(/\?.*$/, "")).replaceAll("\\", "/");
        return `_${name}_${createHash("sha256").update(relativePath).digest("hex").slice(0, 7)}`;
      },
    },
  },
});
