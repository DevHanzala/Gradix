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
import {
  listClassroomCoursesService,
  listMyClassroomLinksService,
  getGroupClassroomLinkService,
  importCourseService,
  syncRosterService,
} from "../services/integrations/googleClassroom/roster.service.js";
import {
  postToClassroomService,
  listClassroomPostingsService,
  updateCourseworkSettingsService,
} from "../services/integrations/googleClassroom/coursework.service.js";
import { triggerGradeSyncService, getGradeSyncLogService } from "../services/integrations/googleClassroom/grades.service.js";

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

const staff = authorizeRoles("instructor", "admin", "super_admin");
// Browsing and importing use the caller's own Google Classroom account (teacherId=me).
router.get("/courses", authorizeRoles("instructor"), handle((req) => listClassroomCoursesService(req.user)));
router.post("/courses/:googleCourseId/import", authorizeRoles("instructor"), handle((req) => importCourseService(req.user, req.params.googleCourseId), 201));
router.get("/links", authorizeRoles("instructor"), handle((req) => listMyClassroomLinksService(req.user)));
// Managing an already-linked class: the importing instructor, admins of that group, or the super admin
// (enforced by requireGroup inside the service, via group membership).
router.get("/groups/:groupId/link", staff, handle((req) => getGroupClassroomLinkService(req.user, req.params.groupId)));
router.post("/links/:linkId/sync", staff, handle((req) => syncRosterService(req.user, Number.parseInt(req.params.linkId, 10) || 0)));

// Posting assessments as Classroom coursework and reading/updating a posting's sync settings.
router.get("/assessments/:assessmentId/postings", staff, handle((req) => listClassroomPostingsService(req.params.assessmentId, req.user)));
router.post("/assessments/:assessmentId/post", staff, handle((req) => postToClassroomService(req.user, req.params.assessmentId, req.body)));
router.put("/postings/:courseworkLinkId", staff, handle((req) => updateCourseworkSettingsService(req.user, req.params.courseworkLinkId, req.body)));

// Grade sync: queue a (re)sync and inspect the per-student log of the last run.
router.post("/postings/:courseworkLinkId/sync-grades", staff, handle((req) => triggerGradeSyncService(req.user, req.params.courseworkLinkId)));
router.get("/postings/:courseworkLinkId/grade-log", staff, handle((req) => getGradeSyncLogService(req.user, req.params.courseworkLinkId)));

export default router;
