const http = require("http");
const fs = require("fs");
const path = require("path");
const ROOT = __dirname;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".svg": "image/svg+xml",
};
http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  const file = path.normalize(path.join(ROOT, p));
  const name = path.basename(file);
  if (!file.startsWith(ROOT) || ["server.js","package.json","package-lock.json"].includes(name) || name.startsWith(".")) { res.writeHead(404); return res.end("Not found"); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end("Not found"); }
    const range = req.headers.range;
    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
    if (range) {
      const [s, e] = range.replace("bytes=", "").split("-");
      const start = parseInt(s, 10), end = e ? parseInt(e, 10) : st.size - 1;
      res.writeHead(206, { "Content-Type": type, "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600" });
    fs.createReadStream(file).pipe(res);
  });
}).listen(process.env.PORT || 3000, () => console.log("Running on", process.env.PORT || 3000));
