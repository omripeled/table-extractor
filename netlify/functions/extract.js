// Zero external dependencies — uses only Node.js built-ins + fetch (Node 18+)

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { statusCode: 500, body: JSON.stringify({ error: "חסר ANTHROPIC_API_KEY" }) };
  }

  try {
    const { fileBuffer, mimeType, filename } = parseMultipart(event);
    const isPdf = mimeType === "application/pdf" || (filename || "").toLowerCase().endsWith(".pdf");
    const isImage = mimeType.startsWith("image/");

    if (!isPdf && !isImage) {
      return { statusCode: 400, body: JSON.stringify({ error: "סוג קובץ לא נתמך" }) };
    }
    if (fileBuffer.length > 20 * 1024 * 1024) {
      return { statusCode: 400, body: JSON.stringify({ error: "הקובץ גדול מדי (מקסימום 20MB)" }) };
    }

    const b64 = fileBuffer.toString("base64");
    const content = isPdf
      ? [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } },
          { type: "text", text: "חלץ את טבלת השטחים מהמסמך." }
        ]
      : [
          { type: "image", source: { type: "base64", media_type: mimeType, data: b64 } },
          { type: "text", text: "חלץ את טבלת השטחים מהתמונה." }
        ];

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: "claude-opus-4-5",
        max_tokens: 2000,
        system: `Extract ALL table data from Israeli real estate sales plan documents (תכנית מכר).
Return ONLY valid JSON — no markdown, no backticks, no explanation:
{"headers":["col1",...],"rows":[["v1",...],...]}}
Preserve Hebrew exactly. Empty cells = "". Return ONLY the JSON object.`,
        messages: [{ role: "user", content }]
      })
    });

    if (!response.ok) {
      const err = await response.text();
      return { statusCode: 502, body: JSON.stringify({ error: "שגיאת Anthropic: " + err.slice(0, 200) }) };
    }

    const data = await response.json();
    const raw = (data.content || []).map(b => b.text || "").join("").trim();
    const clean = raw.replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(clean);

    if (!parsed.headers || !parsed.rows?.length) {
      return { statusCode: 422, body: JSON.stringify({ error: "לא נמצאה טבלה בקובץ" }) };
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed)
    };

  } catch (err) {
    console.error(err);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: err instanceof SyntaxError ? "המודל לא החזיר נתונים תקינים" : "שגיאה: " + err.message })
    };
  }
};

// Simple multipart parser — no external libraries needed
function parseMultipart(event) {
  const body = Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
  const contentType = event.headers["content-type"] || event.headers["Content-Type"] || "";
  const boundaryMatch = contentType.match(/boundary=([^\s;]+)/);
  if (!boundaryMatch) throw new Error("לא נמצא boundary ב-multipart");

  const boundary = Buffer.from("--" + boundaryMatch[1]);
  const parts = splitBuffer(body, boundary);

  for (const part of parts) {
    if (part.length === 0) continue;

    // Split headers from body at double CRLF
    const headerEnd = indexOfSeq(part, Buffer.from("\r\n\r\n"));
    if (headerEnd === -1) continue;

    const headerStr = part.slice(0, headerEnd).toString("utf8");
    const fileBody = part.slice(headerEnd + 4);

    // Remove trailing \r\n
    const fileBuffer = fileBody.slice(-2).toString() === "\r\n"
      ? fileBody.slice(0, -2)
      : fileBody;

    const nameMatch = headerStr.match(/name="([^"]+)"/);
    const filenameMatch = headerStr.match(/filename="([^"]+)"/);
    const mimeMatch = headerStr.match(/Content-Type:\s*([^\r\n]+)/i);

    if (nameMatch && nameMatch[1] === "file" && filenameMatch) {
      return {
        fileBuffer,
        mimeType: mimeMatch ? mimeMatch[1].trim() : "application/octet-stream",
        filename: filenameMatch[1]
      };
    }
  }
  throw new Error("לא נמצא קובץ ב-multipart");
}

function splitBuffer(buf, delimiter) {
  const parts = [];
  let start = 0;
  let idx;
  while ((idx = indexOfSeq(buf, delimiter, start)) !== -1) {
    parts.push(buf.slice(start, idx));
    start = idx + delimiter.length;
    // skip \r\n after boundary
    if (buf[start] === 13 && buf[start + 1] === 10) start += 2;
  }
  parts.push(buf.slice(start));
  return parts;
}

function indexOfSeq(buf, seq, offset = 0) {
  outer: for (let i = offset; i <= buf.length - seq.length; i++) {
    for (let j = 0; j < seq.length; j++) {
      if (buf[i + j] !== seq[j]) continue outer;
    }
    return i;
  }
  return -1;
}
