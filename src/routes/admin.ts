import { Router } from "express";
import { pool } from "../config/database";
import { isAdmin, verifyToken } from "../middleware/auth";

export const adminRouter = Router();

const tiers = new Set(["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "DIAMOND", "CHALLENGER"]);

adminRouter.post("/raids", verifyToken, isAdmin, async (req, res) => {
  const { bossName, startTime, durationMinutes, difficultyTier, targetKmPerUser } = req.body as {
    bossName?: unknown;
    startTime?: unknown;
    durationMinutes?: unknown;
    difficultyTier?: unknown;
    targetKmPerUser?: unknown;
  };
  const startsAt = typeof startTime === "string" ? new Date(startTime) : new Date(Number.NaN);
  if (
    typeof bossName !== "string" ||
    !bossName.trim() ||
    !Number.isFinite(startsAt.getTime()) ||
    typeof durationMinutes !== "number" ||
    !Number.isFinite(durationMinutes) ||
    durationMinutes <= 0 ||
    !Number.isInteger(durationMinutes) ||
    typeof difficultyTier !== "string" ||
    !tiers.has(difficultyTier) ||
    typeof targetKmPerUser !== "number" ||
    !Number.isFinite(targetKmPerUser) ||
    targetKmPerUser <= 0
  ) {
    res.status(400).json({ error: "Valid boss, start time, duration, difficulty tier, and target distance are required." });
    return;
  }

  try {
    const result = await pool.query(
      `INSERT INTO raids (
         boss_name, created_by, start_time, end_time, difficulty_tier,
         target_km_per_user, total_hp_km, remaining_hp_km, status
       )
       VALUES ($1, $2, $3, $3 + ($4 * INTERVAL '1 minute'), $5, $6, 0, 0, 'SCHEDULED')
       RETURNING *`,
      [bossName.trim(), req.authUser?.userId, startsAt, durationMinutes, difficultyTier, targetKmPerUser],
    );
    res.status(201).json({ raid: result.rows[0] });
  } catch (error) {
    console.error("Raid creation failed.", error);
    res.status(503).json({ error: "Raid creation is temporarily unavailable." });
  }
});
