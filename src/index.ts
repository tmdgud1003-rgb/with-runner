import "dotenv/config";
import cron from "node-cron";
import cors from "cors";
import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { pool } from "./config/database";
import { adminRouter } from "./routes/admin";
import { authRouter } from "./routes/auth";
import { runsRouter } from "./routes/runs";
import { usersRouter } from "./routes/users";
import { registerRaidSocket } from "./sockets/raidSocket";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: "*" } });
const port = Number(process.env.PORT ?? 3000);

app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});
app.use("/api/auth", authRouter);
app.use("/api/admin", adminRouter);
app.use("/api/users", usersRouter);
app.use("/api/runs", runsRouter);

registerRaidSocket(io);

let isShuttingDown = false;
const pendingRaidStatusRuns = new Set<Promise<void>>();

const raidStatusTask = cron.schedule("* * * * *", async () => {
  if (isShuttingDown) return;

  const run = (async () => {
    try {
      await pool.query(`
        UPDATE raids
        SET status = CASE
          WHEN end_time <= NOW() THEN 'FAILED'
          WHEN start_time <= NOW() THEN 'RUNNING'
          WHEN start_time <= NOW() + INTERVAL '30 minutes' THEN 'WAITING'
          ELSE status
        END
        WHERE status IN ('SCHEDULED', 'WAITING', 'RUNNING')
          AND (
            end_time <= NOW()
            OR (start_time <= NOW() AND status IN ('SCHEDULED', 'WAITING'))
            OR (start_time <= NOW() + INTERVAL '30 minutes' AND status = 'SCHEDULED')
          )
      `);
    } catch (error) {
      console.error("Raid status scheduler failed; it will retry on the next minute.", error);
    }
  })();

  pendingRaidStatusRuns.add(run);
  try {
    await run;
  } finally {
    pendingRaidStatusRuns.delete(run);
  }
});

httpServer.listen(port, () => {
  console.log(`Running Raid API listening on port ${port}`);
});

const shutdown = (): void => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  raidStatusTask.stop();

  io.close(() => {
    httpServer.close(() => {
      void (async () => {
        await Promise.all(pendingRaidStatusRuns);
        await pool.end();
      })().catch((error: unknown) => {
        console.error("Failed to close PostgreSQL pool cleanly.", error);
      });
    });
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
