import { Server, Socket } from "socket.io";
import jwt from "jsonwebtoken";
import { withTransaction } from "../config/database";
import { isAuthTokenPayload } from "../middleware/auth";
import { AuthTokenPayload } from "../types/express";

interface RaidSocket extends Socket {
  data: Socket["data"] & { authUser: AuthTokenPayload };
}

interface RaidState {
  id: number;
  status: string;
  total_hp_km: string;
  remaining_hp_km: string;
  target_km_per_user: string;
}

function roomName(raidId: number): string {
  return `raid:${raidId}`;
}

function emitSocketError(socket: Socket, message: string): void {
  socket.emit("raid_error", { error: message });
}

export function registerRaidSocket(io: Server): void {
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string") {
      next(new Error("Authentication token required."));
      return;
    }
    try {
      const secret = process.env.JWT_SECRET;
      if (!secret) {
        throw new Error("JWT_SECRET is not configured.");
      }
      const decoded = jwt.verify(token, secret);
      if (!isAuthTokenPayload(decoded)) {
        next(new Error("Invalid authentication token."));
        return;
      }
      socket.data.authUser = { userId: decoded.userId, role: decoded.role };
      next();
    } catch (error) {
      console.error("Socket authentication failed.", error);
      next(new Error("Invalid or expired authentication token."));
    }
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as RaidSocket;
    socket.on("join_raid", async (payload: unknown) => {
      const raidId = typeof payload === "object" && payload !== null && "raidId" in payload
        ? payload.raidId
        : undefined;
      if (typeof raidId !== "number" || !Number.isSafeInteger(raidId) || raidId <= 0) {
        emitSocketError(socket, "A valid raid ID is required.");
        return;
      }

      try {
        const state = await withTransaction(async (client) => {
          const raidResult = await client.query<RaidState>(
            "SELECT * FROM raids WHERE id = $1 FOR UPDATE",
            [raidId],
          );
          const raid = raidResult.rows[0];
          if (!raid || !["WAITING", "RUNNING"].includes(raid.status)) {
            throw new Error("Raid is not open for joining.");
          }

          await client.query(
            `INSERT INTO raid_participants (raid_id, user_id)
             VALUES ($1, $2)
             ON CONFLICT (raid_id, user_id) DO NOTHING`,
            [raidId, socket.data.authUser.userId],
          );
          const participants = await client.query<{ count: string }>(
            "SELECT COUNT(*) AS count FROM raid_participants WHERE raid_id = $1",
            [raidId],
          );
          const totalHp = Number(raid.target_km_per_user) * Number(participants.rows[0]?.count ?? 0);
          const previousDamage = Number(raid.total_hp_km) - Number(raid.remaining_hp_km);
          const remainingHp = Math.max(0, totalHp - previousDamage);
          const updated = await client.query<RaidState>(
            `UPDATE raids
             SET total_hp_km = $2, remaining_hp_km = $3
             WHERE id = $1
             RETURNING *`,
            [raidId, totalHp, remainingHp],
          );
          const updatedRaid = updated.rows[0];
          if (!updatedRaid) {
            throw new Error("Raid disappeared while joining.");
          }
          return { raid: updatedRaid, participantCount: Number(participants.rows[0]?.count ?? 0) };
        });
        await socket.join(roomName(raidId));
        io.to(roomName(raidId)).emit("boss_hp_update", {
          raidId,
          totalHpKm: Number(state.raid.total_hp_km),
          remainingHpKm: Number(state.raid.remaining_hp_km),
          participantCount: state.participantCount,
          status: state.raid.status,
        });
      } catch (error) {
        if (error instanceof Error && error.message === "Raid is not open for joining.") {
          emitSocketError(socket, error.message);
          return;
        }
        console.error("Joining raid failed.", error);
        emitSocketError(socket, "Unable to join raid right now.");
      }
    });

    socket.on("send_run_delta", async (payload: unknown) => {
      const data = typeof payload === "object" && payload !== null
        ? payload as Record<string, unknown>
        : {};
      const { raidId, deltaKm, stepCount, spm } = data;
      if (
        typeof raidId !== "number" ||
        !Number.isSafeInteger(raidId) ||
        raidId <= 0 ||
        typeof deltaKm !== "number" ||
        !Number.isFinite(deltaKm) ||
        deltaKm <= 0 ||
        typeof stepCount !== "number" ||
        !Number.isInteger(stepCount) ||
        stepCount < 0 ||
        typeof spm !== "number" ||
        !Number.isFinite(spm) ||
        spm < 0
      ) {
        emitSocketError(socket, "A valid raid ID, distance delta, step count, and cadence are required.");
        return;
      }

      try {
        const outcome = await withTransaction(async (client) => {
          const raidResult = await client.query<RaidState>(
            "SELECT * FROM raids WHERE id = $1 FOR UPDATE",
            [raidId],
          );
          const raid = raidResult.rows[0];
          if (!raid || raid.status !== "RUNNING") {
            throw new Error("Raid is not running.");
          }
          const participantResult = await client.query<{
            contributed_km: string;
            cheat_warnings: number;
            is_disqualified: boolean;
            last_synced_at: Date;
          }>(
            `SELECT contributed_km, cheat_warnings, is_disqualified, last_synced_at
             FROM raid_participants
             WHERE raid_id = $1 AND user_id = $2
             FOR UPDATE`,
            [raidId, socket.data.authUser.userId],
          );
          const participant = participantResult.rows[0];
          if (!participant) {
            throw new Error("Join the raid before sending running data.");
          }
          if (participant.is_disqualified) {
            throw new Error("This participant has been disqualified.");
          }

          const elapsedSeconds = Math.max(
            1,
            (Date.now() - new Date(participant.last_synced_at).getTime()) / 1000,
          );
          const speedKmh = deltaKm / (elapsedSeconds / 3600);
          const isCheating =
            speedKmh > 24 ||
            (deltaKm >= 0.1 && (stepCount === 0 || spm < 60));

          if (isCheating) {
            const warnings = participant.cheat_warnings + 1;
            const disqualified = warnings >= 3;
            await client.query(
              `UPDATE raid_participants
               SET cheat_warnings = $3, is_disqualified = $4, last_synced_at = NOW()
               WHERE raid_id = $1 AND user_id = $2`,
              [raidId, socket.data.authUser.userId, warnings, disqualified],
            );
            return { warning: true, warnings, disqualified, raid };
          }

          await client.query(
            `UPDATE raid_participants
             SET contributed_km = contributed_km + $3, last_synced_at = NOW()
             WHERE raid_id = $1 AND user_id = $2`,
            [raidId, socket.data.authUser.userId, deltaKm],
          );
          const remainingHp = Math.max(0, Number(raid.remaining_hp_km) - deltaKm);
          const status = remainingHp === 0 ? "CLEARED" : "RUNNING";
          const updated = await client.query<RaidState>(
            `UPDATE raids
             SET remaining_hp_km = $2, status = $3
             WHERE id = $1
             RETURNING *`,
            [raidId, remainingHp, status],
          );
          const updatedRaid = updated.rows[0];
          if (!updatedRaid) {
            throw new Error("Raid disappeared while updating boss HP.");
          }
          return { warning: false, raid: updatedRaid };
        });

        if (outcome.warning) {
          socket.emit("cheat_warning", {
            raidId,
            warnings: outcome.warnings,
            disqualified: outcome.disqualified,
            message: outcome.disqualified
              ? "Three cheating warnings received; you have been disqualified."
              : "Suspicious running data was rejected.",
          });
          return;
        }
        io.to(roomName(raidId)).emit("boss_hp_update", {
          raidId,
          totalHpKm: Number(outcome.raid.total_hp_km),
          remainingHpKm: Number(outcome.raid.remaining_hp_km),
          status: outcome.raid.status,
        });
      } catch (error) {
        if (error instanceof Error && [
          "Raid is not running.",
          "Join the raid before sending running data.",
          "This participant has been disqualified.",
        ].includes(error.message)) {
          emitSocketError(socket, error.message);
          return;
        }
        console.error("Processing raid running data failed.", error);
        emitSocketError(socket, "Unable to process running data right now.");
      }
    });
  });
}
