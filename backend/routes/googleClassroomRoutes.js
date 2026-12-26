import express from "express";
import { protect, authorizeRoles } from "../middleware/authMiddleware.js";
import { classroomLimiter } from "../middleware/rateLimiters.js";
import { hasGoogleClassroomConfig } from "../helper/googleClassroomConfig.js";
import {
  getConnectAuthUrlService,
  handleOAuthCallbackService,
  getConnectionStatusService,
  disconnectService,
} from "../services/integrations/googleClassroom/oauth.service.js";

const router = express.Router();
const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (error) {
    next(error);
  }
};

// Public: lets the frontend hide every Classroom element, even before login, with no 503 noise.
router.get("/enabled", (req, res) => res.json({ success: true, data: { enabled: hasGoogleClassroomConfig() } }));

// Public: Google redirects the browser here directly; it carries no Gradix session.
router.get("/callback", async (req, res) => {
  const { code, state, error } = req.query;
  const base = `${process.env.FRONTEND_URL}/profile`;
  try {
    const { missingScopes } = await handleOAuthCallbackService({ code, state, error });
    const warn = missingScopes.length ? "&classroomScopeWarning=1" : "";
    res.redirect(`${base}?classroom=connected${warn}`);
  } catch {
    res.redirect(`${base}?classroom=error`);
  }
});

router.use(protect, classroomLimiter);
router.get("/status", handle((req) => getConnectionStatusService(req.user)));
router.get("/connect", authorizeRoles("instructor"), handle((req) => getConnectAuthUrlService(req.user)));
router.post("/disconnect", authorizeRoles("instructor"), handle((req) => disconnectService(req.user)));

export default router;
