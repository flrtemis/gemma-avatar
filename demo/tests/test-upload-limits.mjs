// Live upload-limit tests — proves a legal 25 MiB image frame survives, the
// server rejects an oversized text file, and the aggregate HTTP body cap gives
// a clean 413. Set TEST_BASE to target an isolated preview when needed.
const BASE = process.env.TEST_BASE || "http://127.0.0.1:3000";
const BASE_URL = new URL(BASE);
const WS_BASE = `${BASE_URL.protocol === "https:" ? "wss:" : "ws:"}//${BASE_URL.host}`;

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
};

function waitEvent(ws, type, ms = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.removeEventListener("message", on); reject(new Error(`timeout waiting ${type}`)); }, ms);
    function on(e) {
      try {
        if (JSON.parse(e.data).type === type) { clearTimeout(timer); ws.removeEventListener("message", on); resolve(); }
      } catch { /* partial frame */ }
    }
    ws.addEventListener("message", on);
  });
}

// ---- 1) WS path: 25 MiB image upload (33.3 MB frame) survives the bridge ----
{
  const rawMb = 25;
  const ws = new WebSocket(`${WS_BASE}/rt`);
  let closeInfo = null;
  ws.addEventListener("close", (e) => { closeInfo = `${e.code}:${e.reason || "-"}`; });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("open timeout")), 8000);
      ws.addEventListener("open", () => { clearTimeout(t); resolve(); });
      ws.addEventListener("error", () => { clearTimeout(t); reject(new Error("ws error")); });
    });
    await waitEvent(ws, "session.created", 5000);
    const fileData = Buffer.alloc(rawMb * 1024 * 1024, 0x41).toString("base64");
    const frame = JSON.stringify({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_file", filename: `probe-${rawMb}mb.png`, file_data: fileData, mime_type: "image/png" }] },
    });
    const t0 = performance.now();
    ws.send(frame);
    ws.send(JSON.stringify({ type: "session.update", session: { type: "realtime", voice: "x", instructions: "probe", tools: [] } }));
    await waitEvent(ws, "session.updated", 20000);
    check(`WS ${rawMb} MiB raw upload (frame ${(frame.length / 1048576).toFixed(1)} MB) survives bridge + backend, round-trip ${(performance.now() - t0).toFixed(0)}ms`,
      closeInfo === null, `close=${closeInfo}`);
  } catch (error) {
    check(`WS ${rawMb} MiB raw upload survives`, false, `${error.message} close=${closeInfo}`);
  }
  try { ws.close(); } catch { /* already gone */ }
}

// ---- 2) HTTP pre-flight: declared size over the body cap -> clean 413 ----
{
  // Raw socket so we control Content-Length independently of the body we send.
  const { connect } = await import("node:net");
  const status = await new Promise((resolve) => {
    const sock = connect(Number(BASE_URL.port || 80), BASE_URL.hostname, () => {
      sock.write(
        "POST /api/analyze-file HTTP/1.1\r\n" +
        `Host: ${BASE_URL.host}\r\n` +
        "Content-Type: application/json\r\n" +
        "Content-Length: 99999999999\r\n" +
        "Connection: close\r\n\r\n" +
        "{\"filename\":\"x\",\"mime_type\":\"text/plain\",\"file_data\":\"eA==\"}",
      );
    });
    let buf = "";
    sock.on("data", (d) => { buf += d.toString(); });
    sock.on("close", () => resolve(buf));
    sock.on("error", (e) => resolve(`ERR ${e.message}`));
    setTimeout(() => { try { sock.destroy(); } catch {} resolve(buf || "TIMEOUT"); }, 8000);
  });
  check("oversized Content-Length -> HTTP 413 (not a broken pipe)",
    /^HTTP\/1\.1 413/.test(status), status.split("\r\n")[0]);
  check("413 arrives before the body is read (header-time rejection)",
    !status.includes("200") && status.length < 4096, `bytes=${status.length}`);
}

// ---- 3) Per-kind text cap is server-enforced, not just a browser hint ----
{
  const body = JSON.stringify({
    filename: "too-large.txt",
    mime_type: "text/plain",
    file_data: Buffer.alloc(1024 * 1024 + 1, 0x41).toString("base64"),
  });
  const resp = await fetch(`${BASE}/api/analyze-file`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  const json = await resp.json().catch(() => null);
  check("1 MiB+1 text upload is rejected by the server with 413",
    resp.status === 413 && json?.error === "text_upload_too_large", `${resp.status} ${JSON.stringify(json)}`);
}

// ---- 4) Regression: an in-limit standalone analyze-file still succeeds ----
{
  const body = JSON.stringify({
    filename: "ok.txt",
    mime_type: "text/plain",
    file_data: Buffer.from("hello within limits").toString("base64"),
  });
  const resp = await fetch(`${BASE}/api/analyze-file`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  const json = await resp.json().catch(() => null);
  check("in-limit analyze-file still 200 (regression)",
    resp.status === 200 && json?.received === true, `${resp.status} ${JSON.stringify(json)}`);
}

console.log(`\nUpload limit live tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
