import { createServer } from "node:net";

const host = "127.0.0.1";
const requestedPorts = process.argv.slice(2);
const ports = requestedPorts.length ? requestedPorts.map(Number) : [3001, 5173, 5433, 8000];

if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
  console.error("Supply TCP port numbers between 1 and 65535.");
  process.exit(1);
}

for (const port of new Set(ports)) {
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host, port, exclusive: true }, resolve);
    });
    await new Promise((resolve) => server.close(resolve));
    console.info(`${host}:${port} is available.`);
  } catch (error) {
    console.error(`${host}:${port} could not be bound (${error.code}).`);
    process.exitCode = 1;
  }
}
