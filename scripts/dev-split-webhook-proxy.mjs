import http from "node:http";

const PATH = "/api/webhooks/mercado-pago-split";
const MAX_BODY = 16 * 1024;

function reject(res, status) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end("Solicitacao indisponivel.");
}

// Proxy separado do OAuth. Expor somente este listener no tunel
// temporario de homologacao, nunca a porta do Next.js.
const server = http.createServer(
  {
    requestTimeout: 15000,
    headersTimeout: 10000,
    maxHeaderSize: 8192,
  },
  async (req, res) => {
    try {
      if (
        !req.url?.startsWith("/") ||
        req.url.startsWith("//") ||
        req.url.length > 2048
      ) {
        return reject(res, 400);
      }

      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname !== PATH || req.method !== "POST") {
        return reject(res, 404);
      }

      const contentType = req.headers["content-type"];
      if (
        typeof contentType !== "string" ||
        contentType.split(";")[0].trim().toLowerCase() !== "application/json"
      ) {
        return reject(res, 415);
      }

      const signature = req.headers["x-signature"];
      const requestId = req.headers["x-request-id"];
      if (
        typeof signature !== "string" ||
        signature.length > 512 ||
        typeof requestId !== "string" ||
        requestId.length > 128
      ) {
        return reject(res, 401);
      }

      const declaredLength = Number(req.headers["content-length"] ?? 0);
      if (
        !Number.isSafeInteger(declaredLength) ||
        declaredLength < 0 ||
        declaredLength > MAX_BODY
      ) {
        return reject(res, 413);
      }

      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return reject(res, 413);
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);

      const upstream = http.request(
        {
          hostname: "127.0.0.1",
          port: 3003,
          path: PATH + url.search,
          method: "POST",
          headers: {
            host: "127.0.0.1:3003",
            "content-type": contentType,
            "content-length": body.length,
            "x-signature": signature,
            "x-request-id": requestId,
          },
          timeout: 25000,
        },
        (response) => {
          const status = response.statusCode || 502;
          console.log("[Split Webhook TEST] HTTP", status);

          // Nao expor respostas de erro internas do servidor de desenvolvimento.
          if (
            status >= 500 ||
            status < 200 ||
            (status >= 300 && status < 400)
          ) {
            response.resume();
            return reject(res, 503);
          }
          res.writeHead(status, {
            "Content-Type":
              response.headers["content-type"] || "application/json",
            "Cache-Control": "no-store",
          });
          response.pipe(res);
        },
      );

      upstream.on("timeout", () => upstream.destroy());
      upstream.on("error", () => reject(res, 503));
      res.on("close", () => {
        if (!res.writableEnded) upstream.destroy();
      });

      // Nao encaminhar cookies, authorization, origin ou outros headers.
      upstream.end(body);
    } catch {
      reject(res, 400);
    }
  },
);

server.listen(3006, "127.0.0.1", () => {
  console.log("[OK] Proxy Split webhook: 127.0.0.1:3006");
  console.log("[OK] Apenas POST", PATH);
});
