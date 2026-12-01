import { Router } from "express";
import { withTransaction } from "../config/database";
import { verifyToken } from "../middleware/auth";

export const runsRouter = Router();

type Tier = "IRON" | "BRONZE" | "SILVER" | "GOLD" | "PLATINUM" | "DIAMOND" | "CHALLENGER";

runsRouter.post("/", verifyToken, async (req, res) => {
  const {
    runMode,
    distanceKm,
    durationSec,
    targetPace,
    avgPace,
    avgSpm,
    routeJson,
  } = req.body as {
    runMode?: unknown;
    distanceKm?: unknown;
    durationSec?: unknown;
    targetPace?: unknown;
    avgPace?: unknown;
    avgSpm?: unknown;
    routeJson?: unknown;
  };
  const validMode = runMode === "FREE" || runMode === "TIER_TEST";
  if (
    !validMode ||
    typeof distanceKm !== "number" ||
    !Number.isFinite(distanceKm) ||
    distanceKm <= 0 ||
    typeof durationSec !== "number" ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    !Number.isInteger(durationSec) ||
    typeof avgPace !== "number" ||
    !Number.isFinite(avgPace) ||
    avgPace <= 0 ||
    (targetPace !== undefined && targetPace !== null &&
      (typeof targetPace !== "number" || !Number.isFinite(targetPace) || targetPace <= 0)) ||
    (runMode === "TIER_TEST" &&
      (typeof targetPace !== "number" || !Number.isFinite(targetPace) || targetPace <= 0)) ||
    (avgSpm !== undefined &&
      (typeof avgSpm !== "number" || !Number.isFinite(avgSpm) || avgSpm < 0))
  ) {
    res.status(400).json({ error: "Valid run mode, distance, duration, and tier-test target pace are required." });
    return;
  }
  if (routeJson !== undefined) {
    try {
      JSON.stringify(routeJson);
    } catch {
      res.status(400).json({ error: "Route data must be valid JSON." });
      return;
    }
  }

  const userId = req.authUser?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }

  const passed = runMode === "FREE" || (
    distanceKm >= 5 &&
    typeof targetPace === "number" &&
    avgPace <= targetPace
  );
  const tierTestPassed = runMode === "TIER_TEST" && passed;
  const cpEarned = Math.floor(distanceKm * 10);

  try {
    const result = await withTransaction(async (client) => {
      const runResult = await client.query(
        `INSERT INTO run_logs (
           user_id, run_mode, target_pace, is_passed, distance_km, duration_sec,
           avg_pace, avg_spm, route_json
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         RETURNING *`,
        [
          userId,
          runMode,
          targetPace ?? null,
          passed,
          distanceKm,
          durationSec,
          avgPace,
          avgSpm ?? null,
          routeJson === undefined ? null : JSON.stringify(routeJson),
        ],
      );
      const userResult = await client.query<{ cp_score: number; tier: Tier }>(
        `UPDATE users
         SET cp_score = cp_score + $2,
             tier = CASE
               WHEN $3::boolean THEN CASE tier
                 WHEN 'IRON' THEN 'BRONZE'
                 WHEN 'BRONZE' THEN 'SILVER'
                 WHEN 'SILVER' THEN 'GOLD'
                 WHEN 'GOLD' THEN 'PLATINUM'
                 WHEN 'PLATINUM' THEN 'DIAMOND'
                 ELSE tier
               END
               ELSE tier
             END
         WHERE id = $1
         RETURNING cp_score, tier`,
        [userId, cpEarned, tierTestPassed],
      );
      if (!userResult.rows[0]) {
        throw new Error("Authenticated user no longer exists.");
      }
      return { run: runResult.rows[0], user: userResult.rows[0] };
    });
    res.status(201).json({
      ...result,
      passed,
      cpEarned,
    });
  } catch (error) {
    console.error("Run log creation failed.", error);
    res.status(503).json({ error: "Run logging is temporarily unavailable." });
  }
});
