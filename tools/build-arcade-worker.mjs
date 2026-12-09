import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../arcade/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../arcade/styles.css', import.meta.url), 'utf8');

process.stdout.write(`const html = ${JSON.stringify(html)};
const css = ${JSON.stringify(css)};
const htmlPage = { body: html, type: "text/html; charset=UTF-8", age: 300 };
const assets = new Map([
  ["/", htmlPage],
  ["/index.html", htmlPage],
  ["/styles.css", { body: css, type: "text/css; charset=UTF-8", age: 3600 }]
]);

export default {
  fetch(request) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const asset = assets.get(new URL(request.url).pathname);
    if (!asset) return new Response(request.method === "HEAD" ? null : "Not found", { status: 404 });
    return new Response(request.method === "HEAD" ? null : asset.body, {
      headers: {
        "Content-Type": asset.type,
        "Cache-Control": "public, max-age=" + asset.age,
        "Content-Security-Policy": "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin"
      }
    });
  }
};
`);
