import { execFileSync } from "node:child_process";
import dotenv from "dotenv";

dotenv.config();

const port = String(process.env.PORT || "8787");

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function windowsPids() {
  const output = run("netstat", ["-ano", "-p", "tcp"]);
  return output
    .split(/\r?\n/)
    .filter((line) => line.includes(`:${port}`) && line.includes("LISTENING"))
    .map((line) => line.trim().split(/\s+/).at(-1))
    .filter(Boolean)
    .filter((pid, index, all) => all.indexOf(pid) === index);
}

function unixPids() {
  try {
    return run("lsof", ["-ti", `tcp:${port}`])
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

const pids = process.platform === "win32" ? windowsPids() : unixPids();

for (const pid of pids) {
  if (pid === String(process.pid)) {
    continue;
  }

  let killed = false;
  try {
    process.kill(Number(pid), "SIGTERM");
    killed = true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ESRCH") {
      killed = true;
    }
  }

  if (!killed && process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", pid, "/T", "/F"], { stdio: "ignore" });
      killed = true;
    } catch {
      killed = false;
    }
  }

  if (killed) {
    console.log(`freed port ${port} from pid ${pid}`);
  }
}

await sleep(350);

const remaining = process.platform === "win32" ? windowsPids() : unixPids();
if (remaining.length) {
  console.error(`Port ${port} is still in use by pid(s): ${remaining.join(", ")}.`);
  console.error("Close those processes or run the terminal as Administrator, then start dev again.");
  process.exit(1);
}
