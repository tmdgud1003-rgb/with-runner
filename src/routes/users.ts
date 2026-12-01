import { Router } from "express";
import { pool } from "../config/database";
import { verifyToken } from "../middleware/auth";

export const usersRouter = Router();

usersRouter.get("/me", verifyToken, async (req, res) => {
  const userId = req.authUser?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }

  try {
    const [statsResult, runsResult] = await Promise.all([
      pool.query<{
        id: string;
        email: string;
        nickname: string;
        profile_image_url: string | null;
        role: string;
        tier: string;
        cp_score: number;
        streak_days: number;
        last_attended_date: string | null;
        personal_distance_km: string;
        raid_distance_km: string;
        raid_count: string;
      }>(
        `SELECT
           u.id, u.email, u.nickname, u.profile_image_url, u.role, u.tier, u.cp_score,
           u.streak_days, u.last_attended_date,
           COALESCE((SELECT SUM(r.distance_km) FROM run_logs r WHERE r.user_id = u.id), 0)
             AS personal_distance_km,
           COALESCE((SELECT SUM(p.contributed_km) FROM raid_participants p WHERE p.user_id = u.id), 0)
             AS raid_distance_km,
           (SELECT COUNT(*) FROM raid_participants p WHERE p.user_id = u.id) AS raid_count
         FROM users u WHERE u.id = $1`,
        [userId],
      ),
      pool.query(
        `SELECT id, run_mode, distance_km, duration_sec, avg_pace, is_passed, created_at
         FROM run_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [userId],
      ),
    ]);

    const user = statsResult.rows[0];
    if (!user) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    res.json({
      user: {
        id: user.id,
        email: user.email,
        nickname: user.nickname,
        profileImageUrl: user.profile_image_url,
        role: user.role,
        tier: user.tier,
        cpScore: user.cp_score,
      },
      stats: {
        personalDistanceKm: Number(user.personal_distance_km),
        raidDistanceKm: Number(user.raid_distance_km),
        totalDistanceKm: Number(user.personal_distance_km) + Number(user.raid_distance_km),
        streakDays: user.streak_days,
        lastAttendedDate: user.last_attended_date,
        raidParticipationCount: Number(user.raid_count),
      },
      runLogs: runsResult.rows,
    });
  } catch (error) {
    console.error("My page lookup failed.", error);
    res.status(503).json({ error: "User data is temporarily unavailable." });
  }
});

usersRouter.post("/attendance", verifyToken, async (req, res) => {
  const userId = req.authUser?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }

  try {
    const updated = await pool.query(
      `UPDATE users
       SET streak_days = CASE
             WHEN last_attended_date = (NOW() AT TIME ZONE 'Asia/Seoul')::date - 1 THEN streak_days + 1
             ELSE 1
           END,
           last_attended_date = (NOW() AT TIME ZONE 'Asia/Seoul')::date
       WHERE id = $1
         AND last_attended_date IS DISTINCT FROM (NOW() AT TIME ZONE 'Asia/Seoul')::date
       RETURNING streak_days, last_attended_date`,
      [userId],
    );
    if (updated.rows[0]) {
      res.json({ attended: true, ...updated.rows[0] });
      return;
    }

    const existing = await pool.query(
      "SELECT streak_days, last_attended_date FROM users WHERE id = $1",
      [userId],
    );
    if (!existing.rows[0]) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    res.status(400).json({ error: "이미 오늘 출석을 완료했습니다." });
  } catch (error) {
    console.error("Attendance check-in failed.", error);
    res.status(503).json({ error: "Attendance is temporarily unavailable." });
  }
});

usersRouter.patch("/profile-image", verifyToken, async (req, res) => {
  const userId = req.authUser?.userId;
  if (!userId) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }

  const { profileImageUrl } = req.body as { profileImageUrl?: unknown };
  if (typeof profileImageUrl !== "string") {
    res.status(400).json({ error: "A valid profile image URL is required." });
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(profileImageUrl);
  } catch {
    res.status(400).json({ error: "A valid profile image URL is required." });
    return;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    res.status(400).json({ error: "A valid profile image URL is required." });
    return;
  }

  try {
    const result = await pool.query<{ profile_image_url: string | null }>(
      `UPDATE users
       SET profile_image_url = $2
       WHERE id = $1
       RETURNING profile_image_url`,
      [userId, profileImageUrl],
    );
    if (!result.rows[0]) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    res.json({ profileImageUrl: result.rows[0].profile_image_url });
  } catch (error) {
    console.error("Profile image update failed.", error);
    res.status(503).json({ error: "Profile image update is temporarily unavailable." });
  }
});
