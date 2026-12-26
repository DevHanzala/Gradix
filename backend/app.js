import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import authRoutes from "./routes/authRoutes.js";
import assessmentRoutes from "./routes/assessmentRoutes.js";
import resourceRoutes from "./routes/resourceRoutes.js";
import studentAnalyticsRoutes from "./routes/studentAnalyticsRoutes.js";
import groupRoutes from "./routes/groupRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import studentAssessmentRoutes from "./routes/studentAssessmentRoutes.js";
import instructorAssessmentAnalyticsRoutes from "./routes/instructorAssessmentAnalyticsRoutes.js";
import { errorHandler, notFound } from "./middleware/errorMiddleware.js";
// Registers background job definitions so routes can enqueue them.
import "./jobs/index.js";
import fileRoutes from "./routes/fileRoutes.js";
import liveRoutes from "./routes/liveRoutes.js";
import feedbackRoutes from "./routes/feedbackRoutes.js";
import planRoutes from "./routes/planRoutes.js";
import googleClassroomRoutes from "./routes/googleClassroomRoutes.js";
import { signImageUrls } from "./services/questions/questionImages.js";
import { healthReport } from "./services/health.js";
import { requestLogger } from "./middleware/requestLogger.js";

/**
 * Builds the Express app without connecting to the database or listening,
 * so tests can import it directly.
 */
const app = express();
app.disable("x-powered-by");
app.use(requestLogger);

// Behind a reverse proxy (Render, Railway, Nginx) set TRUST_PROXY=1 so rate
// limits see the real client IP.
if (process.env.TRUST_PROXY) {
  app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
}

app.use(
  helmet({
    // The API is called cross-origin by the SPA (CORS handles access control).
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

app.use(
  cors({
    origin: process.env.FRONTEND_URL,
    credentials: true,
  })
);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
// Only the refresh-token cookie needs parsing; nothing else in the app reads cookies.
app.use(cookieParser());

app.use("/api/auth", authRoutes);
app.use("/api/assessments", signImageUrls, assessmentRoutes);
app.use("/api/resources", resourceRoutes);
app.use("/api/student-analytics", signImageUrls, studentAnalyticsRoutes);
app.use("/api/groups", groupRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/taking", signImageUrls, studentAssessmentRoutes);
app.use("/api/instructor-analytics", signImageUrls, instructorAssessmentAnalyticsRoutes);
app.use("/api/files", fileRoutes);
app.use("/api/live", signImageUrls, liveRoutes);
app.use("/api/feedback", feedbackRoutes);
app.use("/api/plans", planRoutes);
app.use("/api/integrations/google-classroom", googleClassroomRoutes);

app.get("/api/health", async (req, res) => {
  const report = await healthReport();
  res.status(report.status === "down" ? 503 : 200).json(report);
});

app.use(notFound);
app.use(errorHandler);

export default app;
