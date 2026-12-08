// D3 (D-168, D-177): npm `postinstall` of `@mirastacklabs/miraviz`. Copies the visualize and export skills into
// Claude Code's personal skills directory (global installs only). Prints one line and always exits 0, so it never
// fails an npm install; `miraviz skills install|status|uninstall` is the fallback.
// No static imports and no top-level await: whatever fails to load is caught below, even on an old Node.
Promise.all([import("node:os"), import("node:path"), import("node:url"), import("./skills.mjs")])
  .then(([os, path, url, skills]) => {
    skills.runPostinstall({
      env: process.env,
      home: os.homedir(),
      pkgRoot: path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "..", ".."),
      uid: typeof process.getuid === "function" ? process.getuid() : null,
      log: (line) => console.log(line),
    });
  })
  .catch((e) => {
    const msg = String(e && e.message ? e.message : e).replace(/\s+/g, " ");
    console.log(
      `miraviz: warning: Claude Code skills not installed: ${msg}; fix the cause, then run \`miraviz skills install\`.`,
    );
  })
  .finally(() => {
    process.exitCode = 0;
  });
