// Delays every request by DELAY ms, then forwards it to TARGET (Inngest dev).
import http from "node:http";
const [port = "8299", target = "http://127.0.0.1:8288", delay = "300"] = process.argv.slice(2);
http.createServer((req, res) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () =>
        setTimeout(() => {
            const url = new URL(req.url, target);
            const out = http.request(
                url,
                { method: req.method, headers: { ...req.headers, host: url.host } },
                up => {
                    res.writeHead(up.statusCode ?? 502, up.headers);
                    up.pipe(res);
                }
            );
            out.on("error", e => {
                res.writeHead(502);
                res.end(String(e));
            });
            out.end(Buffer.concat(chunks));
        }, Number(delay))
    );
}).listen(Number(port), "127.0.0.1");
