import { NextFunction, Request, Response } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import { AuthTokenPayload } from "../types/express";

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is not configured.");
  }
  return secret;
}

export function isAuthTokenPayload(value: string | JwtPayload): value is JwtPayload & AuthTokenPayload {
  return (
    typeof value !== "string" &&
    typeof value.userId === "string" &&
    (value.role === "USER" || value.role === "ADMIN")
  );
}

export function verifyToken(req: Request, res: Response, next: NextFunction): void {
  const authorization = req.header("authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
  if (!token) {
    res.status(401).json({ error: "Authentication token required." });
    return;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (!isAuthTokenPayload(decoded)) {
      res.status(401).json({ error: "Invalid authentication token." });
      return;
    }
    req.authUser = { userId: decoded.userId, role: decoded.role };
    next();
  } catch (error) {
    if (error instanceof Error && error.message === "JWT_SECRET is not configured.") {
      console.error(error.message);
      res.status(500).json({ error: "Authentication is not configured." });
      return;
    }
    res.status(401).json({ error: "Invalid or expired authentication token." });
  }
}

export function isAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.authUser?.role !== "ADMIN") {
    res.status(403).json({ error: "Administrator access required." });
    return;
  }
  next();
}
