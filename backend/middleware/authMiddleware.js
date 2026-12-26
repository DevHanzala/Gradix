import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { findUserByEmail } from "../models/userModel.js";

dotenv.config();

const JWT_SECRET = process.env.JWT_SECRET;

// Middleware to protect routes and authorize roles
export const protect = async (req, res, next) => {
  let token;

  try {
    // Check for token in Authorization header
    if (req.headers.authorization && req.headers.authorization.startsWith("Bearer")) {
      token = req.headers.authorization.split(" ")[1];
    }

    if (!token) {
      // Expected whenever a signed-out browser still has a stray request in flight; not an error.
      console.debug(`No token provided in request to ${req.method} ${req.originalUrl}`);
      return res.status(401).json({ success: false, code: "NO_TOKEN", message: "No token provided" });
    }

    // Verify token
    const decoded = jwt.verify(token, JWT_SECRET);

    // Check for roles misuse in payload
    if (decoded.roles) {
      console.error(`❌ JWT payload contains 'roles' array: ${JSON.stringify(decoded.roles)}. Expected 'role' as string.`);
      return res.status(400).json({ success: false, message: "Invalid token: 'roles' detected in payload" });
    }

    // Fetch user from database
    const user = await findUserByEmail(decoded.email);
    if (!user) {
      console.warn(`⚠️ User not found for email: ${decoded.email} in ${req.method} ${req.originalUrl}`);
      return res.status(401).json({ success: false, code: "USER_NOT_FOUND", message: "User not found" });
    }

    // Ensure user has role (string)
    if (!user.role || typeof user.role !== "string") {
      console.error(`❌ Invalid user role for email ${decoded.email}: ${JSON.stringify(user.role)} (expected string)`);
      return res.status(400).json({ success: false, message: "Invalid user role" });
    }

    // Set req.user
    req.user = { id: user.id, email: user.email, role: user.role };
    next();
  } catch (error) {
    // An expired access token is routine (it happens on every signed-in tab, by design, every
    // 15 minutes) and the frontend recovers from it by itself via /auth/refresh; it is not worth
    // an error-level log line. Anything else (a malformed or forged token) stays at error level.
    if (error.name === "TokenExpiredError") {
      console.debug(`Expired token for ${req.method} ${req.originalUrl}`);
      return res.status(401).json({ success: false, code: "TOKEN_EXPIRED", message: "Token expired" });
    }
    console.error(`❌ Token verification failed for ${req.method} ${req.originalUrl}: ${error.message}`);
    res.status(401).json({ success: false, code: "INVALID_TOKEN", message: `Invalid token: ${error.message}` });
  }
};

// Middleware to authorize based on user roles
export const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    const allowedRoles = Array.isArray(roles[0]) ? roles[0] : roles;

    if (req.user?.roles) {
      console.error(`❌ req.user contains 'roles' array: ${JSON.stringify(req.user.roles)}. Expected 'role' as string.`);
      return res.status(400).json({ success: false, message: "Invalid user data: 'roles' detected" });
    }

    if (!req.user || !allowedRoles.includes(req.user.role)) {
      console.warn(`⚠️ Access denied to ${req.method} ${req.originalUrl}: userRole=${req.user?.role || 'none'}, allowed=[${allowedRoles.join(', ')}]`);
      return res.status(403).json({ success: false, message: "Access denied: Insufficient permissions" });
    }
    next();
  };
};