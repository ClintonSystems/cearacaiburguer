const http = require("node:http");

const AUTHORIZE = "/api/mercado-pago/oauth/authorize";
const CALLBACK = "/api/mercado-pago/oauth/callback";
const COOKIE = "__Host-mp-split-oauth";

function reject(res, status) {
  if (res.headersSent) {
    res.destroy();
    return;
  }

  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store"
  });

  res.end("Solicitação indisponível.");
}

const server = http.createServer(async (req, res) => {
  try {
    if (
      !req.url?.startsWith("/") ||
      req.url.startsWith("//") ||
      req.url.length > 8192
    ) {
      return reject(res, 400);
    }

    const url = new URL(req.url, "http://127.0.0.1");

    const allowed =
      (
        url.pathname === AUTHORIZE &&
        ["GET", "POST"].includes(req.method) &&
        !url.search
      ) ||
      (
        url.pathname === CALLBACK &&
        req.method === "GET"
      );

    if (!allowed) {
      return reject(res, 404);
    }

    let body = Buffer.alloc(0);

    if (req.method === "POST") {
      const contentType =
        req.headers["content-type"] || "";

      if (
        contentType.split(";")[0].trim() !==
          "application/x-www-form-urlencoded" ||
        Number(req.headers["content-length"] || 0) > 1024
      ) {
        return reject(res, 400);
      }

      for await (const chunk of req) {
        body = Buffer.concat([body, chunk]);

        if (body.length > 1024) {
          return reject(res, 413);
        }
      }
    } else if (
      Number(req.headers["content-length"] || 0) > 0 ||
      req.headers["transfer-encoding"]
    ) {
      return reject(res, 400);
    }

    const headers = {
      host: "127.0.0.1:3003"
    };

    if (req.headers.origin) {
      headers.origin = req.headers.origin;
    }

    const cookies = (req.headers.cookie || "")
      .split(";")
      .map(value => value.trim())
      .filter(value => value.startsWith(COOKIE + "="));

    if (cookies.length > 1) {
      return reject(res, 400);
    }

    if (cookies.length === 1) {
      headers.cookie = cookies[0];
    }

    if (req.method === "POST") {
      headers["content-type"] =
        req.headers["content-type"];

      headers["content-length"] = body.length;
    }

    const upstream = http.request(
      {
        hostname: "127.0.0.1",
        port: 3003,
        path: url.pathname + url.search,
        method: req.method,
        headers,
        timeout: 30000
      },
      upstreamResponse => {
        const status = upstreamResponse.statusCode || 502;

        // Nunca registrar parâmetros, cookies ou credenciais.
        console.log(
          new Date().toISOString(),
          "[OAUTH]",
          req.method,
          url.pathname,
          "HTTP",
          status
        );

        if (status >= 500) {
          upstreamResponse.resume();
          return reject(res, 503);
        }

        const responseHeaders = {};

        for (const key of [
          "content-type",
          "cache-control",
          "referrer-policy",
          "content-security-policy",
          "x-content-type-options",
          "x-frame-options",
          "set-cookie"
        ]) {
          if (upstreamResponse.headers[key]) {
            responseHeaders[key] =
              upstreamResponse.headers[key];
          }
        }

        res.writeHead(status, responseHeaders);
        upstreamResponse.pipe(res);
      }
    );

    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => reject(res, 502));

    upstream.end(body);
  } catch {
    reject(res, 400);
  }
});

server.requestTimeout = 30000;
server.headersTimeout = 10000;

server.listen(3005, "127.0.0.1", () => {
  console.log("[OK] Proxy OAuth em 127.0.0.1:3005.");
  console.log("[OK] Somente as rotas OAuth estão permitidas.");
  console.log("[OK] Painel administrativo bloqueado.");
});
