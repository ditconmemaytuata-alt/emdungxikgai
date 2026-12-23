// Máy chủ chạy trên Railway (hoặc máy tính: node server.mjs rồi mở http://localhost:3000)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// Trên Railway: có DATABASE_URL thì lưu vào PostgreSQL (không mất khi deploy lại)
const dbUrl = process.env.DATABASE_URL;
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const onRailway = !!process.env.RAILWAY_ENVIRONMENT;
const dir = volume || path.join(here, "data");
const temporary = onRailway && !volume && !dbUrl;
if (temporary) console.warn("CẢNH BÁO: chưa có DATABASE_URL, ảnh và cài đặt sẽ mất khi deploy lại!");
if (!dbUrl) fs.mkdirSync(dir, { recursive: true });
const src = fs.readFileSync(path.join(here, "worker.js"), "utf8");
const app = (await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"))).default;

// Kho lưu dữ liệu trên ổ đĩa
const f = k => path.join(dir, Buffer.from(k).toString("base64url"));
const meta = k => { try { return JSON.parse(fs.readFileSync(f(k) + ".json", "utf8")); } catch { return null; } };
const read = (k, type) => {
  const m = meta(k);
  if (!m || (m.exp && m.exp < Date.now())) return null;
  const b = fs.readFileSync(f(k));
  return type === "arrayBuffer" ? b.buffer.slice(b.byteOffset, b.byteOffset + b.length) : type === "json" ? JSON.parse(b) : b.toString();
};
const FILES = {
  get: async (k, type) => read(k, type),
  getWithMetadata: async (k, type) => ({ value: read(k, type), metadata: meta(k)?.metadata }),
  put: async (k, v, o = {}) => {
    fs.writeFileSync(f(k), typeof v === "string" ? v : Buffer.from(v));
    fs.writeFileSync(f(k) + ".json", JSON.stringify({ metadata: o.metadata, exp: o.expirationTtl ? Date.now() + o.expirationTtl * 1000 : 0 }));
  },
  delete: async k => { for (const x of [f(k), f(k) + ".json"]) fs.rmSync(x, { force: true }); },
  list: async ({ prefix }) => ({ keys: fs.readdirSync(dir).filter(n => !n.endsWith(".json")).map(n => Buffer.from(n, "base64url").toString()).filter(k => k.startsWith(prefix) && meta(k)).map(name => ({ name, metadata: meta(name).metadata })) }),
};

// Kho lưu dữ liệu trong PostgreSQL
async function sqlStore() {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: dbUrl });
  pool.on("error", e => console.error(e));
  await pool.query("CREATE TABLE IF NOT EXISTS kv (key text PRIMARY KEY, value bytea NOT NULL, metadata jsonb, expires bigint NOT NULL DEFAULT 0)");
  const row = async k => (await pool.query("SELECT value, metadata FROM kv WHERE key = $1 AND (expires = 0 OR expires > $2)", [k, Date.now()])).rows[0];
  const decode = (b, type) => !b ? null : type === "arrayBuffer" ? b.buffer.slice(b.byteOffset, b.byteOffset + b.length) : type === "json" ? JSON.parse(b) : b.toString();
  return {
    get: async (k, type) => decode((await row(k))?.value, type),
    getWithMetadata: async (k, type) => { const r = await row(k); return { value: decode(r?.value, type), metadata: r?.metadata }; },
    put: async (k, v, o = {}) => {
      await pool.query(
        "INSERT INTO kv (key, value, metadata, expires) VALUES ($1, $2, $3, $4) ON CONFLICT (key) DO UPDATE SET value = $2, metadata = $3, expires = $4",
        [k, Buffer.from(typeof v === "string" ? v : new Uint8Array(v)), o.metadata ? JSON.stringify(o.metadata) : null, o.expirationTtl ? Date.now() + o.expirationTtl * 1000 : 0]);
    },
    delete: async k => { await pool.query("DELETE FROM kv WHERE key = $1", [k]); },
    list: async ({ prefix }) => ({ keys: (await pool.query("SELECT key AS name, metadata FROM kv WHERE starts_with(key, $1) AND (expires = 0 OR expires > $2)", [prefix, Date.now()])).rows }),
  };
}
const DATA = dbUrl ? await sqlStore() : FILES;

http.createServer(async (req, res) => {
  try {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 11e6) return res.writeHead(413).end(); chunks.push(c); }
    const headers = new Headers(req.headers);
    // Railway đặt IP thật của người vào trong X-Real-IP
    const ip = (onRailway && req.headers["x-real-ip"]) || req.socket.remoteAddress;
    headers.set("cf-connecting-ip", ip.replace("::ffff:", ""));
    const proto = onRailway ? "https" : "http";
    const r = await app.fetch(new Request(`${proto}://${req.headers.host}${req.url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), { DATA, TEMPORARY: temporary });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { console.error(e); res.writeHead(500).end(); }
}).listen(process.env.PORT || 3000, () => console.log("Đang chạy ở cổng " + (process.env.PORT || 3000) + ", dữ liệu lưu tại " + (dbUrl ? "PostgreSQL" : dir)));
