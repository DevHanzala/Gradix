import { defineJob } from "../registry.js";
import { syncGradesJob } from "../../services/integrations/googleClassroom/grades.service.js";

defineJob("classroom.sync-grades", syncGradesJob, { policy: "stately", retryLimit: 4 });
